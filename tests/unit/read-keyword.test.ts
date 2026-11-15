import { describe, expect, it } from "vitest";
import { chooseReadKeyword } from "../../src/imap.ts";

describe("chooseReadKeyword", () => {
  it("uses $AgentRead when custom keywords are allowed", () => {
    expect(chooseReadKeyword(new Set(["\\Seen", "\\*"]))).toBe("$AgentRead");
  });
  it("falls back to \\Seen", () => {
    expect(chooseReadKeyword(new Set(["\\Seen"]))).toBe("\\Seen");
    expect(chooseReadKeyword(undefined)).toBe("\\Seen");
  });
});
