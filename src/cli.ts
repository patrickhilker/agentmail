#!/usr/bin/env node
import { Command, CommanderError } from "commander";
import { loadConfig, type Config } from "./config.ts";
import { ConfigError } from "./config.ts";
import { errorText, ExitCode, redact, UserError } from "./errors.ts";
import { createIdentity, listIdentities, retireIdentity } from "./identities.ts";
import type { Identity } from "./identity-format.ts";
import { capabilities, closeSession, openSession, type Session } from "./imap.ts";
import { emit } from "./output.ts";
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
