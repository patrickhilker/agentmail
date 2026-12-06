import { describe, expect, it } from "vitest";
import { markdownToHtml } from "../../src/markdown.ts";

describe("markdownToHtml", () => {
  it("renders headings, lists, emphasis and links", () => {
    const html = markdownToHtml("## Ergebnis\n\n- **wichtig**: [Ticket](https://example.com/t/1)\n- zweiter Punkt");
    expect(html).toContain("<h2");
    expect(html).toContain("<strong>wichtig</strong>");
    expect(html).toContain('<a href="https://example.com/t/1">Ticket</a>');
    expect(html).toContain("<li>zweiter Punkt</li>");
  });

  it("produces a complete document with charset and inline styles", () => {
    const html = markdownToHtml("Hallo");
    expect(html).toMatch(/^<!DOCTYPE html>/);
    expect(html).toContain('<meta charset="utf-8">');
    expect(html).toContain("<p>Hallo</p>");
  });

  it("escapes raw HTML instead of passing it through", () => {
    const html = markdownToHtml('Text <img src=x onerror="alert(1)"> mehr\n\n<script>alert(2)</script>');
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("does not turn javascript: links into anchors", () => {
    const html = markdownToHtml("[klick](javascript:alert(1))");
    expect(html).not.toContain('href="javascript:');
  });

  it("turns bare URLs into links", () => {
    const html = markdownToHtml("siehe https://example.com/x");
    expect(html).toContain('<a href="https://example.com/x">https://example.com/x</a>');
  });

  it("keeps line breaks inside a paragraph", () => {
    expect(markdownToHtml("eins\nzwei")).toContain("eins<br>zwei");
  });
});
