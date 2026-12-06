import { Marked, type Tokens } from "marked";

/** Mail clients ignore <style> blocks unreliably, so the few styles live inline on the wrapper. */
const WRAPPER_STYLE =
  "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;" +
  "font-size:15px;line-height:1.5;color:#1f2328;max-width:720px;";

const SAFE_URL = /^(https?:|mailto:|#)/i;

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

const marked = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    // Raw HTML in the source is shown as text: the body may quote untrusted content.
    html(token: Tokens.HTML | Tokens.Tag): string {
      return escapeHtml(token.text);
    },
    link(token: Tokens.Link): string | false {
      if (!SAFE_URL.test(token.href)) return escapeHtml(token.text);
      return false;
    },
    image(token: Tokens.Image): string {
      return escapeHtml(token.text || token.href);
    },
  },
});

/** Renders a Markdown mail body to a self-contained HTML document. */
export function markdownToHtml(markdown: string): string {
  const body = marked.parse(markdown, { async: false });
  return (
    '<!DOCTYPE html>\n<html><head><meta charset="utf-8"></head>' +
    `<body><div style="${WRAPPER_STYLE}">\n${body}</div></body></html>\n`
  );
}
