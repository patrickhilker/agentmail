import { hostname } from "node:os";
import { simpleParser } from "mailparser";
import { UserError } from "./errors.ts";
import { buildIdentityMessage, parseIdentityBody, type Identity, type IdentityRecord } from "./identity-format.ts";
import { withMailbox, type Session } from "./imap.ts";
import { generateLocalpart, validateLocalpart } from "./localpart.ts";

export const RETIRED = "$Retired";

interface StoredIdentity extends Identity {
  uids: number[];
}

async function readAll(s: Session): Promise<StoredIdentity[]> {
  return withMailbox(s, s.folders.identities, async (box) => {
    if (box.exists === 0) return [];
    const byAddress = new Map<string, StoredIdentity>();
    const messages = await s.client.fetchAll("1:*", { uid: true, flags: true, source: true });
    messages.sort((a, b) => a.uid - b.uid);
    for (const m of messages) {
      if (!m.source) continue;
      let record;
      try {
        record = parseIdentityBody((await simpleParser(m.source)).text ?? "");
      } catch {
        continue;
      }
      const retired = m.flags?.has(RETIRED) ?? false;
      const existing = byAddress.get(record.address);
      if (existing) {
        existing.uids.push(m.uid);
        existing.retired ||= retired;
      } else {
        byAddress.set(record.address, { ...record, retired, uids: [m.uid] });
      }
    }
    return [...byAddress.values()];
  });
}

function strip({ uids: _uids, ...identity }: StoredIdentity): Identity {
  return identity;
}

export async function listIdentities(s: Session, opts: { includeRetired: boolean }): Promise<Identity[]> {
  return (await readAll(s)).filter((i) => opts.includeRetired || !i.retired).map(strip);
}

export async function activeAddresses(s: Session): Promise<Set<string>> {
  return new Set((await listIdentities(s, { includeRetired: false })).map((i) => i.address));
}

export async function createIdentity(
  s: Session,
  opts: { local?: string; domain?: string; purpose: string; name?: string },
): Promise<Identity> {
  const purpose = opts.purpose.trim();
  if (!purpose) throw new UserError("a purpose is required");
  const domain = (opts.domain ?? s.config.domains[0] ?? "").toLowerCase();
  if (!s.config.domains.includes(domain)) {
    throw new UserError(`domain '${domain}' is not configured (configured: ${s.config.domains.join(", ")})`);
  }
  const local = (opts.local ?? generateLocalpart(purpose)).trim().toLowerCase();
  try {
    validateLocalpart(local, s.config.reservedLocalparts);
  } catch (e) {
    throw new UserError(e instanceof Error ? e.message : String(e));
  }
  const address = `${local}@${domain}`;
  if ((await readAll(s)).some((i) => i.address === address)) {
    throw new UserError(`identity ${address} already exists (addresses are never reused, even after retiring)`);
  }
  const record: IdentityRecord = { address, purpose, created: new Date(), createdBy: hostname() };
  const name = opts.name?.trim();
  if (name) record.name = name;
  await s.client.append(s.folders.identities, buildIdentityMessage(record), ["\\Seen"]);
  return { ...record, retired: false };
}

export async function retireIdentity(s: Session, address: string): Promise<void> {
  const target = address.trim().toLowerCase();
  const found = (await readAll(s)).find((i) => i.address === target && !i.retired);
  if (!found) throw new UserError(`no active identity ${target}`);
  await withMailbox(s, s.folders.identities, async () => {
    await s.client.messageFlagsAdd(found.uids.join(","), [RETIRED], { uid: true });
  });
}
