import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { SKILL_MD } from "./generated.ts";

export function defaultSkillDir(): string {
  return join(homedir(), ".claude", "skills");
}

export async function installSkill(dir: string = defaultSkillDir()): Promise<string> {
  const target = join(dir, "agentmail");
  await mkdir(target, { recursive: true });
  const path = join(target, "SKILL.md");
  await writeFile(path, SKILL_MD);
  await removeLegacySkill(dir);
  return path;
}

/** Removes the skill installed under the old name ki-mailer (before 0.3.0), never a foreign one. */
async function removeLegacySkill(dir: string): Promise<void> {
  const legacy = join(dir, "ki-mailer");
  const text = await readFile(join(legacy, "SKILL.md"), "utf8").catch(() => "");
  if (/^---\nname: ki-mailer\n/.test(text)) await rm(legacy, { recursive: true, force: true });
}
