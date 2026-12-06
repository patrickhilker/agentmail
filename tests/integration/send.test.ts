import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import nodemailer from "nodemailer";
import { simpleParser } from "mailparser";
import { ImapFlow } from "imapflow";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createIdentity, retireIdentity } from "../../src/identities.ts";
import { closeSession, openSession, type Session } from "../../src/imap.ts";
import { listInbox } from "../../src/messages.ts";
import { sendMail } from "../../src/send.ts";
import { UserError } from "../../src/errors.ts";
import { countMessages, deliver, mail, resetMailbox, testConfig } from "./helpers.ts";

const ME = "me-1@example.test";
let s: Session;
const transport = () => nodemailer.createTransport({ streamTransport: true, buffer: true });

beforeEach(async () => {
  await resetMailbox();
  s = await openSession(testConfig());
  await createIdentity(s, { local: "me-1", purpose: "test" });
});
afterEach(async () => closeSession(s));

const input = { from: ME, to: ["bob@remote.example"], cc: [], subject: "Hi", body: "Hallo Bob, schöne Grüße", attachments: [] };

async function lastSent(): Promise<Buffer> {
  const client = new ImapFlow({ host: "127.0.0.1", port: 31143, secure: false, auth: { user: "agent@example.test", pass: "test" }, logger: false });
  await client.connect();
  await client.mailboxOpen("INBOX.Sent");
  const msg = await client.fetchOne("*", { source: true, flags: true });
  await client.logout();
  if (!msg || !msg.source) throw new Error("no sent message");
  expect(msg.flags?.has("\\Seen")).toBe(true);
  return msg.source;
}

describe("sendMail", () => {
  it("rejects unknown and retired identities", async () => {
    await expect(sendMail(s, { ...input, from: "nobody@example.test" }, transport())).rejects.toBeInstanceOf(UserError);
    await createIdentity(s, { local: "old-1", purpose: "x" });
    await retireIdentity(s, "old-1@example.test");
    await expect(sendMail(s, { ...input, from: "old-1@example.test" }, transport())).rejects.toThrow(/identity/);
  });

  it("appends the sent message to Sent", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kim-"));
    const file = join(dir, "notes.txt");
    await writeFile(file, "attached text");
    const res = await sendMail(s, { ...input, attachments: [file] }, transport());
    expect(res.messageId).toMatch(/^<.+@example\.test>$/);
    expect(res.sentId).toMatch(/^o\d+-/);
    const parsed = await simpleParser(await lastSent());
    expect(parsed.from?.value[0]?.address).toBe(ME);
    expect(parsed.messageId).toBe(res.messageId);
    expect(parsed.text?.trim()).toBe("Hallo Bob, schöne Grüße");
    expect(parsed.attachments.map((a) => a.filename)).toEqual(["notes.txt"]);
  });

  it("builds a threaded reply", async () => {
    await deliver(
      mail({ to: ME, from: "Bob <bob@remote.example>", subject: "Frage", messageId: "<q1@remote.example>", headers: { References: "<q0@remote.example>", "Reply-To": "bob-replies@remote.example" } }),
    );
    const [orig] = await listInbox(s, { unread: false, all: false, limit: 5 });
    if (!orig) throw new Error("missing");
    await sendMail(s, { from: ME, to: [], cc: [], body: "Antwort", inReplyTo: orig.id, attachments: [] }, transport());
    const parsed = await simpleParser(await lastSent());
    expect(parsed.inReplyTo).toBe("<q1@remote.example>");
    expect(parsed.references).toEqual(["<q0@remote.example>", "<q1@remote.example>"]);
    expect(parsed.subject).toBe("Re: Frage");
    expect(parsed.to && !Array.isArray(parsed.to) ? parsed.to.value[0]?.address : "").toBe("bob-replies@remote.example");
  });

  it("sets Reply-To only when given", async () => {
    await sendMail(s, input, transport());
    expect((await simpleParser(await lastSent())).replyTo).toBeUndefined();
    await sendMail(s, { ...input, replyTo: ["Human <human@remote.example>"] }, transport());
    const parsed = await simpleParser(await lastSent());
    expect(parsed.replyTo?.value[0]?.address).toBe("human@remote.example");
    expect(parsed.from?.value[0]?.address).toBe(ME);
  });

  it("sends Markdown as text plus HTML alternative only when asked", async () => {
    await sendMail(s, input, transport());
    expect((await simpleParser(await lastSent())).html).toBe(false);
    await sendMail(s, { ...input, body: "## Stand\n\n- **fertig**", markdown: true }, transport());
    const parsed = await simpleParser(await lastSent());
    expect(parsed.text?.trim()).toBe("## Stand\n\n- **fertig**");
    expect(parsed.html).toContain("<strong>fertig</strong>");
  });

  it("rejects a message id passed as Reply-To address", async () => {
    await expect(sendMail(s, { ...input, replyTo: ["i42-k3f"] }, transport())).rejects.toThrow(/--in-reply-to/);
  });

  it("enforces the per-identity hourly limit", async () => {
    s.config.limits.perIdentityPerHour = 2;
    await deliver(mail({ from: ME, to: "x@remote.example" }), "INBOX.Sent", new Date(Date.now() - 2 * 3_600_000));
    await sendMail(s, input, transport());
    await sendMail(s, input, transport());
    const err = await sendMail(s, input, transport()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UserError);
    if (err instanceof UserError) {
      expect(err.exitCode).toBe(4);
      expect(err.message).toMatch(/2 per hour/);
    }
  });

  it("enforces the global hourly limit", async () => {
    s.config.limits.globalPerHour = 1;
    await createIdentity(s, { local: "me-2", purpose: "x" });
    await sendMail(s, input, transport());
    await expect(sendMail(s, { ...input, from: "me-2@example.test" }, transport())).rejects.toThrow(/1 per hour/);
  });

  it("does not append when appendSent is false", async () => {
    s.config.appendSent = false;
    const res = await sendMail(s, input, transport());
    expect(res.sentId).toBeNull();
    expect(await countMessages("INBOX.Sent")).toBe(0);
  });

  it("uses a readable sender name: send option over identity name over config fromName", async () => {
    const named = await openSession(testConfig({ fromName: "Default Name" }));
    try {
      await createIdentity(named, { local: "named-1", purpose: "x", name: "Jürgen Müller" });
      await sendMail(named, input, transport());
      expect((await simpleParser(await lastSent())).from?.value[0]).toEqual({ address: ME, name: "Default Name" });
      await sendMail(named, { ...input, from: "named-1@example.test" }, transport());
      expect((await simpleParser(await lastSent())).from?.value[0]).toEqual({ address: "named-1@example.test", name: "Jürgen Müller" });
      await sendMail(named, { ...input, from: "named-1@example.test", fromName: "Team X" }, transport());
      expect((await simpleParser(await lastSent())).from?.value[0]).toEqual({ address: "named-1@example.test", name: "Team X" });
    } finally {
      await closeSession(named);
    }
  });
});
