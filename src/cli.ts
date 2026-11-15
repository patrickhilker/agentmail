#!/usr/bin/env node
import { Command, CommanderError } from "commander";
import { loadConfig, type Config } from "./config.ts";
import { ConfigError } from "./config.ts";
import { errorText, ExitCode, redact, UserError } from "./errors.ts";
import { createIdentity, listIdentities, retireIdentity } from "./identities.ts";
import type { Identity } from "./identity-format.ts";
import { capabilities, closeSession, openSession, type Session } from "./imap.ts";
import { emit } from "./output.ts";
import { detailText, summaryLine } from "./format.ts";
import { getThread, listInbox, readMessage, saveAttachments } from "./messages.ts";
import { waitFor, watch } from "./wait.ts";
import { createSmtpTransport, sendMail } from "./send.ts";
import { readFile } from "node:fs/promises";
import { defaultSkillDir, installSkill } from "./skill.ts";
import { autoUpdate, defaultDeps, isSourceCheckout, performUpdate } from "./update.ts";
import { VERSION } from "./generated.ts";

let loadedConfig: Config | undefined;
let skipAutoUpdate = false;

async function withSession<T>(fn: (s: Session) => Promise<T>): Promise<T> {
  loadedConfig = await loadConfig();
  const s = await openSession(loadedConfig);
  try {
    return await fn(s);
  } finally {
    await closeSession(s);
  }
}

function jsonFlag(cmd: Command): boolean {
  return cmd.optsWithGlobals().json === true;
}

function identityLine(i: Identity): string {
  return `${i.address}${i.retired ? "  [retired]" : ""}  ${i.purpose}  (created ${i.created.toISOString().slice(0, 10)} on ${i.createdBy})`;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  return Buffer.concat(chunks).toString("utf8");
}

