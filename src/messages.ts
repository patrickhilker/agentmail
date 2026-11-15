import { createWriteStream } from "node:fs";
import { access } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import type { FetchMessageObject, FetchQueryObject, MessageAddressObject, MessageStructureObject, SearchObject } from "imapflow";
import { UserError } from "./errors.ts";
import { activeAddresses } from "./identities.ts";
import { decodeId, encodeId, validityTag, type FolderRole, type MessageRef } from "./ids.ts";
import { roleFolder, watchedFolders, withMailbox, type Session } from "./imap.ts";
import { parseMessage, type Address, type ParsedMessage } from "./parse.ts";

export interface MessageSummary {
  id: string;
  folder: FolderRole;
  date: string;
  from: Address | null;
  to: Address[];
  subject: string;
  identity: string | null;
  read: boolean;
  hasAttachments: boolean;
}

export interface MessageDetail extends MessageSummary, Omit<ParsedMessage, "date" | "from" | "to" | "subject"> {}

const BATCH = 50;
const THREAD_CAP = 100;
export const SUMMARY_QUERY = {
  uid: true,
  flags: true,
  envelope: true,
  bodyStructure: true,
  internalDate: true,
  headers: ["delivered-to", "x-original-to"],
} satisfies FetchQueryObject;

function toAddresses(list: MessageAddressObject[] | undefined): Address[] {
  return (list ?? []).flatMap((a) => (a.address ? [{ name: a.name ?? "", address: a.address.toLowerCase() }] : []));
}

export function headerValues(raw: Buffer | undefined, name: string): string[] {
  if (!raw) return [];
  const unfolded = raw.toString("utf8").replace(/\r?\n[ \t]+/g, " ");
  const prefix = `${name.toLowerCase()}:`;
  return unfolded
    .split(/\r?\n/)
    .filter((l) => l.toLowerCase().startsWith(prefix))
    .map((l) => l.slice(prefix.length).trim());
}

function extractAddresses(values: string[]): string[] {
  return values.flatMap((v) => v.match(/[^\s<>,;"]+@[^\s<>,;"]+/g) ?? []).map((a) => a.toLowerCase());
}

export function matchIdentity(recipients: string[], active: Set<string>): string | null {
  return recipients.map((r) => r.toLowerCase()).find((r) => active.has(r)) ?? null;
}

function hasAttachment(node: MessageStructureObject | undefined): boolean {
  if (!node) return false;
  if (isAttachmentNode(node)) return true;
  return (node.childNodes ?? []).some(hasAttachment);
}

function isAttachmentNode(node: MessageStructureObject): boolean {
  if (node.type.startsWith("multipart/") || node.type === "message/rfc822") return false;
  const filename = node.dispositionParameters?.filename ?? node.parameters?.name;
  return node.disposition === "attachment" || (filename !== undefined && node.disposition !== "inline");
}

function attachmentNodes(node: MessageStructureObject | undefined): MessageStructureObject[] {
  if (!node) return [];
  if (isAttachmentNode(node)) return [node];
  return (node.childNodes ?? []).flatMap(attachmentNodes);
}

function isoDate(d: Date | string | undefined): string {
  if (!d) return new Date(0).toISOString();
  return new Date(d).toISOString();
}

export function recipientsOf(m: FetchMessageObject): string[] {
  return [
    ...toAddresses(m.envelope?.to).map((a) => a.address),
    ...toAddresses(m.envelope?.cc).map((a) => a.address),
    ...extractAddresses(headerValues(m.headers, "delivered-to")),
    ...extractAddresses(headerValues(m.headers, "x-original-to")),
  ];
}

export function summarize(
  s: Session,
  m: FetchMessageObject,
  role: FolderRole,
  uidValidity: bigint,
  active: Set<string>,
): MessageSummary {
  const from = toAddresses(m.envelope?.from)[0] ?? null;
  const candidates = role === "sent" && from ? [from.address, ...recipientsOf(m)] : recipientsOf(m);
  return {
    id: encodeId({ role, uid: m.uid, uidValidity }),
    folder: role,
    date: isoDate(m.internalDate ?? m.envelope?.date),
    from,
    to: toAddresses(m.envelope?.to),
    subject: m.envelope?.subject ?? "",
    identity: matchIdentity(candidates, active),
    // Mail the agents sent themselves never counts as unread.
    read: role === "sent" || (m.flags?.has(s.readKeyword) ?? false),
    hasAttachments: hasAttachment(m.bodyStructure),
  };
}

