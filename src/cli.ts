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
import { VERSION } from "./version.ts";

let loadedConfig: Config | undefined;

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
