export interface Identity {
  address: string;
  /** Display name used in the From header. */
  name?: string;
  purpose: string;
  created: Date;
  createdBy: string;
  retired: boolean;
}

export type IdentityRecord = Omit<Identity, "retired">;

function oneLine(s: string): string {
  return s.replace(/\s*\r?\n\s*/g, " ").trim();
}

export function buildIdentityMessage(i: IdentityRecord): string {
  const body = [
    "agentmail identity",
    "",
    `address: ${i.address}`,
    ...(i.name ? [`name: ${oneLine(i.name)}`] : []),
    `purpose: ${oneLine(i.purpose)}`,
    `created: ${i.created.toISOString()}`,
    `createdBy: ${oneLine(i.createdBy)}`,
    "",
  ].join("\r\n");
  const headers = [
    `From: ${i.address}`,
    `To: ${i.address}`,
    `Subject: ${i.address}`,
    `Date: ${i.created.toUTCString()}`,
    "X-Agentmail: identity",
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64",
  ].join("\r\n");
  const encoded = Buffer.from(body, "utf8").toString("base64").replace(/.{1,76}/g, "$&\r\n");
  return `${headers}\r\n\r\n${encoded}`;
}

export function parseIdentityBody(text: string): IdentityRecord {
  const fields = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const idx = line.indexOf(": ");
    if (idx > 0) fields.set(line.slice(0, idx).trim(), line.slice(idx + 2).trim());
  }
  const address = fields.get("address");
  const created = fields.get("created");
  if (!address || !created || Number.isNaN(Date.parse(created))) {
    throw new Error("not a valid identity record");
  }
  const record: IdentityRecord = {
    address: address.toLowerCase(),
    purpose: fields.get("purpose") ?? "",
    created: new Date(created),
    createdBy: fields.get("createdBy") ?? "",
  };
  const name = fields.get("name");
  if (name) record.name = name;
  return record;
}
