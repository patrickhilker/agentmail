import { describe, expect, it } from "vitest";
import { replySubject } from "../../src/send.ts";

describe("replySubject", () => {
  it("adds Re: once", () => {
    expect(replySubject("Hallo")).toBe("Re: Hallo");
    expect(replySubject("Re: Hallo")).toBe("Re: Hallo");
    expect(replySubject("RE: Hallo")).toBe("RE: Hallo");
    expect(replySubject("AW: Hallo")).toBe("AW: Hallo");
    expect(replySubject("")).toBe("Re:");
  });
});
