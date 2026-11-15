import { describe, expect, it } from "vitest";
import { decodeId, encodeId, InvalidIdError, validityTag } from "../../src/ids.ts";

describe("message ids", () => {
  it("validityTag is the last 3 base36 chars", () => {
    expect(validityTag(1794702901n)).toBe(1794702901n.toString(36).slice(-3));
  });
  it("uses prefixes i/s/o", () => {
    expect(encodeId({ role: "inbox", uid: 4711, uidValidity: 1794702901n })).toMatch(/^i4711-[0-9a-z]{3}$/);
    expect(encodeId({ role: "junk", uid: 12, uidValidity: 5n })).toMatch(/^s12-/);
    expect(encodeId({ role: "sent", uid: 88, uidValidity: 5n })).toMatch(/^o88-/);
  });
  it("round trips", () => {
    const ref = { role: "junk" as const, uid: 99, uidValidity: 1794702901n };
    expect(decodeId(encodeId(ref))).toEqual({ role: "junk", uid: 99, validityTag: validityTag(ref.uidValidity) });
  });
  it.each(["x12-abc", "i-abc", "i12", "i0-abc", ""])("rejects %s", (id) => {
    expect(() => decodeId(id)).toThrow(InvalidIdError);
  });
});
