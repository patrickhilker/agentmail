import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { parse as parseToml } from "smol-toml";
import { z } from "zod";

export type Env = Record<string, string | undefined>;

export interface Config {
  imap: { host: string; port: number; secure: boolean };
  smtp: { host: string; port: number; secure: boolean };
  account: { user: string; password: string };
  domains: string[];
  /** Default display name in the From header for identities without their own name. */
  fromName?: string;
  folders: { inbox?: string; junk?: string; sent?: string; identities?: string };
  limits: { perIdentityPerHour: number; globalPerHour?: number };
  reservedLocalparts: string[];
  waitLookbackSeconds: number;
  appendSent: boolean;
  autoUpdate: "install" | "notify" | "off";
}

export class ConfigError extends Error {
  override name = "ConfigError";
}

export const DEFAULT_RESERVED_LOCALPARTS = [
  "postmaster", "abuse", "admin", "root", "hostmaster", "webmaster", "noreply", "no-reply", "mailer-daemon",
];

const schema = z.object({
  imap: z.object({
    host: z.string().min(1),
    port: z.number().int().positive().default(993),
    secure: z.boolean().default(true),
  }),
  smtp: z
    .object({
      host: z.string().min(1).optional(),
      port: z.number().int().positive().default(465),
      secure: z.boolean().default(true),
    })
    .default({ port: 465, secure: true }),
  account: z.object({
    user: z.string().min(1),
    password: z.string().optional(),
  }),
  domains: z.array(z.string().min(1)).min(1),
  fromName: z.string().trim().min(1).optional(),
  folders: z
    .object({
      inbox: z.string().optional(),
      junk: z.string().optional(),
      sent: z.string().optional(),
      identities: z.string().optional(),
    })
    .default({}),
  limits: z
    .object({
      perIdentityPerHour: z.number().int().positive().default(20),
      globalPerHour: z.number().int().positive().optional(),
    })
    .default({ perIdentityPerHour: 20 }),
  reservedLocalparts: z.array(z.string()).default(DEFAULT_RESERVED_LOCALPARTS),
  waitLookbackSeconds: z.number().int().nonnegative().default(300),
  appendSent: z.boolean().default(true),
  autoUpdate: z.enum(["install", "notify", "off"]).default("install"),
});

export function parseConfig(toml: string, env: Env): Config {
  let raw: unknown;
  try {
    raw = parseToml(toml);
  } catch (e) {
    throw new ConfigError(`config is not valid TOML: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`);
  }
  const result = schema.safeParse(raw);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new ConfigError(`invalid config: ${issues}`);
  }
  const c = result.data;
  const password = env.AGENTMAIL_PASSWORD ?? c.account.password;
  if (!password) {
    throw new ConfigError("no password configured: set account.password in the config or AGENTMAIL_PASSWORD");
  }
  const folders: Config["folders"] = {};
  if (c.folders.inbox) folders.inbox = c.folders.inbox;
  if (c.folders.junk) folders.junk = c.folders.junk;
  if (c.folders.sent) folders.sent = c.folders.sent;
  if (c.folders.identities) folders.identities = c.folders.identities;
  const limits: Config["limits"] = { perIdentityPerHour: c.limits.perIdentityPerHour };
  if (c.limits.globalPerHour !== undefined) limits.globalPerHour = c.limits.globalPerHour;
  const config: Config = {
    imap: c.imap,
    smtp: { host: c.smtp.host ?? c.imap.host, port: c.smtp.port, secure: c.smtp.secure },
    account: { user: c.account.user, password },
    domains: c.domains.map((d) => d.toLowerCase()),
    folders,
    limits,
    reservedLocalparts: c.reservedLocalparts,
    waitLookbackSeconds: c.waitLookbackSeconds,
    appendSent: c.appendSent,
    autoUpdate: c.autoUpdate,
  };
  if (c.fromName) config.fromName = c.fromName;
  return config;
}

/** The tool was called ki-mailer before 0.3.0: KI_MAILER_* variables still work. */
export function withLegacyEnv(env: Env): Env {
  const out: Env = { ...env };
  for (const [key, value] of Object.entries(env)) {
    if (!key.startsWith("KI_MAILER_")) continue;
    const name = `AGENTMAIL_${key.slice("KI_MAILER_".length)}`;
    if (out[name] === undefined) out[name] = value;
  }
  return out;
}

function legacyConfigPath(env: Env): string {
  const base = env.XDG_CONFIG_HOME ?? join(env.HOME ?? homedir(), ".config");
  return join(base, "ki-mailer", "config.toml");
}

export function configPath(env: Env): string {
  if (env.AGENTMAIL_CONFIG) return env.AGENTMAIL_CONFIG;
  const base = env.XDG_CONFIG_HOME ?? join(env.HOME ?? homedir(), ".config");
  return join(base, "agentmail", "config.toml");
}

export async function loadConfig(env: Env = process.env): Promise<Config> {
  let path = configPath(env);
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch {
    const legacy = env.AGENTMAIL_CONFIG ? undefined : legacyConfigPath(env);
    const legacyText = legacy ? await readFile(legacy, "utf8").catch(() => undefined) : undefined;
    if (!legacy || legacyText === undefined) {
      throw new ConfigError(`config file not found: ${path} (run 'agentmail config init')`);
    }
    path = legacy;
    text = legacyText;
  }
  const config = parseConfig(text, env);
  if (!env.AGENTMAIL_PASSWORD && /^\s*password\s*=/m.test(text)) {
    const mode = (await stat(path)).mode & 0o077;
    if (mode !== 0) process.stderr.write(`warning: ${path} is readable by others; run chmod 600 on it\n`);
  }
  return config;
}
