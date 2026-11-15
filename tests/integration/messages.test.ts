import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createIdentity } from "../../src/identities.ts";
import { closeSession, openSession, type Session } from "../../src/imap.ts";
import { getThread, listInbox, readMessage, saveAttachments } from "../../src/messages.ts";
import { fixture } from "../fixtures.ts";
import { deliver, flagsOf, mail, resetMailbox, testConfig } from "./helpers.ts";

let s: Session;
const ME = "me-1@example.test";
const OTHER = "other-1@example.test";

beforeEach(async () => {
  await resetMailbox();
  s = await openSession(testConfig());
  await createIdentity(s, { local: "me-1", purpose: "test" });
});
afterEach(async () => closeSession(s));

const base = { identity: undefined, unread: false, all: false, limit: 20 };

describe("listInbox", () => {
  it("shows only mail to active identities unless --all", async () => {
    await deliver(mail({ to: ME, subject: "for me" }));
    await deliver(mail({ to: "random-spam@example.test", subject: "noise" }));
    expect((await listInbox(s, base)).map((m) => m.subject)).toEqual(["for me"]);
    expect((await listInbox(s, { ...base, all: true })).map((m) => m.subject).sort()).toEqual(["for me", "noise"]);
  });

  it("includes spam folder, newest first, with limit", async () => {
    await deliver(mail({ to: ME, subject: "old" }), "INBOX", new Date("2026-11-01T10:00:00Z"));
    await deliver(mail({ to: ME, subject: "spammy" }), "INBOX.Spam", new Date("2026-11-02T10:00:00Z"));
    await deliver(mail({ to: ME, subject: "new" }), "INBOX", new Date("2026-11-03T10:00:00Z"));
    const list = await listInbox(s, base);
    expect(list.map((m) => [m.subject, m.folder])).toEqual([
      ["new", "inbox"],
      ["spammy", "junk"],
      ["old", "inbox"],
    ]);
    expect(list[0]).toMatchObject({ identity: ME, read: false });
    expect(list[0]?.id).toMatch(/^i\d+-/);
    expect(list[1]?.id).toMatch(/^s\d+-/);
    expect(await listInbox(s, { ...base, limit: 2 })).toHaveLength(2);
  });

  it("filters by identity and unread", async () => {
    await createIdentity(s, { local: "other-1", purpose: "test" });
    await deliver(mail({ to: ME, subject: "a" }));
    await deliver(mail({ to: OTHER, subject: "b" }));
    expect((await listInbox(s, { ...base, identity: OTHER })).map((m) => m.subject)).toEqual(["b"]);
    const [first] = await listInbox(s, { ...base, identity: ME });
    if (!first) throw new Error("missing");
    await readMessage(s, first.id, { markRead: true, full: false });
    expect((await listInbox(s, { ...base, unread: true })).map((m) => m.subject)).toEqual(["b"]);
  });

  it("matches identity via Delivered-To when not in To/Cc", async () => {
    await deliver(mail({ to: "undisclosed-recipients:;", subject: "bcc", headers: { "Delivered-To": ME } }));
    const list = await listInbox(s, base);
    expect(list.map((m) => [m.subject, m.identity])).toEqual([["bcc", ME]]);
  });
});