export function unreadQuery(s: Session): SearchObject {
  return s.readKeyword === "\\Seen" ? { seen: false } : { unKeyword: s.readKeyword };
}

export function recipientQuery(address: string): SearchObject {
  return {
    or: [
      { to: address },
      { or: [{ cc: address }, { or: [{ header: { "delivered-to": address } }, { header: { "x-original-to": address } }] }] },
    ],
  };
}

export async function searchUids(s: Session, query: SearchObject): Promise<number[]> {
  const res = await s.client.search(query, { uid: true });
  return Array.isArray(res) ? res : [];
}

export async function listInbox(
  s: Session,
  opts: { identity?: string; unread: boolean; all: boolean; limit: number },
): Promise<MessageSummary[]> {
  const active = await activeAddresses(s);
  const identity = opts.identity?.trim().toLowerCase();
  const results: MessageSummary[] = [];
  for (const { role, path } of watchedFolders(s)) {
    await withMailbox(s, path, async (box) => {
      if (box.exists === 0) return;
      const query: SearchObject = { ...(identity ? recipientQuery(identity) : { all: true }), ...(opts.unread ? unreadQuery(s) : {}) };
      const uids = (await searchUids(s, query)).sort((a, b) => b - a);
      let found = 0;
      for (let i = 0; i < uids.length && found < opts.limit; i += BATCH) {
        const batch = uids.slice(i, i + BATCH);
        const msgs = await s.client.fetchAll(batch.join(","), SUMMARY_QUERY, { uid: true });
        for (const m of msgs) {
          const summary = summarize(s, m, role, box.uidValidity, active);
          if (identity && !recipientsOf(m).includes(identity)) continue;
          if (!opts.all && !summary.identity) continue;
          results.push(summary);
          found++;
        }
      }
    });
  }
  return results.sort((a, b) => b.date.localeCompare(a.date)).slice(0, opts.limit);
}

async function locate<T>(
  s: Session,
  id: string,
  fn: (ref: MessageRef, path: string) => Promise<T>,
): Promise<T> {
  const decoded = decodeId(id);
  const path = roleFolder(s, decoded.role);
  return withMailbox(s, path, async (box) => {
    if (validityTag(box.uidValidity) !== decoded.validityTag) {
      throw new UserError(`message id ${id} is no longer valid (the folder was reset); list messages again`);
    }
    return fn({ role: decoded.role, uid: decoded.uid, uidValidity: box.uidValidity }, path);
  });
}

export async function resolveRef(s: Session, id: string): Promise<MessageRef> {
  return locate(s, id, async (ref) => ref);
}

export async function setRead(s: Session, ref: MessageRef, read: boolean): Promise<void> {
  await withMailbox(s, roleFolder(s, ref.role), async () => {
    if (read) await s.client.messageFlagsAdd(String(ref.uid), [s.readKeyword], { uid: true });
    else await s.client.messageFlagsRemove(String(ref.uid), [s.readKeyword], { uid: true });
  });
}

export async function readMessage(
  s: Session,
  id: string,
  opts: { markRead: boolean; full: boolean },
): Promise<MessageDetail> {
  const active = await activeAddresses(s);
  return locate(s, id, async (ref) => {
    const m = await s.client.fetchOne(String(ref.uid), { ...SUMMARY_QUERY, source: true }, { uid: true });
    if (!m || !m.source) throw new UserError(`message ${id} not found`);
    const parsed = await parseMessage(m.source, { full: opts.full });
    if (opts.markRead) await s.client.messageFlagsAdd(String(ref.uid), [s.readKeyword], { uid: true });
    else await s.client.messageFlagsRemove(String(ref.uid), [s.readKeyword], { uid: true });
    const summary = summarize(s, m, ref.role, ref.uidValidity, active);
    const { date: _d, from: _f, to: _t, subject: _s, ...rest } = parsed;
    return {
      ...summary,
      subject: parsed.subject || summary.subject,
      read: opts.markRead,
      ...rest,
    };
  });
}

