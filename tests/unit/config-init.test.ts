import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseConfig, type Config } from "../../src/config.ts";
import { initConfig, renderConfig, writeConfigFile, type InitDeps, type InitOptions } from "../../src/config-init.ts";
import { ExitCode, UserError } from "../../src/errors.ts";

const baseOpts: InitOptions = { storePassword: true, force: false, check: true, skill: true };

function fakeDeps(
  over: Partial<InitDeps> = {},
): InitDeps & { written: Map<string, string>; checked: Config[]; prompts: string[]; skills: string[] } {
  const skills: string[] = [];
  const written = new Map<string, string>();
  const checked: Config[] = [];
  const prompts: string[] = [];
  return {
    path: "/cfg/agentmail/config.toml",
    env: {},
    interactive: false,
    prompter: {
      input: async (message, def) => {
        prompts.push(message);
        if (message.startsWith("IMAP server")) return "imap.provider.test";
        if (message.startsWith("Sender name")) return "Prompted Name";
        return def ?? "";
      },
      password: async (message) => {
        prompts.push(message);
        return "prompted-pass";
      },
      confirm: async (message, def) => {
        prompts.push(message);
        return def;
      },
    },
    readStdin: async () => "stdin-pass\n",
    resolveMx: async () => "mx.provider.test",
    exists: async (p) => written.has(p),
    writeConfig: async (p, text) => {
      written.set(p, text);
    },
    check: async (c) => {
      checked.push(c);
    },
    log: () => undefined,
    installSkill: async () => {
      skills.push("installed");
      return "/home/.claude/skills/agentmail/SKILL.md";
    },
    written,
    skills,
    checked,
    prompts,
    ...over,
  };
}

const fullFlags: InitOptions = {
  ...baseOpts,
  domain: ["Agents.Example.test"],
  user: "inbox@agents.example.test",
  imapHost: "mail.example.test",
  passwordStdin: true,
};

describe("renderConfig", () => {
  it("produces a config that parseConfig accepts with the given values", () => {
    const text = renderConfig({
      domains: ["a.test", "b.test"],
      user: "inbox@a.test",
      password: 'pa"ss\\word',
      imap: { host: "imap.test", port: 993, secure: true },
      smtp: { host: "smtp.test", port: 587, secure: false },
    });
    const c = parseConfig(text, {});
    expect(c.domains).toEqual(["a.test", "b.test"]);
    expect(c.account).toEqual({ user: "inbox@a.test", password: 'pa"ss\\word' });
    expect(c.imap).toEqual({ host: "imap.test", port: 993, secure: true });
    expect(c.smtp).toEqual({ host: "smtp.test", port: 587, secure: false });
  });

  it("omits the password when none is given", () => {
    const text = renderConfig({
      domains: ["a.test"],
      user: "inbox@a.test",
      imap: { host: "imap.test", port: 993, secure: true },
      smtp: { host: "imap.test", port: 465, secure: true },
    });
    expect(text).not.toMatch(/password\s*=/);
    expect(parseConfig(text, { AGENTMAIL_PASSWORD: "x" }).account.password).toBe("x");
  });
});

