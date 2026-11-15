import { describe, expect, it } from "vitest";
import { generateLocalpart, validateLocalpart } from "../../src/localpart.ts";

const reserved = ["postmaster", "abuse"];

describe("generateLocalpart", () => {
  it("slugifies the purpose", () => {
    expect(generateLocalpart("Account bei Shop XY", () => "k3f9")).toBe("account-bei-shop-xy-k3f9");
  });
  it("transliterates umlauts", () => {
    expect(generateLocalpart("Größe Übung", () => "k3f9")).toBe("groesse-uebung-k3f9");
  });
  it("limits slug to 24 chars", () => {
    const l = generateLocalpart("a very long purpose text that goes on and on", () => "k3f9");
    expect(l.length).toBeLessThanOrEqual(24 + 5);
    expect(l).toMatch(/^[a-z0-9-]+-k3f9$/);
    expect(l).not.toMatch(/--/);
  });
  it("falls back to id-", () => {
    expect(generateLocalpart("!!!", () => "k3f9")).toBe("id-k3f9");
  });
});

describe("validateLocalpart", () => {
  it("accepts normal localparts", () => {
    expect(() => validateLocalpart("shop.xy_1-a", reserved)).not.toThrow();
  });
  it.each(["Postmaster", "", "a".repeat(65), "has space", "Upper", ".lead", "trail.", "ümlaut"])("rejects %j", (l) => {
    expect(() => validateLocalpart(l, reserved)).toThrow();
  });
});