export function buildProgram(): Command {
  const program = new Command("ki-mailer")
    .description("Email for AI agents on a catch-all IMAP/SMTP mailbox")
    .version(VERSION)
    .option("--json", "machine-readable JSON output")
    .showHelpAfterError()
    .exitOverride();

  const identity = program.command("identity").description("manage identities (addresses on the catch-all domain)");

  identity
    .command("new")
    .description("create a new identity")
    .requiredOption("--purpose <text>", "what this address is used for")
    .option("--local <localpart>", "explicit local part (default: generated from purpose)")
    .option("--domain <domain>", "domain (default: first configured domain)")
    .action(async (opts: { purpose: string; local?: string; domain?: string }, cmd: Command) => {
      const created = await withSession((s) => createIdentity(s, opts));
      emit(created, () => created.address, jsonFlag(cmd));
    });

  identity
    .command("list")
    .description("list identities")
    .option("--all", "include retired identities")
    .action(async (opts: { all?: boolean }, cmd: Command) => {
      const list = await withSession((s) => listIdentities(s, { includeRetired: opts.all === true }));
      emit(list, () => (list.length ? list.map(identityLine).join("\n") : "no identities"), jsonFlag(cmd));
    });

  identity
    .command("retire")
    .description("retire an identity (it stays as history and is never reused)")
    .argument("<address>")
    .action(async (address: string, _opts: unknown, cmd: Command) => {
      await withSession((s) => retireIdentity(s, address));
      emit({ retired: address.toLowerCase() }, () => `retired ${address.toLowerCase()}`, jsonFlag(cmd));
    });

  program
    .command("inbox")
    .description("list received mail to your identities (inbox and spam folder)")
    .option("--identity <address>", "only mail to this identity")
    .option("--unread", "only unread mail")
    .option("--all", "include mail to addresses that are no identity")
    .option("--limit <n>", "maximum number of messages", "20")
    .action(async (opts: { identity?: string; unread?: boolean; all?: boolean; limit: string }, cmd: Command) => {
      const limit = Number.parseInt(opts.limit, 10);
      if (!Number.isInteger(limit) || limit < 1) throw new UserError("--limit must be a positive number", ExitCode.usage);
      const list = await withSession((s) =>
        listInbox(s, { identity: opts.identity, unread: opts.unread === true, all: opts.all === true, limit }),
      );
      emit(list, () => (list.length ? list.map(summaryLine).join("\n") : "no messages"), jsonFlag(cmd));
    });

  program
    .command("read")
    .description("show a message with detected codes and links (marks it as read)")
    .argument("<id>")
    .option("--mark-unread", "mark the message as unread instead")
    .option("--full", "do not trim quoted text")
    .action(async (id: string, opts: { markUnread?: boolean; full?: boolean }, cmd: Command) => {
      const m = await withSession((s) => readMessage(s, id, { markRead: opts.markUnread !== true, full: opts.full === true }));
      emit(m, () => detailText(m), jsonFlag(cmd));
    });

  program
    .command("send")
    .description("send a mail from one of your identities (body via --body, --body-file or stdin)")
    .requiredOption("--from <identity>", "sending identity")
    .option("--to <addresses...>", "recipients (comma-separated or repeated)")
    .option("--cc <addresses...>", "cc recipients")
    .option("--subject <text>", "subject (default for replies: Re: <original>)")
    .option("--body <text>", "message body")
    .option("--body-file <path>", "read the body from a file")
    .option("--reply-to <id>", "reply to this message (sets threading headers; default recipient: original sender)")
    .option("--attach <paths...>", "attach files")
    .action(
      async (
        opts: { from: string; to?: string[]; cc?: string[]; subject?: string; body?: string; bodyFile?: string; replyTo?: string; attach?: string[] },
        cmd: Command,
      ) => {
        let body = opts.body;
        if (body === undefined && opts.bodyFile) body = await readFile(opts.bodyFile, "utf8");
        if (body === undefined && !process.stdin.isTTY) body = await readStdin();
        if (body === undefined) throw new UserError("no body: use --body, --body-file or pipe it via stdin", ExitCode.usage);
        const result = await withSession((s) =>
          sendMail(
            s,
            { from: opts.from, to: opts.to ?? [], cc: opts.cc ?? [], subject: opts.subject, body, replyTo: opts.replyTo, attachments: opts.attach ?? [] },
            createSmtpTransport(s.config),
          ),
        );
        if (result.rejected.length) process.stderr.write(`warning: rejected recipients: ${result.rejected.join(", ")}\n`);
        emit(result, () => `sent ${result.messageId} to ${result.accepted.join(", ")}`, jsonFlag(cmd));
      },
    );

  program
    .command("wait")
    .description("block until an unread mail to an address arrives (inbox or spam), then show it")
    .requiredOption("--to <address>", "recipient address (usually an identity)")
    .option("--from <text>", "sender contains this text (case-insensitive)")
    .option("--subject <text>", "subject contains this text (case-insensitive)")
    .option("--timeout <seconds>", "give up after this many seconds", "120")
    .option("--full", "do not trim quoted text")
    .action(async (opts: { to: string; from?: string; subject?: string; timeout: string }, cmd: Command) => {
      const timeoutSeconds = Number.parseInt(opts.timeout, 10);
      if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 1) {
        throw new UserError("--timeout must be a positive number of seconds", ExitCode.usage);
      }
      loadedConfig = await loadConfig();
      const m = await waitFor(loadedConfig, {
        to: opts.to,
        from: opts.from,
        subject: opts.subject,
        timeoutSeconds,
        lookbackSeconds: loadedConfig.waitLookbackSeconds,
      });
      if (!m) throw new UserError(`no matching mail within ${timeoutSeconds}s`, ExitCode.timeout);
      emit(m, () => detailText(m), jsonFlag(cmd));
    });

  program
    .command("watch")
    .description("stream new mail to your identities until interrupted (JSON Lines with --json)")
    .option("--identity <address>", "only mail to this identity")
    .option("--all", "include mail to addresses that are no identity")
    .action(async (opts: { identity?: string; all?: boolean }, cmd: Command) => {
      // Long-running; don't delay the exit after Ctrl-C with an update check.
      skipAutoUpdate = true;
      loadedConfig = await loadConfig();
      const json = jsonFlag(cmd);
      const ctrl = new AbortController();
      const stop = () => ctrl.abort();
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
      await watch(
        loadedConfig,
        { identity: opts.identity, all: opts.all === true },
        (m) => process.stdout.write(`${json ? JSON.stringify(m) : summaryLine(m)}\n`),
        ctrl.signal,
      );
    });

  program
    .command("thread")
    .description("show the conversation a message belongs to (oldest first)")
    .argument("<id>")
    .action(async (id: string, _opts: unknown, cmd: Command) => {
      const list = await withSession((s) => getThread(s, id));
      emit(list, () => list.map(summaryLine).join("\n"), jsonFlag(cmd));
    });

  program
    .command("attachment")
    .description("attachments")
    .command("save")
    .description("save all attachments of a message")
    .argument("<id>")
    .option("--out <dir>", "target directory", ".")
    .action(async (id: string, opts: { out: string }, cmd: Command) => {
      const files = await withSession((s) => saveAttachments(s, id, opts.out));
      emit(files, () => (files.length ? files.join("\n") : "no attachments"), jsonFlag(cmd));
    });

  program
    .command("skill")
    .description("Claude Code skill")
    .command("install")
    .description("install the ki-mailer skill for Claude Code")
    .option("--dir <dir>", "skills directory", defaultSkillDir())
    .action(async (opts: { dir: string }, cmd: Command) => {
      const path = await installSkill(opts.dir);
      emit({ installed: path }, () => `installed ${path}`, jsonFlag(cmd));
    });

  program
    .command("update")
    .description("update ki-mailer to the latest GitHub release")
    .action(async (_opts: unknown, cmd: Command) => {
      skipAutoUpdate = true;
      const deps = await defaultDeps(VERSION);
      if (await isSourceCheckout(deps.installPath)) {
        throw new UserError("running from a source checkout; update with 'git pull && pnpm install && pnpm build'");
      }
      const result = await performUpdate(deps);
      emit(
        result,
        () => (result.updated ? `updated from ${result.from} to ${result.to}` : `already up to date (${result.from})`),
        jsonFlag(cmd),
      );
    });

  const config = program.command("config").description("configuration");
  config
    .command("check")
    .description("check IMAP connection, folders and server capabilities")
    .action(async (_opts: unknown, cmd: Command) => {
      const info = await withSession(async (s) => ({
        imap: `${s.config.imap.host}:${s.config.imap.port}`,
        smtp: `${s.config.smtp.host}:${s.config.smtp.port}`,
        user: s.config.account.user,
        domains: s.config.domains,
        folders: s.folders,
        readKeyword: s.readKeyword,
        capabilities: capabilities(s),
      }));
      emit(
        info,
        () =>
          [
            `IMAP:         ${info.imap} (ok)`,
            `SMTP:         ${info.smtp} (not tested)`,
            `user:         ${info.user}`,
            `domains:      ${info.domains.join(", ")}`,
            `inbox:        ${info.folders.inbox}`,
            `spam:         ${info.folders.junk ?? "(none)"}`,
            `sent:         ${info.folders.sent}`,
            `identities:   ${info.folders.identities}`,
            `read keyword: ${info.readKeyword}`,
            `capabilities: ${Object.entries(info.capabilities)
              .map(([k, v]) => `${k}=${v ? "yes" : "no"}`)
              .join(" ")}`,
          ].join("\n"),
        jsonFlag(cmd),
      );
    });

  return program;
}

export async function main(argv: string[]): Promise<number> {
  const program = buildProgram();
  try {
    await program.parseAsync(argv);
    if (!skipAutoUpdate) await autoUpdate(loadedConfig?.autoUpdate ?? "install", VERSION);
    return ExitCode.ok;
  } catch (e) {
    if (e instanceof CommanderError) {
      return e.exitCode === 0 ? ExitCode.ok : ExitCode.usage;
    }
    const secrets = loadedConfig ? [loadedConfig.account.password] : [];
    if (e instanceof UserError || e instanceof ConfigError) {
      process.stderr.write(`error: ${redact(e.message, secrets)}\n`);
      return e instanceof UserError ? e.exitCode : ExitCode.error;
    }
    process.stderr.write(`error: ${redact(errorText(e), secrets)}\n`);
    return ExitCode.error;
  }
}

process.exitCode = await main(process.argv);
