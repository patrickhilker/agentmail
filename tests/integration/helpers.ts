import { ImapFlow } from "imapflow";
import type { Config } from "../../src/config.ts";
import { DEFAULT_RESERVED_LOCALPARTS } from "../../src/config.ts";

export const TEST_PASSWORD = "test";

export function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    imap: { host: "127.0.0.1", port: 31143, secure: false },
    smtp: { host: "127.0.0.1", port: 31587, secure: false },
    account: { user: "agent@example.test", password: TEST_PASSWORD },
    domains: ["example.test"],
    folders: {},
    limits: { perIdentityPerHour: 20 },
    reservedLocalparts: DEFAULT_RESERVED_LOCALPARTS,
    waitLookbackSeconds: 300,
    appendSent: true,
    autoUpdate: "off",
    ...overrides,
  };
}

async function withClient<T>(fn: (c: ImapFlow) => Promise<T>): Promise<T> {
  const c = testConfig();
  const client = new ImapFlow({
    host: c.imap.host,
    port: c.imap.port,
    secure: false,
    auth: { user: c.account.user, pass: c.account.password },
    logger: false,
  });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.logout();
  }
}

export async function resetMailbox(): Promise<void> {
  await withClient(async (client) => {
    const folders = await client.list();
    const deletable = folders
      .map((f) => f.path)
      .filter((p) => p !== "INBOX" && p !== "INBOX.Spam")
      .sort((a, b) => b.length - a.length);
    for (const path of deletable) await client.mailboxDelete(path).catch(() => undefined);
    for (const path of ["INBOX", "INBOX.Spam"]) {
      const box = await client.mailboxOpen(path);
      if (box.exists > 0) await client.messageDelete("1:*");
    }
  });
}

export async function deliver(raw: string, folder = "INBOX", date?: Date): Promise<number> {
  return withClient(async (client) => {
    const res = await client.append(folder, raw, [], date);
    return res && res.uid ? res.uid : 0;
  });
}

export async function flagsOf(folder: string, uid: number): Promise<Set<string>> {
  return withClient(async (client) => {
    await client.mailboxOpen(folder);
    const msg = await client.fetchOne(String(uid), { flags: true }, { uid: true });
    return msg && msg.flags ? msg.flags : new Set<string>();
  });
}

export async function listFolders(): Promise<string[]> {
  return withClient(async (client) => (await client.list()).map((f) => f.path).sort());
}

export async function countMessages(folder: string): Promise<number> {
  return withClient(async (client) => (await client.mailboxOpen(folder)).exists);
}

export function mail(opts: {
  to: string;
  from?: string;
  subject?: string;
  body?: string;
  messageId?: string;
  headers?: Record<string, string>;
  date?: Date;
}): string {
  const lines = [
    `From: ${opts.from ?? "Sender <sender@remote.example>"}`,
    `To: ${opts.to}`,
    `Subject: ${opts.subject ?? "Hello"}`,
    `Message-ID: ${opts.messageId ?? `<${Math.random().toString(36).slice(2)}@remote.example>`}`,
    `Date: ${(opts.date ?? new Date()).toUTCString()}`,
    ...Object.entries(opts.headers ?? {}).map(([k, v]) => `${k}: ${v}`),
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "",
    opts.body ?? "Hello there.",
    "",
  ];
  return lines.join("\r\n");
}
