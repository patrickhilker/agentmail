import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeSession, openSession, type Session } from "../../src/imap.ts";
import { activeAddresses, createIdentity, listIdentities, retireIdentity } from "../../src/identities.ts";
import { buildIdentityMessage } from "../../src/identity-format.ts";
import { UserError } from "../../src/errors.ts";
import { deliver, flagsOf, resetMailbox, testConfig } from "./helpers.ts";

let s: Session;
beforeEach(async () => {
  await resetMailbox();
  s = await openSession(testConfig());
});
afterEach(async () => closeSession(s));

describe("identities", () => {
  it("creates and lists an identity with purpose", async () => {
    const id = await createIdentity(s, { purpose: "Account bei Shop XY" });
    expect(id.address).toMatch(/^account-bei-shop-xy-[a-z0-9]{4}@example\.test$/);
    const list = await listIdentities(s, { includeRetired: false });
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ address: id.address, purpose: "Account bei Shop XY", retired: false });
    expect(await activeAddresses(s)).toEqual(new Set([id.address]));
  });

  it("accepts an explicit localpart, lowercased", async () => {
    const id = await createIdentity(s, { local: "Support", purpose: "support" });
    expect(id.address).toBe("support@example.test");
  });

  it("refuses an existing address", async () => {
    await createIdentity(s, { local: "dup", purpose: "a" });
    await expect(createIdentity(s, { local: "dup", purpose: "b" })).rejects.toThrow(/already exists/);
  });

  it("refuses a retired address", async () => {
    await createIdentity(s, { local: "old", purpose: "a" });
    await retireIdentity(s, "old@example.test");
    await expect(createIdentity(s, { local: "old", purpose: "b" })).rejects.toThrow(/already exists/);
  });

  it("retire hides identity and sets $Retired", async () => {
    await createIdentity(s, { local: "gone", purpose: "a" });
    await retireIdentity(s, "gone@example.test");
    expect(await listIdentities(s, { includeRetired: false })).toEqual([]);
    const all = await listIdentities(s, { includeRetired: true });
    expect(all[0]).toMatchObject({ address: "gone@example.test", retired: true });
    expect((await flagsOf(s.folders.identities, 1)).has("$Retired")).toBe(true);
  });

  it("retire of unknown address fails", async () => {
    await expect(retireIdentity(s, "nope@example.test")).rejects.toBeInstanceOf(UserError);
  });

  it("rejects reserved localparts and foreign domains", async () => {
    await expect(createIdentity(s, { local: "postmaster", purpose: "x" })).rejects.toThrow(/reserved/);
    await expect(createIdentity(s, { local: "a", domain: "other.test", purpose: "x" })).rejects.toThrow(/domain/);
  });

  it("oldest identity mail wins for duplicates", async () => {
    const created = new Date("2026-01-01T00:00:00Z");
    await deliver(buildIdentityMessage({ address: "twin@example.test", purpose: "first", created, createdBy: "a" }), s.folders.identities);
    await deliver(buildIdentityMessage({ address: "twin@example.test", purpose: "second", created, createdBy: "b" }), s.folders.identities);
    const list = await listIdentities(s, { includeRetired: false });
    expect(list).toHaveLength(1);
    expect(list[0]?.purpose).toBe("first");
  });
});
