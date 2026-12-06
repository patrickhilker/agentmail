import { randomUUID } from "node:crypto";
import { access } from "node:fs/promises";
import { basename } from "node:path";
import nodemailer, { type Transporter } from "nodemailer";
import MailComposer from "nodemailer/lib/mail-composer";
import type { Config } from "./config.ts";
import { errorText, ExitCode, redact, UserError } from "./errors.ts";
import { listIdentities } from "./identities.ts";
import { markdownToHtml } from "./markdown.ts";
import { encodeId } from "./ids.ts";
import { withMailbox, type Session } from "./imap.ts";
import { readMessage, searchUids } from "./messages.ts";

export interface SendInput {
  from: string;
  /** Display name for this mail; defaults to the identity's name, then config.fromName. */
  fromName?: string;
  to: string[];
  cc: string[];
  subject?: string;
  body: string;
  /** Body is Markdown: send it as text plus a rendered HTML alternative. */
  markdown?: boolean;
  /** Id of the message this mail answers; sets threading headers. */
  inReplyTo?: string;
  /** Addresses for the Reply-To header; only set when given explicitly. */
  replyTo?: string[];
  attachments: string[];
}

export interface SendResult {
  messageId: string;
  sentId: string | null;
  accepted: string[];
  rejected: string[];
}

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

export function replySubject(subject: string): string {
  const s = subject.trim();
  if (/^(re|aw|antw|sv|r)\s*:/i.test(s)) return s;
  return s ? `Re: ${s}` : "Re:";
}

export function createSmtpTransport(config: Config): Transporter {
  return nodemailer.createTransport({
    host: config.smtp.host,
    port: config.smtp.port,
    secure: config.smtp.secure,
    auth: { user: config.account.user, pass: config.account.password },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
  });
}

export async function countSentSince(s: Session, from: string | null, since: Date): Promise<number> {
  return withMailbox(s, s.folders.sent, async () => {
    const uids = await searchUids(s, { since: new Date(since.getTime() - DAY_MS), ...(from ? { from } : {}) });
    if (!uids.length) return 0;
    const msgs = await s.client.fetchAll(uids.join(","), { uid: true, internalDate: true }, { uid: true });
    return msgs.filter((m) => m.internalDate && new Date(m.internalDate).getTime() >= since.getTime()).length;
  });
}

async function checkLimits(s: Session, from: string): Promise<void> {
  const since = new Date(Date.now() - HOUR_MS);
  const per = s.config.limits.perIdentityPerHour;
  const own = await countSentSince(s, from, since);
  if (own >= per) {
    throw new UserError(
      `rate limit reached: ${from} sent ${own} mails in the last hour (limit ${per} per hour); do not work around it`,
      ExitCode.rateLimited,
    );
  }
  const global = s.config.limits.globalPerHour;
  if (global !== undefined) {
    const all = await countSentSince(s, null, since);
    if (all >= global) {
      throw new UserError(
        `rate limit reached: ${all} mails sent in the last hour from all identities (limit ${global} per hour)`,
        ExitCode.rateLimited,
      );
    }
  }
}

function cleanList(list: string[]): string[] {
  return list.flatMap((x) => x.split(",")).map((x) => x.trim()).filter(Boolean);
}

export async function sendMail(s: Session, input: SendInput, transport: Transporter): Promise<SendResult> {
  const from = input.from.trim().toLowerCase();
  const identity = (await listIdentities(s, { includeRetired: false })).find((i) => i.address === from);
  if (!identity) {
    throw new UserError(`${from} is not an active identity; create one with 'agentmail identity new'`);
  }
  const fromName = input.fromName?.trim() || identity.name || s.config.fromName;

  let to = cleanList(input.to);
  const cc = cleanList(input.cc);
  let subject = input.subject;
  const replyTo = cleanList(input.replyTo ?? []);
  for (const address of replyTo) {
    if (!address.includes("@")) {
      throw new UserError(`--reply-to expects an email address, got '${address}'; to answer a message use --in-reply-to <id>`, ExitCode.usage);
    }
  }
  let inReplyTo: string | undefined;
  let references: string[] | undefined;
  if (input.inReplyTo) {
    const orig = await readMessage(s, input.inReplyTo, { markRead: true, full: false });
    if (!to.length) {
      const target = orig.replyTo?.address ?? orig.from?.address;
      if (target) to = [target];
    }
    subject ??= replySubject(orig.subject);
    if (orig.messageId) {
      inReplyTo = orig.messageId;
      references = [...orig.references.filter((r) => r !== orig.messageId), orig.messageId];
    }
  }
  if (!to.length) throw new UserError("no recipient: use --to", ExitCode.usage);
  if (subject === undefined) throw new UserError("no subject: use --subject (or --in-reply-to)", ExitCode.usage);
  for (const path of input.attachments) {
    try {
      await access(path);
    } catch {
      throw new UserError(`attachment not found: ${path}`);
    }
  }

  await checkLimits(s, from);

  const domain = from.split("@")[1] ?? "localhost";
  const messageId = `<${randomUUID()}@${domain}>`;
  const raw = await new MailComposer({
    from: fromName ? { name: fromName, address: from } : from,
    to,
    cc,
    ...(replyTo.length ? { replyTo } : {}),
    subject,
    text: input.body,
    ...(input.markdown ? { html: markdownToHtml(input.body) } : {}),
    messageId,
    date: new Date(),
    inReplyTo,
    references,
    attachments: input.attachments.map((path) => ({ path, filename: basename(path) })),
  })
    .compile()
    .build();

  let accepted: string[] = [];
  let rejected: string[] = [];
  try {
    const info = await transport.sendMail({ envelope: { from, to: [...to, ...cc] }, raw });
    accepted = info.accepted ?? [...to, ...cc];
    rejected = info.rejected ?? [];
  } catch (e) {
    throw new UserError(redact(`sending failed: ${errorText(e)}`, [s.config.account.password]));
  }

  let sentId: string | null = null;
  if (s.config.appendSent) {
    const res = await s.client.append(s.folders.sent, raw, ["\\Seen"], new Date());
    if (res && res.uid !== undefined && res.uidValidity !== undefined) {
      sentId = encodeId({ role: "sent", uid: res.uid, uidValidity: res.uidValidity });
    }
  }
  return { messageId, sentId, accepted, rejected };
}
