import type { MessageDetail, MessageSummary } from "./messages.ts";
import type { Address } from "./parse.ts";

export function addr(a: Address | null): string {
  if (!a) return "(unknown)";
  return a.name ? `${a.name} <${a.address}>` : a.address;
}

export function summaryLine(m: MessageSummary): string {
  const flags = `${m.read ? " " : "*"}${m.folder === "junk" ? " [spam]" : ""}${m.hasAttachments ? " [att]" : ""}`;
  const who = m.folder === "sent" ? `to ${m.to.map((t) => t.address).join(", ")}` : (m.from?.address ?? "(unknown)");
  return `${m.id.padEnd(12)} ${m.date.slice(0, 16).replace("T", " ")}  ${who}  → ${m.identity ?? "(no identity)"}  ${m.subject}${flags}`;
}

export function detailText(m: MessageDetail): string {
  const lines = [
    `id:      ${m.id}${m.folder === "junk" ? "  [spam folder]" : ""}`,
    `date:    ${m.date}`,
    `from:    ${addr(m.from)}`,
    `to:      ${m.to.map(addr).join(", ")}`,
  ];
  if (m.cc.length) lines.push(`cc:      ${m.cc.map(addr).join(", ")}`);
  lines.push(`subject: ${m.subject}`);
  if (m.identity) lines.push(`identity: ${m.identity}`);
  if (m.codes.length) lines.push(`codes:   ${m.codes.map((c) => c.value).join(", ")}`);
  const links = m.links.filter((l) => l.kind !== "other");
  for (const l of links) lines.push(`link (${l.kind}): ${l.url}`);
  for (const a of m.attachments) lines.push(`attachment: ${a.filename} (${a.contentType}, ${a.size} bytes)`);
  lines.push("", m.text);
  if (m.quotedTrimmed) lines.push("", "[quoted text trimmed, use --full]");
  return lines.join("\n");
}
