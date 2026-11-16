import { access, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SKILL_MD, VERSION } from "../../src/generated.ts";
import { installSkill, syncSkill } from "../../src/skill.ts";

const root = new URL("../../", import.meta.url);

describe("skill", () => {
  it("generated file is in sync with skill/SKILL.md and package.json", () => {
    expect(SKILL_MD).toBe(readFileSync(new URL("skill/SKILL.md", root), "utf8"));
    const pkg: unknown = JSON.parse(readFileSync(new URL("package.json", root), "utf8"));
    expect(pkg).toMatchObject({ version: VERSION });
  });

  it("has frontmatter with name and description", () => {
    expect(SKILL_MD).toMatch(/^---\nname: agentmail\ndescription: .+\n---\n/);
  });

  it("installs SKILL.md into <dir>/agentmail/", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kim-skill-"));
    const path = await installSkill(dir);
    expect(path).toBe(join(dir, "agentmail", "SKILL.md"));
    expect(await readFile(path, "utf8")).toBe(SKILL_MD);
    await installSkill(dir);
  });


  it("syncSkill refreshes an outdated installed skill", async () => {
    const dir = await mkdtemp(join(tmpdir(), "am-skill-"));
    await mkdir(join(dir, "agentmail"), { recursive: true });
    await writeFile(join(dir, "agentmail", "SKILL.md"), "old text");
    expect(await syncSkill(dir)).toBe(true);
    expect(await readFile(join(dir, "agentmail", "SKILL.md"), "utf8")).toBe(SKILL_MD);
    expect(await syncSkill(dir)).toBe(false);
  });

  it("syncSkill never installs a skill that was not installed", async () => {
    const dir = await mkdtemp(join(tmpdir(), "am-skill-"));
    expect(await syncSkill(dir)).toBe(false);
    await expect(access(join(dir, "agentmail"))).rejects.toThrow();
  });
});
