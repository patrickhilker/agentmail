import { describe, expect, it } from "vitest";
import { extractCodes, extractLinks } from "../../src/extract.ts";
import { parseMessage } from "../../src/parse.ts";
import { fixture } from "../fixtures.ts";

const values = (text: string) => extractCodes(text).map((c) => c.value);

describe("extractCodes", () => {
  it("finds code split across spans (github)", async () => {
    const m = await parseMessage(fixture("github-otp.eml"), { full: false });
    expect(m.codes.map((c) => c.value)).toEqual(["123456"]);
  });
  it("finds german code", async () => {
    const m = await parseMessage(fixture("german-umlaut.eml"), { full: false });
    expect(m.codes.map((c) => c.value)).toEqual(["482913"]);
  });
  it("finds alphanumeric code", async () => {
    const m = await parseMessage(fixture("alnum-code.eml"), { full: false });
    expect(m.codes.map((c) => c.value)).toEqual(["X7K2P9"]);
  });
  it("ignores newsletter numbers", async () => {
    const m = await parseMessage(fixture("newsletter.eml"), { full: false });
    expect(m.codes).toEqual([]);
  });
  it("joins grouped digits after keyword", () => {
    expect(values("Your code: 123 456")).toEqual(["123456"]);
    expect(values("Your code: 123-456")).toEqual(["123456"]);
  });
  it("accepts a code alone on its own line", () => {
    expect(values("Use this to continue:\n\n839201\n\nThanks")).toEqual(["839201"]);
  });
  it("rejects year-like values unless keyword is close", () => {
    expect(values("Verification for your account created in the year 2024 was done")).toEqual([]);
    expect(values("PIN: 2024")).toEqual(["2024"]);
  });
  it("dedupes and caps at 3", () => {
    expect(values("code 111111 code 111111 code 222222 code 333333 code 444444")).toEqual(["111111", "222222", "333333"]);
  });
  it("includes context", () => {
    expect(extractCodes("Your code: 654321")[0]?.context).toContain("Your code");
  });
});

describe("extractLinks", () => {
  it("classifies verification and unsubscribe links, excludes mailto", async () => {
    const m = await parseMessage(fixture("verify-link.eml"), { full: false });
    const verification = m.links.filter((l) => l.kind === "verification");
    expect(verification).toEqual([
      { url: "https://shop.example/account/confirm?t=abc123", kind: "verification", text: "Confirm your email" },
    ]);
    expect(m.links.some((l) => l.kind === "unsubscribe")).toBe(true);
    expect(m.links.some((l) => l.url.startsWith("mailto:"))).toBe(false);
  });
  it("includes List-Unsubscribe header", () => {
    const links = extractLinks(undefined, "", "<https://x.example/unsub>, <mailto:u@x.example>");
    expect(links).toEqual([{ url: "https://x.example/unsub", kind: "unsubscribe", text: "" }]);
  });
  it("classifies reset", async () => {
    const m = await parseMessage(fixture("reset.eml"), { full: false });
    expect(m.links.map((l) => l.kind)).toContain("reset");
  });
  it("classifies magic", async () => {
    const m = await parseMessage(fixture("magic-login.eml"), { full: false });
    expect(m.links.find((l) => l.url.includes("magic"))?.kind).toBe("magic");
  });
  it("caps other links at 10", () => {
    const text = Array.from({ length: 15 }, (_, i) => `https://x.example/p${i}`).join("\n");
    expect(extractLinks(undefined, text).filter((l) => l.kind === "other")).toHaveLength(10);
  });
});
