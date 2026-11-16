import { chmod, mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { stringify } from "smol-toml";
import { DEFAULT_RESERVED_LOCALPARTS, type Config, type Env } from "./config.ts";
import { errorText, ExitCode, UserError } from "./errors.ts";

export interface InitOptions {
  domain?: string[];
  user?: string;
  fromName?: string;
  imapHost?: string;
  imapPort?: number;
  smtpHost?: string;
  smtpPort?: number;
  passwordStdin?: boolean;
  storePassword: boolean;
  force: boolean;
  check: boolean;
  /** Also install the Claude Code skill after writing the config. */
  skill: boolean;
}

export interface Prompter {
  input(message: string, defaultValue?: string): Promise<string>;
  password(message: string): Promise<string>;
  confirm(message: string, defaultValue: boolean): Promise<boolean>;
}

export interface InitDeps {
  path: string;
  env: Env;
  interactive: boolean;
  prompter: Prompter;
  readStdin(): Promise<string>;
  resolveMx(domain: string): Promise<string | undefined>;
  exists(path: string): Promise<boolean>;
  writeConfig(path: string, text: string): Promise<void>;
  check(config: Config): Promise<void>;
  log(message: string): void;
  installSkill(): Promise<string>;
}

export interface InitAnswers {
  domains: string[];
  user: string;
  fromName?: string;
  password?: string;
  imap: { host: string; port: number; secure: boolean };
  smtp: { host: string; port: number; secure: boolean };
}

export interface InitResult {
  path: string;
  checked: boolean;
  skill?: string;
}

const HEADER = `# agentmail configuration, created by 'agentmail config init'.
# All options: https://github.com/patrickhilker/agentmail#2-create-the-config-and-install-the-claude-code-skill
`;

export function renderConfig(a: InitAnswers): string {
  const account: Record<string, string> = { user: a.user };
  if (a.password !== undefined) account.password = a.password;
  const smtp: Record<string, string | number | boolean> = { port: a.smtp.port, secure: a.smtp.secure };
  if (a.smtp.host !== a.imap.host) smtp.host = a.smtp.host;
  const top: Record<string, string | string[]> = { domains: a.domains };
  if (a.fromName) top.fromName = a.fromName;
  return `${HEADER}\n${stringify({ ...top, imap: a.imap, smtp, account })}\n`;
}

/** Writes the config with mode 600, creating parent directories. */
export async function writeConfigFile(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text, { mode: 0o600 });
  await chmod(path, 0o600);
}

function secureFor(port: number, tlsPort: number): boolean {
  return port === tlsPort || ![143, 587, 25].includes(port);
}

async function ask(
  deps: InitDeps,
  given: string | undefined,
  message: string,
  defaultValue: string | undefined,
  missing: string[],
  flag: string,
): Promise<string> {
  if (given) return given;
  const answer = deps.interactive ? (await deps.prompter.input(message, defaultValue)).trim() : (defaultValue ?? "");
  if (!answer) missing.push(flag);
  return answer;
}

export async function initConfig(opts: InitOptions, deps: InitDeps): Promise<InitResult> {
  if ((await deps.exists(deps.path)) && !opts.force) {
    const overwrite = deps.interactive && (await deps.prompter.confirm(`${deps.path} already exists. Overwrite?`, false));
    if (!overwrite) throw new UserError(`${deps.path} already exists; use --force to overwrite it`);
  }

  const missing: string[] = [];
  const domainText = await ask(
    deps,
    opts.domain?.join(","),
    "Catch-all domain (comma-separated for several)",
    undefined,
    missing,
    "--domain",
  );
  const domains = domainText
    .split(",")
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean);
  const first = domains[0];
  const user = await ask(deps, opts.user, "Mailbox login (IMAP/SMTP user)", first ? `inbox@${first}` : undefined, missing, "--user");

  const fromName =
    opts.fromName?.trim() ||
    (deps.interactive ? (await deps.prompter.input("Sender name shown in the From header (empty: address only)")).trim() : "");

  let password: string | undefined;
  if (opts.passwordStdin) {
    password = (await deps.readStdin()).replace(/\r?\n$/, "");
    if (!password) throw new UserError("empty password on stdin", ExitCode.usage);
  } else if (deps.env.AGENTMAIL_PASSWORD) {
    password = deps.env.AGENTMAIL_PASSWORD;
  } else if (deps.interactive) {
    password = await deps.prompter.password("Mailbox password");
    if (!password) throw new UserError("empty password", ExitCode.usage);
  } else {
    missing.push("--password-stdin (or AGENTMAIL_PASSWORD)");
  }

  const mx = opts.imapHost || !first || !deps.interactive ? undefined : await deps.resolveMx(first).catch(() => undefined);
  const imapHost = await ask(
    deps,
    opts.imapHost,
    mx ? `IMAP server (MX is ${mx}, IMAP often differs)` : "IMAP server",
    undefined,
    missing,
    "--imap-host",
  );
  if (missing.length) {
    throw new UserError(`missing ${missing.join(", ")} (or run 'agentmail config init' in a terminal)`, ExitCode.usage);
  }
  const smtpHost =
    opts.smtpHost ?? (deps.interactive ? (await deps.prompter.input("SMTP server", imapHost)).trim() || imapHost : imapHost);
  const imapPort = opts.imapPort ?? 993;
  const smtpPort = opts.smtpPort ?? 465;
  const answers: InitAnswers = {
    domains,
    user,
    imap: { host: imapHost, port: imapPort, secure: secureFor(imapPort, 993) },
    smtp: { host: smtpHost, port: smtpPort, secure: secureFor(smtpPort, 465) },
  };
  if (fromName) answers.fromName = fromName;
  if (opts.storePassword && password !== undefined) answers.password = password;

  let checked = false;
  if (opts.check && password !== undefined) {
    deps.log(`checking IMAP ${imapHost}:${imapPort} and SMTP ${smtpHost}:${smtpPort} …`);
    try {
      await deps.check({
        imap: answers.imap,
        smtp: answers.smtp,
        account: { user, password },
        domains,
        folders: {},
        limits: { perIdentityPerHour: 20 },
        reservedLocalparts: DEFAULT_RESERVED_LOCALPARTS,
        waitLookbackSeconds: 300,
        appendSent: true,
      });
      checked = true;
    } catch (e) {
      const reason = e instanceof Error ? e.message : errorText(e);
      const save = deps.interactive && (await deps.prompter.confirm(`Check failed: ${reason}\nSave the config anyway?`, false));
      if (!save) throw new UserError(`connection check failed, config not written: ${reason} (use --no-check to write it anyway)`);
    }
  }
  await deps.writeConfig(deps.path, renderConfig(answers));
  const result: InitResult = { path: deps.path, checked };
  if (opts.skill) result.skill = await deps.installSkill();
  return result;
}
