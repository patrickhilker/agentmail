import { ImapFlow, type ListResponse } from "imapflow";
import type { Config } from "./config.ts";
import { errorText, redact, UserError } from "./errors.ts";
import type { FolderRole } from "./ids.ts";

export interface Folders {
  inbox: string;
  junk: string | null;
  sent: string;
  identities: string;
}

export interface Session {
  client: ImapFlow;
  folders: Folders;
  readKeyword: string;
  config: Config;
}

export const AGENT_READ = "$AgentRead";

export function chooseReadKeyword(permanentFlags: Set<string> | undefined): string {
  return permanentFlags?.has("\\*") ? AGENT_READ : "\\Seen";
}

export function createClient(config: Config, opts: { autoIdleDelay?: number } = {}): ImapFlow {
  const client = new ImapFlow({
    host: config.imap.host,
    port: config.imap.port,
    secure: config.imap.secure,
    auth: { user: config.account.user, pass: config.account.password },
    logger: false,
    clientInfo: { name: "ki-mailer" },
    // Fail fast instead of imapflow's 90 s default when a host is unreachable or silent.
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    ...(opts.autoIdleDelay === undefined ? {} : { autoIdleDelay: opts.autoIdleDelay }),
  });
  // Errors surface through the awaited calls; avoid crashing on the event.
  client.on("error", () => undefined);
  return client;
}

export async function connectClient(config: Config, opts: { autoIdleDelay?: number } = {}): Promise<ImapFlow> {
  const client = createClient(config, opts);
  try {
    await client.connect();
  } catch (e) {
    throw new UserError(
      redact(`cannot log in to IMAP server ${config.imap.host}:${config.imap.port}: ${errorText(e)}`, [
        config.account.password,
      ]),
    );
  }
  return client;
}

const SENT_NAMES = ["Sent", "Sent Items", "Sent Messages", "Gesendet", "Gesendete Objekte", "Gesendete Elemente"];

async function ensureFolder(client: ImapFlow, list: ListResponse[], path: string): Promise<void> {
  if (list.some((f) => f.path === path)) return;
  await client.mailboxCreate(path);
}

export async function resolveFolders(client: ImapFlow, config: Config): Promise<Folders> {
  const list = await client.list();
  const prefix = client.namespace?.prefix ?? "";
  const delimiter = client.namespace?.delimiter ?? list[0]?.delimiter ?? ".";
  const bySpecialUse = (use: string) => list.find((f) => f.specialUse === use)?.path;
  const byName = SENT_NAMES.flatMap((n) => [`${prefix}${n}`, n]).find((p) => list.some((f) => f.path === p));

  const inbox = config.folders.inbox ?? "INBOX";
  const junk = config.folders.junk ?? bySpecialUse("\\Junk") ?? null;
  const sent = config.folders.sent ?? bySpecialUse("\\Sent") ?? byName ?? `${prefix}Sent`;
  const identities = config.folders.identities ?? `${prefix}Agent${delimiter}Identities`;

  if (junk) await ensureFolder(client, list, junk);
  await ensureFolder(client, list, sent);
  await ensureFolder(client, list, identities);
  return { inbox, junk, sent, identities };
}

export async function openSession(config: Config): Promise<Session> {
  const client = await connectClient(config);
  try {
    const folders = await resolveFolders(client, config);
    const box = await client.mailboxOpen(folders.inbox);
    const readKeyword = chooseReadKeyword(box.permanentFlags);
    await client.mailboxClose();
    return { client, folders, readKeyword, config };
  } catch (e) {
    await client.logout().catch(() => undefined);
    if (e instanceof UserError) throw e;
    throw new UserError(redact(`IMAP setup failed: ${errorText(e)}`, [config.account.password]));
  }
}

export async function closeSession(s: Session): Promise<void> {
  await s.client.logout().catch(() => undefined);
}

export function roleFolder(s: Session, role: FolderRole): string {
  if (role === "inbox") return s.folders.inbox;
  if (role === "sent") return s.folders.sent;
  if (!s.folders.junk) throw new UserError("this mailbox has no spam folder");
  return s.folders.junk;
}

export function watchedFolders(s: Session): { role: FolderRole; path: string }[] {
  const out: { role: FolderRole; path: string }[] = [{ role: "inbox", path: s.folders.inbox }];
  if (s.folders.junk) out.push({ role: "junk", path: s.folders.junk });
  return out;
}

export async function withMailbox<T>(
  s: Session,
  path: string,
  fn: (box: { uidValidity: bigint; exists: number; uidNext: number }) => Promise<T>,
): Promise<T> {
  const lock = await s.client.getMailboxLock(path);
  try {
    const box = s.client.mailbox;
    if (!box) throw new UserError(`cannot open folder ${path}`);
    return await fn({ uidValidity: box.uidValidity, exists: box.exists, uidNext: box.uidNext });
  } finally {
    lock.release();
  }
}

export function capabilities(s: Session): Record<string, boolean> {
  const has = (c: string) => s.client.capabilities.has(c);
  return {
    idle: has("IDLE"),
    specialUse: has("SPECIAL-USE"),
    uidplus: has("UIDPLUS"),
    customKeywords: s.readKeyword === AGENT_READ,
  };
}
