export const ExitCode = { ok: 0, error: 1, usage: 2, timeout: 3, rateLimited: 4 } as const;

export class UserError extends Error {
  override name = "UserError";
  constructor(
    message: string,
    readonly exitCode: number = ExitCode.error,
  ) {
    super(message);
  }
}

export function redact(message: string, secrets: string[]): string {
  let out = message;
  for (const s of secrets) if (s) out = out.split(s).join("***");
  return out;
}

export function errorText(e: unknown): string {
  if (!(e instanceof Error)) return String(e);
  const extra = "responseText" in e && typeof e.responseText === "string" ? ` (${e.responseText})` : "";
  return `${e.message}${extra}`;
}
