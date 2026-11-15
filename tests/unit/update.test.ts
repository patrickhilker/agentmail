import { chmod, mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  compareVersions,
  isSourceCheckout,
  latestRelease,
  performUpdate,
  shouldCheck,
  type UpdateDeps,
} from "../../src/update.ts";

const ASSET_API = "https://api.github.com/repos/o/r/releases/assets/7";

function fakeFetch(version: string, script: string, calls: string[] = []): typeof fetch {
  return async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push(`${url} ${new Headers(init?.headers).get("authorization") ?? ""}`);
    if (url.endsWith("/releases/latest")) {
      return Response.json({
        tag_name: `v${version}`,
        assets: [
          { name: "SKILL.md", url: "https://api.github.com/x" },
          { name: "agentmail.mjs", url: ASSET_API },
        ],
      });
    }
    if (url === ASSET_API) return new Response(script);
    return new Response("not found", { status: 404 });
  };
}

async function deps(overrides: Partial<UpdateDeps>): Promise<UpdateDeps> {
  const dir = await mkdtemp(join(tmpdir(), "kim-up-"));
  const installPath = join(dir, "agentmail");
  await writeFile(installPath, "#!/usr/bin/env node\nconsole.log('0.1.0')\n");
  await chmod(installPath, 0o755);
  return {
    // ESM syntax like the real bundle: Node refuses ESM from files with unknown extensions.
    fetch: fakeFetch("0.2.0", "#!/usr/bin/env node\nimport process from 'node:process';\nprocess.stdout.write('0.2.0\\n');\n"),
    token: async () => "tok",
    repo: "o/r",
    currentVersion: "0.1.0",
    installPath,
    nodePath: process.execPath,
    ...overrides,
  };
}

describe("compareVersions", () => {
  it("compares numerically and ignores a leading v", () => {
    expect(compareVersions("0.10.0", "0.9.9")).toBeGreaterThan(0);
    expect(compareVersions("v1.2.3", "1.2.3")).toBe(0);
    expect(compareVersions("1.2.3", "1.3.0")).toBeLessThan(0);
  });
});

describe("shouldCheck", () => {
  it("checks at most once a day", () => {
    const now = Date.parse("2026-11-15T12:00:00Z");
    expect(shouldCheck(null, now)).toBe(true);
    expect(shouldCheck({ checkedAt: now - 3_600_000 }, now)).toBe(false);
    expect(shouldCheck({ checkedAt: now - 25 * 3_600_000 }, now)).toBe(true);
  });
});

describe("isSourceCheckout", () => {
  it("detects a dist file inside the agentmail repo", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kim-src-"));
    await mkdir(join(dir, "dist"));
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "agentmail" }));
    expect(await isSourceCheckout(join(dir, "dist", "cli.mjs"))).toBe(true);
    expect(await isSourceCheckout(join(tmpdir(), "bin", "agentmail"))).toBe(false);
  });
});

describe("latestRelease", () => {
  it("returns version and asset url, sending the token", async () => {
    const calls: string[] = [];
    const d = await deps({ fetch: fakeFetch("0.2.0", "x", calls) });
    expect(await latestRelease(d)).toEqual({ version: "0.2.0", assetUrl: ASSET_API });
    expect(calls[0]).toBe("https://api.github.com/repos/o/r/releases/latest Bearer tok");
  });
  it("fails clearly without a token", async () => {
    const d = await deps({ token: async () => null });
    await expect(latestRelease(d)).rejects.toThrow(/gh auth login|GITHUB_TOKEN/);
  });
});

describe("performUpdate", () => {
  it("replaces the installed file with the new release", async () => {
    const d = await deps({});
    expect(await performUpdate(d)).toEqual({ updated: true, from: "0.1.0", to: "0.2.0" });
    expect(await readFile(d.installPath, "utf8")).toContain("0.2.0");
  });
  it("does nothing when up to date", async () => {
    const d = await deps({ currentVersion: "0.2.0" });
    expect(await performUpdate(d)).toEqual({ updated: false, from: "0.2.0", to: "0.2.0" });
    expect(await readFile(d.installPath, "utf8")).toContain("0.1.0");
  });
  it("keeps the old file when the download does not report the expected version", async () => {
    const d = await deps({ fetch: fakeFetch("0.2.0", "#!/usr/bin/env node\nconsole.log('broken')\n") });
    await expect(performUpdate(d)).rejects.toThrow(/verify/);
    expect(await readFile(d.installPath, "utf8")).toContain("0.1.0");
  });
});

describe("timeouts", () => {
  const hanging: typeof fetch = (_input, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
    });

  it("gives up on a hanging release check after checkTimeoutMs", async () => {
    const d = await deps({ fetch: hanging, checkTimeoutMs: 200 });
    const started = Date.now();
    await expect(performUpdate(d)).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
