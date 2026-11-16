import { mkdir, readFile, writeFile } from "node:fs/promises";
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

/** Rewrites an installed skill whose text is outdated (e.g. after brew upgrade). Never installs a new one. */
export async function syncSkill(dir: string = defaultSkillDir()): Promise<boolean> {
  const path = join(dir, "agentmail", "SKILL.md");
  const current = await readFile(path, "utf8").catch(() => undefined);
  if (current === undefined || current === SKILL_MD) return false;
  await writeFile(path, SKILL_MD);
  return true;
}
