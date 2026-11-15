import { access, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SKILL_MD, VERSION } from "../../src/generated.ts";
import { installSkill } from "../../src/skill.ts";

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

  it("removes the skill installed under the old name ki-mailer, but not foreign skills", async () => {
    const dir = await mkdtemp(join(tmpdir(), "am-skill-"));
    await mkdir(join(dir, "ki-mailer"), { recursive: true });
    await writeFile(join(dir, "ki-mailer", "SKILL.md"), "---\nname: ki-mailer\ndescription: x\n---\n");
    await installSkill(dir);
    await expect(access(join(dir, "ki-mailer"))).rejects.toThrow();

    const other = await mkdtemp(join(tmpdir(), "am-skill-"));
    await mkdir(join(other, "ki-mailer"), { recursive: true });
    await writeFile(join(other, "ki-mailer", "SKILL.md"), "---\nname: something-else\n---\n");
    await installSkill(other);
    await expect(access(join(other, "ki-mailer", "SKILL.md"))).resolves.toBeUndefined();
  });
});
