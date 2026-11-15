export type FolderRole = "inbox" | "junk" | "sent";

export interface MessageRef {
  role: FolderRole;
  uid: number;
  uidValidity: bigint;
}

export class InvalidIdError extends Error {
  override name = "InvalidIdError";
}

const prefixes: Record<FolderRole, string> = { inbox: "i", junk: "s", sent: "o" };

function roleFromPrefix(p: string): FolderRole | null {
  if (p === "i") return "inbox";
  if (p === "s") return "junk";
  if (p === "o") return "sent";
  return null;
}

export function validityTag(uidValidity: bigint): string {
  return uidValidity.toString(36).slice(-3).padStart(3, "0");
}

export function encodeId(ref: MessageRef): string {
  return `${prefixes[ref.role]}${ref.uid}-${validityTag(ref.uidValidity)}`;
}

export function decodeId(id: string): { role: FolderRole; uid: number; validityTag: string } {
  const m = /^([a-z])([1-9]\d*)-([0-9a-z]{3})$/.exec(id.trim());
  const role = m?.[1] ? roleFromPrefix(m[1]) : null;
  if (!m || !role || !m[2] || !m[3]) throw new InvalidIdError(`invalid message id: ${id}`);
  return { role, uid: Number(m[2]), validityTag: m[3] };
}
