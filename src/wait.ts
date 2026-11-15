import { setTimeout as sleep } from "node:timers/promises";
import type { ImapFlow, SearchObject } from "imapflow";
import type { Config } from "./config.ts";
import { errorText } from "./errors.ts";
import { activeAddresses } from "./identities.ts";
import { encodeId, type FolderRole } from "./ids.ts";
import { closeSession, connectClient, openSession, watchedFolders, withMailbox, type Session } from "./imap.ts";
import {
  readMessage,
  recipientQuery,
  recipientsOf,
  searchUids,
  summarize,
  SUMMARY_QUERY,
  unreadQuery,
  type MessageDetail,
  type MessageSummary,
} from "./messages.ts";

export interface WaitCriteria {
  to: string;
  from?: string;
  subject?: string;
  timeoutSeconds: number;
  lookbackSeconds: number;
}

const RECHECK_MS = 30_000;
const DAY_MS = 86_400_000;

async function openWatcher(config: Config, path: string, onExists: () => void): Promise<ImapFlow> {
  // Watchers only listen, so IDLE should start right away instead of after the default 15 s.
  const client = await connectClient(config, { autoIdleDelay: 500 });
  await client.mailboxOpen(path);
  client.on("exists", onExists);
  return client;
}

async function findNewest(s: Session, c: WaitCriteria, notBefore: number): Promise<string | null> {
  const candidates: { id: string; time: number }[] = [];
  const to = c.to.trim().toLowerCase();
  const query: SearchObject = {
    ...recipientQuery(to),
    ...unreadQuery(s),
    since: new Date(notBefore - DAY_MS),
  };
  if (c.from) query.from = c.from;
  if (c.subject) query.subject = c.subject;
  for (const { role, path } of watchedFolders(s)) {
    // No "exists" shortcut: the cached mailbox state of an already selected folder can be stale.
    await withMailbox(s, path, async (box) => {
      const uids = await searchUids(s, query);
      if (!uids.length) return;
      for (const m of await s.client.fetchAll(uids.join(","), SUMMARY_QUERY, { uid: true })) {
        // SEARCH TO/CC/HEADER match substrings ("info@" also hits "shopinfo@"); require the exact address.
        if (!recipientsOf(m).includes(to)) continue;
        const time = m.internalDate ? new Date(m.internalDate).getTime() : 0;
        if (time < notBefore) continue;
        candidates.push({ id: encodeId({ role, uid: m.uid, uidValidity: box.uidValidity }), time });
      }
    });
  }
  candidates.sort((a, b) => b.time - a.time);
  return candidates[0]?.id ?? null;
}

export async function waitFor(config: Config, c: WaitCriteria): Promise<MessageDetail | null> {
  const started = Date.now();
  const notBefore = started - c.lookbackSeconds * 1000;
  const deadline = started + c.timeoutSeconds * 1000;
  const s = await openSession(config);
  const watchers: ImapFlow[] = [];
  let wake: () => void = () => undefined;
  // Set by every "exists" event, so an event arriving during a search is not lost.
  let dirty = false;
  const signal = () => {
    dirty = true;
    wake();
  };
  try {
    for (const { path } of watchedFolders(s)) watchers.push(await openWatcher(config, path, signal));
    for (;;) {
      dirty = false;
      const id = await findNewest(s, c, notBefore);
      if (id) return await readMessage(s, id, { markRead: true, full: false });
      const remaining = deadline - Date.now();
      if (remaining <= 0) return null;
      if (dirty) continue;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.min(remaining, RECHECK_MS));
        wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    }
  } finally {
    await Promise.all(watchers.map((w) => w.logout().catch(() => undefined)));
    await closeSession(s);
  }
}

interface FolderWatch {
  role: FolderRole;
  path: string;
  lastUid: number;
  emitted: Set<number>;
}

export async function watch(
  config: Config,
  opts: { identity?: string; all: boolean },
  onMessage: (m: MessageSummary) => void,
  signal: AbortSignal,
): Promise<void> {
  let s = await openSession(config);
  // The shared fetch session may die (network blip, server restart); reopen it on demand.
  const session = async (): Promise<Session> => {
    if (!s.client.usable) {
      await closeSession(s);
      s = await openSession(config);
    }
    return s;
  };
  const identity = opts.identity?.trim().toLowerCase();
  const folders: FolderWatch[] = [];
  for (const { role, path } of watchedFolders(s)) {
    const uidNext = await withMailbox(s, path, async (box) => box.uidNext);
    folders.push({ role, path, lastUid: uidNext - 1, emitted: new Set() });
  }

  let chain: Promise<void> = Promise.resolve();
  const processFolder = (f: FolderWatch) => {
    chain = chain.then(async () => {
      if (signal.aborted) return;
      const s = await session();
      const active = await activeAddresses(s);
      await withMailbox(s, f.path, async (box) => {
        // "N:*" also returns the newest message when N is past the end; filtered below.
        const msgs = await s.client.fetchAll(`${f.lastUid + 1}:*`, SUMMARY_QUERY, { uid: true });
        for (const m of msgs.sort((a, b) => a.uid - b.uid)) {
          if (m.uid <= f.lastUid || f.emitted.has(m.uid)) continue;
          f.emitted.add(m.uid);
          f.lastUid = Math.max(f.lastUid, m.uid);
          const summary = summarize(s, m, f.role, box.uidValidity, active);
          if (identity && !recipientsOf(m).includes(identity)) continue;
          if (!opts.all && !summary.identity) continue;
          onMessage(summary);
        }
      });
    }).catch((e: unknown) => {
      process.stderr.write(`warning: could not fetch new mail in ${f.path}: ${errorText(e)}\n`);
    });
    return chain;
  };

  const runFolder = async (f: FolderWatch) => {
    let backoff = 1000;
    while (!signal.aborted) {
      let client: ImapFlow | undefined;
      try {
        client = await openWatcher(config, f.path, () => void processFolder(f));
        backoff = 1000;
        await processFolder(f);
        await new Promise<void>((resolve) => {
          // The connection may already be gone (close fired during the initial fetch).
          if (!client?.usable) return resolve();
          client.once("close", () => resolve());
          signal.addEventListener("abort", () => resolve(), { once: true });
        });
      } catch (e) {
        process.stderr.write(`warning: watch connection for ${f.path} failed, reconnecting: ${errorText(e)}\n`);
      } finally {
        await client?.logout().catch(() => undefined);
      }
      if (signal.aborted) break;
      await sleep(backoff, undefined, { signal }).catch(() => undefined);
      backoff = Math.min(backoff * 2, 60_000);
    }
  };

  try {
    await Promise.all(folders.map(runFolder));
    await chain;
  } finally {
    await closeSession(s);
  }
}
