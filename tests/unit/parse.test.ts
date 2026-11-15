import { describe, expect, it } from "vitest";
import { parseMessage, trimQuoted } from "../../src/parse.ts";
import { fixture } from "../fixtures.ts";

describe("parseMessage", () => {
  it("decodes umlauts in subject, from and body", async () => {
    const m = await parseMessage(fixture("german-umlaut.eml"), { full: false });
    expect(m.subject).toBe("Bestätigung Ihrer Anmeldung");
    expect(m.from).toEqual({ name: "Bürgerportal", address: "info@portal.example" });
    expect(m.text).toContain("Grüßen");
  });
  it("renders html-only mail as text", async () => {
    const m = await parseMessage(fixture("github-otp.eml"), { full: false });
    expect(m.text).toContain("Verification code:");
    expect(m.text).not.toContain("<span>");
  });
  it("reads ids and references", async () => {
    const m = await parseMessage(fixture("reply-quoted.eml"), { full: false });
    expect(m.messageId).toBe("<q2@partner.example>");
    expect(m.inReplyTo).toBe("<q1@example.test>");
    expect(m.references).toEqual(["<q0@example.test>", "<q1@example.test>"]);
  });
  it("trims quoted text unless full", async () => {
    const m = await parseMessage(fixture("reply-quoted.eml"), { full: false });
    expect(m.text).toContain("Dienstag passt");
    expect(m.text).not.toContain("passt Ihnen Dienstag?");
    expect(m.quotedTrimmed).toBe(true);
    const full = await parseMessage(fixture("reply-quoted.eml"), { full: true });
    expect(full.text).toContain("passt Ihnen Dienstag?");
    expect(full.quotedTrimmed).toBe(false);
  });
  it("lists attachments and delivered-to", async () => {
    const m = await parseMessage(fixture("attachment.eml"), { full: false });
    expect(m.attachments).toHaveLength(1);
    expect(m.attachments[0]).toMatchObject({ index: 0, filename: "invoice.pdf", contentType: "application/pdf" });
    expect(m.attachments[0]?.size).toBeGreaterThan(0);
    expect(m.deliveredTo).toEqual(["contact-1234@example.test"]);
  });
});

describe("trimQuoted", () => {
  it("cuts at english 'On ... wrote:'", () => {
    expect(trimQuoted("Yes.\n\nOn Mon, Nov 9, 2026 at 9:00 Bob <b@x> wrote:\n> hi")).toEqual({ text: "Yes.", trimmed: true });
  });
  it("cuts at original message separators", () => {
    expect(trimQuoted("Ok\n-----Ursprüngliche Nachricht-----\nVon: x").text).toBe("Ok");
    expect(trimQuoted("Ok\n-----Original Message-----\nFrom: x").text).toBe("Ok");
  });
  it("cuts trailing > block", () => {
    expect(trimQuoted("Ok\n> a\n> b\n")).toEqual({ text: "Ok", trimmed: true });
  });
  it("keeps inline quotes followed by text", () => {
    expect(trimQuoted("> a\nmy answer").trimmed).toBe(false);
  });
});