describe("initConfig", () => {
  it("writes a checked config from flags without prompting", async () => {
    const deps = fakeDeps();
    const result = await initConfig(fullFlags, deps);
    expect(result).toEqual({ path: deps.path, checked: true, skill: "/home/.claude/skills/agentmail/SKILL.md" });
    expect(deps.skills).toEqual(["installed"]);
    expect(deps.prompts).toEqual([]);
    const c = parseConfig(deps.written.get(deps.path) ?? "", {});
    expect(c.domains).toEqual(["agents.example.test"]);
    expect(c.account.password).toBe("stdin-pass");
    expect(c.smtp.host).toBe("mail.example.test");
    expect(deps.checked).toHaveLength(1);
    expect(deps.checked[0]?.account.password).toBe("stdin-pass");
  });

  it("stores the sender name from --from-name", async () => {
    const deps = fakeDeps();
    await initConfig({ ...fullFlags, fromName: "Assistenz Müller" }, deps);
    expect(parseConfig(deps.written.get(deps.path) ?? "", {}).fromName).toBe("Assistenz Müller");
  });

  it("does not install the skill with --no-skill or when nothing was written", async () => {
    const deps = fakeDeps();
    const result = await initConfig({ ...fullFlags, skill: false }, deps);
    expect(result.skill).toBeUndefined();
    expect(deps.skills).toEqual([]);
    const failing = fakeDeps({
      check: async () => {
        throw new UserError("cannot log in");
      },
    });
    await expect(initConfig(fullFlags, failing)).rejects.toThrow();
    expect(failing.skills).toEqual([]);
  });

  it("derives secure=false for STARTTLS ports", async () => {
    const deps = fakeDeps();
    await initConfig({ ...fullFlags, imapPort: 143, smtpPort: 587 }, deps);
    const c = parseConfig(deps.written.get(deps.path) ?? "", {});
    expect(c.imap).toMatchObject({ port: 143, secure: false });
    expect(c.smtp).toMatchObject({ port: 587, secure: false });
  });

  it("fails with a usage error listing missing flags when not interactive", async () => {
    const deps = fakeDeps();
    const err = await initConfig({ ...baseOpts, domain: ["a.test"] }, deps).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UserError);
    expect(err).toMatchObject({ exitCode: ExitCode.usage });
    expect(String(err)).toMatch(/--password-stdin/);
    expect(deps.written.size).toBe(0);
  });

  it("uses AGENTMAIL_PASSWORD and does not store it with --no-store-password", async () => {
    const deps = fakeDeps({ env: { AGENTMAIL_PASSWORD: "env-pass" } });
    await initConfig({ ...fullFlags, passwordStdin: false, storePassword: false }, deps);
    const text = deps.written.get(deps.path) ?? "";
    expect(text).not.toMatch(/password\s*=/);
    expect(deps.checked[0]?.account.password).toBe("env-pass");
  });

  it("prompts for missing values with sensible defaults when interactive", async () => {
    const deps = fakeDeps({ interactive: true });
    await initConfig({ ...baseOpts, domain: ["a.test"] }, deps);
    const c = parseConfig(deps.written.get(deps.path) ?? "", {});
    expect(c.account).toEqual({ user: "inbox@a.test", password: "prompted-pass" });
    expect(c.fromName).toBe("Prompted Name");
    expect(c.imap.host).toBe("imap.provider.test");
    expect(c.smtp.host).toBe("imap.provider.test");
    expect(deps.prompts.find((m) => m.startsWith("IMAP server"))).toMatch(/mx\.provider\.test/);
  });

  it("rejects empty required answers in a terminal", async () => {
    const base = fakeDeps({ interactive: true });
    const deps = fakeDeps({ interactive: true, prompter: { ...base.prompter, input: async (_m, def) => def ?? "" } });
    await expect(initConfig({ ...baseOpts, domain: ["a.test"] }, deps)).rejects.toThrow(/missing --imap-host/);
    expect(deps.written.size).toBe(0);
  });

  it("never uses the MX host as IMAP server without asking", async () => {
    const deps = fakeDeps();
    await expect(initConfig({ ...fullFlags, imapHost: undefined }, deps)).rejects.toThrow(/missing --imap-host/);
  });

  it("refuses to overwrite an existing config without --force", async () => {
    const deps = fakeDeps();
    deps.written.set(deps.path, "old");
    await expect(initConfig(fullFlags, deps)).rejects.toThrow(/already exists.*--force/);
    expect(deps.written.get(deps.path)).toBe("old");
    await initConfig({ ...fullFlags, force: true }, deps);
    expect(deps.written.get(deps.path)).not.toBe("old");
  });

  it("does not write the config when the connection check fails", async () => {
    const deps = fakeDeps({
      check: async () => {
        throw new UserError("cannot log in");
      },
    });
    await expect(initConfig(fullFlags, deps)).rejects.toThrow(/cannot log in.*--no-check/);
    expect(deps.written.size).toBe(0);
  });

  it("skips the check with --no-check", async () => {
    const deps = fakeDeps();
    const result = await initConfig({ ...fullFlags, check: false }, deps);
    expect(result.checked).toBe(false);
    expect(deps.checked).toHaveLength(0);
    expect(deps.written.size).toBe(1);
  });

  it("rejects an empty password from stdin", async () => {
    const deps = fakeDeps({ readStdin: async () => "\n" });
    await expect(initConfig(fullFlags, deps)).rejects.toThrow(/empty password/);
  });
});

describe("writeConfigFile", () => {
  it("creates directories and writes the file with mode 600, also over an existing file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "agentmail-init-"));
    const path = join(dir, "nested", "config.toml");
    await writeConfigFile(path, "a = 1\n");
    expect(await readFile(path, "utf8")).toBe("a = 1\n");
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    const loose = join(dir, "loose.toml");
    await writeFile(loose, "old", { mode: 0o644 });
    await writeConfigFile(loose, "b = 2\n");
    expect((await stat(loose)).mode & 0o777).toBe(0o600);
  });
});
