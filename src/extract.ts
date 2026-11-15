import { parse as parseHtml } from "node-html-parser";

export interface Code {
  value: string;
  context: string;
}

export type LinkKind = "verification" | "reset" | "magic" | "unsubscribe" | "other";

export interface Link {
  url: string;
  kind: LinkKind;
  text: string;
}

const KEYWORDS =
  /\b(?:codes?|verification|verify|otp|one-time|passcode|pin|security code|token)\b|bestätigung|sicherheitscode|einmal|kennwort|anmeldecode/i;
const CANDIDATE =
  /(?<![\w-])(\d{3}[ -]\d{3}|\d{4,8}|(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{5,8})(?![\w-])/g;
const URL_IN_TEXT = /https?:\/\/[^\s<>"')\]]+/g;
const MAX_CODES = 3;
const MAX_OTHER_LINKS = 10;

function oneLine(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

function standsAlone(text: string, start: number, end: number): boolean {
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  const nl = text.indexOf("\n", end);
  const lineEnd = nl === -1 ? text.length : nl;
  return text.slice(lineStart, start).trim() === "" && text.slice(end, lineEnd).trim() === "";
}

export function extractCodes(text: string): Code[] {
  const clean = text.replace(URL_IN_TEXT, (u) => " ".repeat(u.length));
  const found: Code[] = [];
  for (const m of clean.matchAll(CANDIDATE)) {
    const raw = m[1];
    if (!raw) continue;
    const start = m.index;
    const end = start + raw.length;
    const value = raw.replace(/[ -]/g, "");
    const before80 = clean.slice(Math.max(0, start - 80), start);
    const before20 = clean.slice(Math.max(0, start - 20), start);
    const keyword = KEYWORDS.test(before80);
    if (!keyword && !standsAlone(clean, start, end)) continue;
    if (/^(19|20)\d\d$/.test(value) && !KEYWORDS.test(before20)) continue;
    if (found.some((c) => c.value === value)) continue;
    found.push({ value, context: oneLine(text.slice(Math.max(0, start - 40), end + 40)) });
    if (found.length >= MAX_CODES) break;
  }
  return found;
}

export function classifyLink(url: string, text: string): LinkKind {
  const s = `${url} ${text}`.toLowerCase();
  if (/unsubscribe|abmelden|abbestellen|opt-?out/.test(s)) return "unsubscribe";
  if (/reset|password|passwort|kennwort/.test(s)) return "reset";
  if (/magic|sign-?in|log-?in|anmelden/.test(s)) return "magic";
  if (/verif|confirm|activat|validat|bestätig|aktivier|token/.test(s)) return "verification";
  return "other";
}

function isHttp(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

export function extractLinks(html: string | undefined, text: string, listUnsubscribe?: string): Link[] {
  const candidates: { url: string; text: string; forced?: LinkKind }[] = [];
  if (html) {
    for (const a of parseHtml(html).querySelectorAll("a[href]")) {
      candidates.push({ url: (a.getAttribute("href") ?? "").trim(), text: oneLine(a.text) });
    }
  }
  for (const m of text.matchAll(URL_IN_TEXT)) candidates.push({ url: m[0], text: "" });
  if (listUnsubscribe) {
    for (const m of listUnsubscribe.matchAll(/<([^>]+)>/g)) {
      if (m[1]) candidates.push({ url: m[1].trim(), text: "", forced: "unsubscribe" });
    }
  }
  const links: Link[] = [];
  let others = 0;
  for (const c of candidates) {
    if (!isHttp(c.url) || links.some((l) => l.url === c.url)) continue;
    const kind = c.forced ?? classifyLink(c.url, c.text);
    if (kind === "other") {
      if (others >= MAX_OTHER_LINKS) continue;
      others++;
    }
    links.push({ url: c.url, kind, text: c.text });
  }
  return links;
}
