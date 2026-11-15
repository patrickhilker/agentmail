import { randomInt } from "node:crypto";

const translit: Record<string, string> = { ä: "ae", ö: "oe", ü: "ue", ß: "ss" };

export function randomSuffix(): string {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  let s = "";
  for (let i = 0; i < 4; i++) s += chars[randomInt(chars.length)];
  return s;
}

export function generateLocalpart(purpose: string, random: () => string = randomSuffix): string {
  const slug = purpose
    .toLowerCase()
    .replace(/[äöüß]/g, (c) => translit[c] ?? c)
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24)
    .replace(/-+$/g, "");
  return `${slug || "id"}-${random()}`;
}

export function validateLocalpart(local: string, reserved: string[]): void {
  if (!local) throw new Error("localpart must not be empty");
  if (local.length > 64) throw new Error("localpart must be at most 64 characters");
  if (!/^[a-z0-9._-]+$/.test(local)) throw new Error("localpart may only contain a-z, 0-9, '.', '_' and '-'");
  if (local.startsWith(".") || local.endsWith(".")) throw new Error("localpart must not start or end with '.'");
  if (reserved.some((r) => r.toLowerCase() === local.toLowerCase())) throw new Error(`localpart '${local}' is reserved`);
}
