import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createIdentity } from "../../src/identities.ts";
import { closeSession, openSession, type Session } from "../../src/imap.ts";
import type { MessageSummary } from "../../src/messages.ts";
import { waitFor, watch } from "../../src/wait.ts";
import { deliver, flagsOf, mail, resetMailbox, testConfig } from "./helpers.ts";

const ME = "me-1@example.test";
let s: Session;

beforeEach(async () => {
  await resetMailbox();
  s = await openSession(testConfig());
  await createIdentity(s, { local: "me-1", purpose: "test" });
});
afterEach(async () => closeSession(s));

const crit = { to: ME, timeoutSeconds: 10, lookbackSeconds: 300 };

describe("waitFor", () => {
  it("returns mail delivered after wait started", async () => {
    const pending = waitFor(testConfig(), crit);
    await sleep(1000);
    await deliver(mail({ to: ME, subject: "Your code", body: "Your code: 112233" }));
    const m = await pending;
    expect(m?.subject).toBe("Your code");
    expect(m?.codes[0]?.value).toBe("112233");
  });

  it("returns unread mail delivered within the lookback window", async () => {
    await deliver(mail({ to: ME, subject: "early" }), "INBOX", new Date(Date.now() - 60_000));
    const m = await waitFor(testConfig(), crit);
    expect(m?.subject).toBe("early");
  });

  it("ignores mail older than the lookback window", async () => {
    await deliver(mail({ to: ME, subject: "ancient" }), "INBOX", new Date(Date.now() - 3_600_000));
    expect(await waitFor(testConfig(), { ...crit, timeoutSeconds: 2 })).toBeNull();
  });

  it("ignores already read mail and returns the newer one, marking it read", async () => {
    await deliver(mail({ to: ME, subject: "first code" }), "INBOX", new Date(Date.now() - 30_000));
    const first = await waitFor(testConfig(), crit);
    expect(first?.subject).toBe("first code");
    const uid = await deliver(mail({ to: ME, subject: "second code" }));
    const second = await waitFor(testConfig(), crit);
    expect(second?.subject).toBe("second code");
    expect((await flagsOf("INBOX", uid)).has("$AgentRead")).toBe(true);
  });

  it("finds mail in the spam folder", async () => {
    await deliver(mail({ to: ME, subject: "spammed" }), "INBOX.Spam");
    const m = await waitFor(testConfig(), crit);
    expect(m?.folder).toBe("junk");
  });

  it("filters by from and subject, case-insensitive", async () => {
    await deliver(mail({ to: ME, from: "a@one.example", subject: "Welcome" }));
    await deliver(mail({ to: ME, from: "b@Two.example", subject: "Verify your ACCOUNT" }));
    const m = await waitFor(testConfig(), { ...crit, from: "two.example", subject: "verify your account" });
    expect(m?.subject).toBe("Verify your ACCOUNT");
  });

  it("returns null after timeout", async () => {
    expect(await waitFor(testConfig(), { ...crit, timeoutSeconds: 2 })).toBeNull();
  });
});

describe("watch", () => {
  it("emits new mail to identities once, ignores unknown recipients, stops on abort", async () => {
    const seen: MessageSummary[] = [];
    const ctrl = new AbortController();
    const running = watch(testConfig(), { all: false }, (m) => seen.push(m), ctrl.signal);
    await sleep(1000);
    await deliver(mail({ to: ME, subject: "one" }));
    await deliver(mail({ to: "nobody@example.test", subject: "noise" }));
    await deliver(mail({ to: ME, subject: "two" }), "INBOX.Spam");
    for (let i = 0; i < 50 && seen.length < 2; i++) await sleep(200);
    await sleep(500);
    ctrl.abort();
    await running;
    expect(seen.map((m) => m.subject).sort()).toEqual(["one", "two"]);
  });
});
