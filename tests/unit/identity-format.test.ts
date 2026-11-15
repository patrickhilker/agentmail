import { describe, expect, it } from "vitest";
import { simpleParser } from "mailparser";
import { buildIdentityMessage, parseIdentityBody } from "../../src/identity-format.ts";

const base = {
  address: "shop-xy-k3f9@example.test",
  purpose: "Account bei Shöp: XY",
  created: new Date("2026-11-15T10:00:00.000Z"),
  createdBy: "host-a",
};

describe("identity format", () => {
  it("builds headers and body lines", async () => {
    const raw = buildIdentityMessage(base);
    expect(raw).toMatch(/^Subject: shop-xy-k3f9@example\.test$/m);
    expect(raw).toMatch(/^From: shop-xy-k3f9@example\.test$/m);
    expect(raw).toMatch(/^X-Agentmail: identity$/m);
    const parsed = await simpleParser(raw);
    expect(parsed.text).toContain("address: shop-xy-k3f9@example.test");
    expect(parsed.text).toContain("purpose: Account bei Shöp: XY");
    expect(parsed.text).toContain("created: 2026-11-15T10:00:00.000Z");
    expect(parsed.text).toContain("createdBy: host-a");
  });
  it("round trips through a mail parser, keeping ': ' and umlauts", async () => {
    const parsed = await simpleParser(buildIdentityMessage(base));
    expect(parseIdentityBody(parsed.text ?? "")).toEqual(base);
  });
  it("collapses newlines in purpose", async () => {
    const parsed = await simpleParser(buildIdentityMessage({ ...base, purpose: "line1\nline2\r\nline3" }));
    expect(parseIdentityBody(parsed.text ?? "").purpose).toBe("line1 line2 line3");
  });
  it("round trips an optional display name", async () => {
    const withName = { ...base, name: "Jürgen Müller" };
    const parsed = await simpleParser(buildIdentityMessage(withName));
    expect(parseIdentityBody(parsed.text ?? "")).toEqual(withName);
  });
});
