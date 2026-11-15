import { execFile } from "node:child_process";
import { access, chmod, mkdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { UserError } from "./errors.ts";

const run = promisify(execFile);

export const DEFAULT_REPO = "patrickhilker/ki-mailer";
export const ASSET_NAME = "ki-mailer.mjs";
const DAY_MS = 86_400_000;
const CHECK_TIMEOUT_MS = 5_000;

export type AutoUpdateMode = "install" | "notify" | "off";

export interface UpdateDeps {
  fetch: typeof fetch;
  token: () => Promise<string | null>;
  repo: string;
  currentVersion: string;
  installPath: string;
  nodePath: string;
  /** Timeout for the release lookup (default 60 s). */
  checkTimeoutMs?: number;
  /** Timeout for downloading the release asset (default 120 s). */
  downloadTimeoutMs?: number;
}

export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => v.replace(/^v/, "").split(/[.-]/).map((p) => Number.parseInt(p, 10) || 0);
  const pa = parts(a);
  const pb = parts(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

export function shouldCheck(state: { checkedAt: number } | null, now: number): boolean {
  return !state || now - state.checkedAt >= DAY_MS;
}

export async function isSourceCheckout(path: string): Promise<boolean> {
  try {
    const pkg: unknown = JSON.parse(await readFile(join(dirname(path), "..", "package.json"), "utf8"));
    return typeof pkg === "object" && pkg !== null && "name" in pkg && pkg.name === "ki-mailer";
  } catch {
    return false;
  }
}

export async function githubToken(env: Record<string, string | undefined> = process.env): Promise<string | null> {
  const fromEnv = env.KI_MAILER_GITHUB_TOKEN ?? env.GH_TOKEN ?? env.GITHUB_TOKEN;
  if (fromEnv) return fromEnv;
  try {
    const { stdout } = await run("gh", ["auth", "token"], { timeout: CHECK_TIMEOUT_MS });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

const releaseSchema = z.object({
  tag_name: z.string(),
  assets: z.array(z.object({ name: z.string(), url: z.string() })),
});

async function api(deps: UpdateDeps, url: string, accept: string, timeoutMs: number): Promise<Response> {
  const token = await deps.token();
  if (!token) {
    throw new UserError(
      `no GitHub access for ${deps.repo}: run 'gh auth login' or set KI_MAILER_GITHUB_TOKEN / GITHUB_TOKEN`,
    );
  }
  const res = await deps.fetch(url, {
    headers: { authorization: `Bearer ${token}`, accept, "user-agent": "ki-mailer", "x-github-api-version": "2022-11-28" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new UserError(`GitHub request failed (${res.status}) for ${url}`);
  return res;
}

export async function latestRelease(deps: UpdateDeps): Promise<{ version: string; assetUrl: string }> {
  const res = await api(
    deps,
    `https://api.github.com/repos/${deps.repo}/releases/latest`,
    "application/vnd.github+json",
    deps.checkTimeoutMs ?? 60_000,
  );
  const release = releaseSchema.parse(await res.json());
  const asset = release.assets.find((a) => a.name === ASSET_NAME);
  if (!asset) throw new UserError(`latest release ${release.tag_name} has no ${ASSET_NAME}`);
  return { version: release.tag_name.replace(/^v/, ""), assetUrl: asset.url };
}

export async function performUpdate(deps: UpdateDeps): Promise<{ updated: boolean; from: string; to: string }> {
  const latest = await latestRelease(deps);
  if (compareVersions(latest.version, deps.currentVersion) <= 0) {
    return { updated: false, from: deps.currentVersion, to: deps.currentVersion };
  }
  if (!latest.assetUrl.startsWith("https://api.github.com/")) {
    throw new UserError(`unexpected asset URL ${latest.assetUrl}`);
  }
  const res = await api(deps, latest.assetUrl, "application/octet-stream", deps.downloadTimeoutMs ?? 120_000);
  // ".mjs" so Node loads the bundle as ESM for the --version check (unknown extensions are rejected).
  const tmp = `${deps.installPath}.new-${process.pid}.mjs`;
  await writeFile(tmp, Buffer.from(await res.arrayBuffer()));
  try {
    await chmod(tmp, 0o755);
    const { stdout } = await run(deps.nodePath, [tmp, "--version"], { timeout: 30_000 });
    if (stdout.trim() !== latest.version) {
      throw new UserError(`could not verify the downloaded release (expected ${latest.version}, got '${stdout.trim()}')`);
    }
    await rename(tmp, deps.installPath);
  } finally {
    await rm(tmp, { force: true });
  }
  return { updated: true, from: deps.currentVersion, to: latest.version };
}

export async function defaultDeps(currentVersion: string): Promise<UpdateDeps> {
  const script = process.argv[1];
  if (!script) throw new UserError("cannot determine the installed ki-mailer file");
  return {
    fetch,
    token: () => githubToken(),
    repo: process.env.KI_MAILER_REPO ?? DEFAULT_REPO,
    currentVersion,
    installPath: await realpath(script),
    nodePath: process.execPath,
  };
}

function statePath(): string {
  const base = process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache");
  return join(base, "ki-mailer", "update-check.json");
}

async function readState(): Promise<{ checkedAt: number } | null> {
  try {
    const parsed = z.object({ checkedAt: z.number() }).safeParse(JSON.parse(await readFile(statePath(), "utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function writeState(now: number): Promise<void> {
  await mkdir(dirname(statePath()), { recursive: true });
  await writeFile(statePath(), JSON.stringify({ checkedAt: now }));
}

/** Daily background check after a command; never throws. */
export async function autoUpdate(mode: AutoUpdateMode, currentVersion: string): Promise<void> {
  if (mode === "off" || process.env.KI_MAILER_NO_UPDATE_CHECK) return;
  try {
    const deps = await defaultDeps(currentVersion);
    if (await isSourceCheckout(deps.installPath)) return;
    await access(dirname(deps.installPath));
    const now = Date.now();
    if (!shouldCheck(await readState(), now)) return;
    await writeState(now);
    // Keep the delay after a command short: quick lookup, bounded download.
    const limited: UpdateDeps = { ...deps, checkTimeoutMs: CHECK_TIMEOUT_MS, downloadTimeoutMs: 30_000 };
    if (mode === "notify") {
      const latest = await latestRelease(limited);
      if (compareVersions(latest.version, currentVersion) > 0) {
        process.stderr.write(`ki-mailer ${latest.version} is available (installed: ${currentVersion}); run 'ki-mailer update'\n`);
      }
      return;
    }
    const result = await performUpdate(limited);
    if (result.updated) process.stderr.write(`ki-mailer updated from ${result.from} to ${result.to}\n`);
  } catch {
    // update checks must never break the actual command
  }
}