describe("readMessage", () => {
  it("sets $AgentRead but not \\Seen, can mark unread", async () => {
    const uid = await deliver(mail({ to: ME, body: "Your code: 654321" }));
    const [m] = await listInbox(s, base);
    if (!m) throw new Error("missing");
    const detail = await readMessage(s, m.id, { markRead: true, full: false });
    expect(detail.codes.map((c) => c.value)).toEqual(["654321"]);
    let flags = await flagsOf("INBOX", uid);
    expect(flags.has("$AgentRead")).toBe(true);
    expect(flags.has("\\Seen")).toBe(false);
    await readMessage(s, m.id, { markRead: false, full: false });
    flags = await flagsOf("INBOX", uid);
    expect(flags.has("$AgentRead")).toBe(false);
  });

  it("decodes umlauts", async () => {
    await deliver(fixture("german-umlaut.eml").toString("utf8").replace("portal-1234@example.test", ME));
    const [m] = await listInbox(s, base);
    expect(m?.subject).toBe("Bestätigung Ihrer Anmeldung");
    if (!m) throw new Error("missing");
    const d = await readMessage(s, m.id, { markRead: false, full: false });
    expect(d.text).toContain("Grüßen");
    expect(d.codes[0]?.value).toBe("482913");
  });

  it("rejects stale and unknown ids", async () => {
    await deliver(mail({ to: ME }));
    const [m] = await listInbox(s, base);
    if (!m) throw new Error("missing");
    const stale = m.id.replace(/-[0-9a-z]{3}$/, "-zzz");
    await expect(readMessage(s, stale, { markRead: false, full: false })).rejects.toThrow(/no longer valid/);
    const unknown = m.id.replace(/^i\d+/, "i999");
    await expect(readMessage(s, unknown, { markRead: false, full: false })).rejects.toThrow(/not found/);
  });
});

describe("getThread", () => {
  it("collects a conversation across inbox and sent", async () => {
    await deliver(mail({ to: ME, subject: "Q", messageId: "<a@remote.example>", date: new Date("2026-11-01T10:00:00Z") }), "INBOX", new Date("2026-11-01T10:00:00Z"));
    await deliver(
      mail({ from: ME, to: "sender@remote.example", subject: "Re: Q", messageId: "<b@example.test>", headers: { "In-Reply-To": "<a@remote.example>", References: "<a@remote.example>" }, date: new Date("2026-11-02T10:00:00Z") }),
      "INBOX.Sent",
      new Date("2026-11-02T10:00:00Z"),
    );
    await deliver(
      mail({ to: ME, subject: "Re: Re: Q", messageId: "<c@remote.example>", headers: { "In-Reply-To": "<b@example.test>", References: "<a@remote.example> <b@example.test>" }, date: new Date("2026-11-03T10:00:00Z") }),
      "INBOX",
      new Date("2026-11-03T10:00:00Z"),
    );
    // The server's header search is fuzzy: "<a@remote.example>" also matches this id.
    await deliver(mail({ to: ME, subject: "unrelated", messageId: "<xa@remote.example>", headers: { References: "<zb@example.test>" } }));
    const list = await listInbox(s, base);
    const c = list.find((m) => m.subject === "Re: Re: Q");
    const a = list.find((m) => m.subject === "Q");
    if (!c || !a) throw new Error("missing");
    expect((await getThread(s, c.id)).map((m) => m.subject)).toEqual(["Q", "Re: Q", "Re: Re: Q"]);
    expect((await getThread(s, a.id)).map((m) => m.folder)).toEqual(["inbox", "sent", "inbox"]);
    expect((await getThread(s, a.id)).find((m) => m.folder === "sent")?.read).toBe(true);
  });
});

describe("saveAttachments", () => {
  it("saves attachments, sanitizes names, avoids overwriting", async () => {
    const raw = fixture("attachment.eml").toString("utf8");
    await deliver(raw.replace('filename="invoice.pdf"', 'filename="../invoice.pdf"'));
    const [m] = await listInbox(s, { ...base, all: true });
    if (!m) throw new Error("missing");
    expect(m.hasAttachments).toBe(true);
    const dir = await mkdtemp(join(tmpdir(), "kim-"));
    await writeFile(join(dir, "invoice.pdf"), "existing");
    const saved = await saveAttachments(s, m.id, dir);
    expect(saved).toEqual([join(dir, "invoice (1).pdf")]);
    expect((await readFile(saved[0] ?? "")).toString("utf8")).toContain("%PDF");
    expect((await readdir(dir)).sort()).toEqual(["invoice (1).pdf", "invoice.pdf"]);
  });
});