function threadIds(m: FetchMessageObject): string[] {
  const ids = [
    ...headerValues(m.headers, "message-id"),
    ...headerValues(m.headers, "in-reply-to"),
    ...headerValues(m.headers, "references"),
  ];
  return ids.flatMap((v) => v.match(/<[^<>\s]+>/g) ?? []);
}

export async function getThread(s: Session, id: string): Promise<MessageSummary[]> {
  const active = await activeAddresses(s);
  const start = decodeId(id);
  await resolveRef(s, id);
  const folders: { role: FolderRole; path: string }[] = [
    ...watchedFolders(s),
    { role: "sent", path: s.folders.sent },
  ];
  const query = { ...SUMMARY_QUERY, headers: ["delivered-to", "x-original-to", "message-id", "in-reply-to", "references"] };
  const seen = new Map<string, { summary: MessageSummary; msg: FetchMessageObject }>();
  const knownIds = new Set<string>();
  let pending: string[] = [];

  const startPath = roleFolder(s, start.role);
  await withMailbox(s, startPath, async (box) => {
    const m = await s.client.fetchOne(String(start.uid), query, { uid: true });
    if (!m) throw new UserError(`message ${id} not found`);
    const summary = summarize(s, m, start.role, box.uidValidity, active);
    seen.set(summary.id, { summary, msg: m });
    pending = threadIds(m);
  });

  while (pending.length && seen.size < THREAD_CAP) {
    const batch = pending.filter((x) => !knownIds.has(x));
    batch.forEach((x) => knownIds.add(x));
    pending = [];
    if (!batch.length) break;
    for (const { role, path } of folders) {
      await withMailbox(s, path, async (box) => {
        if (box.exists === 0) return;
        const uids = new Set<number>();
        for (const msgId of batch) {
          for (const header of ["message-id", "references", "in-reply-to"]) {
            for (const uid of await searchUids(s, { header: { [header]: msgId } })) uids.add(uid);
          }
        }
        const fresh = [...uids].filter((uid) => !seen.has(encodeId({ role, uid, uidValidity: box.uidValidity })));
        if (!fresh.length) return;
        const wanted = new Set(batch);
        for (const m of await s.client.fetchAll(fresh.join(","), query, { uid: true })) {
          // Server-side header search is substring/fuzzy; keep only exact id matches.
          if (!threadIds(m).some((x) => wanted.has(x))) continue;
          const summary = summarize(s, m, role, box.uidValidity, active);
          seen.set(summary.id, { summary, msg: m });
          pending.push(...threadIds(m));
        }
      });
    }
  }
  return [...seen.values()]
    .map((v) => v.summary)
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(0, THREAD_CAP);
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function uniquePath(dir: string, name: string): Promise<string> {
  const ext = extname(name);
  const stem = name.slice(0, name.length - ext.length);
  let candidate = join(dir, name);
  for (let i = 1; await exists(candidate); i++) candidate = join(dir, `${stem} (${i})${ext}`);
  return candidate;
}

function safeName(name: string | undefined, index: number): string {
  const base = basename((name ?? "").replace(/\\/g, "/")).replace(/[\0/]/g, "").trim();
  return base && base !== "." && base !== ".." ? base : `attachment-${index}`;
}

export async function saveAttachments(s: Session, id: string, outDir: string): Promise<string[]> {
  return locate(s, id, async (ref) => {
    const m = await s.client.fetchOne(String(ref.uid), { uid: true, bodyStructure: true }, { uid: true });
    if (!m) throw new UserError(`message ${id} not found`);
    const nodes = attachmentNodes(m.bodyStructure);
    const saved: string[] = [];
    for (const [index, node] of nodes.entries()) {
      if (!node.part) continue;
      const dl = await s.client.download(String(ref.uid), node.part, { uid: true });
      if (!("content" in dl) || !dl.content) continue;
      const target = await uniquePath(outDir, safeName(node.dispositionParameters?.filename ?? node.parameters?.name, index));
      await pipeline(dl.content, createWriteStream(target, { flags: "wx" }));
      saved.push(target);
    }
    return saved;
  });
}
