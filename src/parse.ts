import { convert } from "html-to-text";
import { simpleParser, type AddressObject } from "mailparser";
import { extractCodes, extractLinks, type Code, type Link } from "./extract.ts";

export interface Address {
  name: string;
  address: string;
}

export interface AttachmentMeta {
  index: number;
  filename: string;
  contentType: string;
  size: number;
}

export interface ParsedMessage {
  messageId: string | null;
  inReplyTo: string | null;
  references: string[];
  date: Date | null;
  from: Address | null;
  to: Address[];
  cc: Address[];
  deliveredTo: string[];
  replyTo: Address | null;
  subject: string;
  text: string;
  quotedTrimmed: boolean;
  codes: Code[];
  links: Link[];
  attachments: AttachmentMeta[];
}

function addresses(field: AddressObject | AddressObject[] | undefined): Address[] {
  if (!field) return [];
  const list = Array.isArray(field) ? field : [field];
  return list.flatMap((o) =>
    o.value.flatMap((a) => (a.address ? [{ name: a.name ?? "", address: a.address.toLowerCase() }] : [])),
  );
}

export function htmlToText(html: string): string {
  return convert(html, {
    wordwrap: false,
    selectors: [
      { selector: "a", options: { ignoreHref: true } },
      { selector: "img", format: "skip" },
    ],
  });
}

const CUT_LINE = [
  /^On .+ wrote:$/,
  /^Am .+ schrieb .+:$/,
  /^-{2,}\s*(?:Original Message|Ursprüngliche Nachricht)\s*-{2,}$/i,
];

export function trimQuoted(text: string): { text: string; trimmed: boolean } {
  const lines = text.split(/\r?\n/);
  let cut = lines.findIndex((l) => CUT_LINE.some((r) => r.test(l.trim())));
  if (cut === -1) {
    let i = lines.length - 1;
    while (i >= 0 && (lines[i] ?? "").trim() === "") i--;
    let j = i;
    while (j >= 0 && (lines[j] ?? "").trimStart().startsWith(">")) j--;
    if (j < i) cut = j + 1;
  }
  if (cut === -1) return { text, trimmed: false };
  return { text: lines.slice(0, cut).join("\n").trimEnd(), trimmed: true };
}

function headerLineValue(lines: readonly { key: string; line: string }[], key: string): string[] {
  return lines.filter((h) => h.key === key).map((h) => h.line.slice(h.line.indexOf(":") + 1).trim());
}

export async function parseMessage(raw: Buffer, opts: { full: boolean }): Promise<ParsedMessage> {
  const p = await simpleParser(raw);
  const html = typeof p.html === "string" ? p.html : undefined;
  const fullText = (p.text && p.text.trim() ? p.text : html ? htmlToText(html) : "").trim();
  const trimmed = opts.full ? { text: fullText, trimmed: false } : trimQuoted(fullText);
  const delivered = [
    ...headerLineValue(p.headerLines, "delivered-to"),
    ...headerLineValue(p.headerLines, "x-original-to"),
  ].map((a) => a.toLowerCase());
  const references = p.references === undefined ? [] : Array.isArray(p.references) ? p.references : p.references.split(/\s+/);
  const listUnsubscribe = headerLineValue(p.headerLines, "list-unsubscribe").join(", ");
  return {
    messageId: p.messageId ?? null,
    inReplyTo: p.inReplyTo ?? null,
    references,
    date: p.date ?? null,
    from: addresses(p.from)[0] ?? null,
    to: addresses(p.to),
    cc: addresses(p.cc),
    deliveredTo: [...new Set(delivered)],
    replyTo: addresses(p.replyTo)[0] ?? null,
    subject: p.subject ?? "",
    text: trimmed.text,
    quotedTrimmed: trimmed.trimmed,
    codes: extractCodes(fullText),
    links: extractLinks(html, fullText, listUnsubscribe || undefined),
    attachments: p.attachments.map((a, index) => ({
      index,
      filename: a.filename ?? `attachment-${index}`,
      contentType: a.contentType,
      size: a.size,
    })),
  };
}
