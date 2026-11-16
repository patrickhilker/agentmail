import { mkdir, writeFile } from "node:fs/promises";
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
  return path;
}
