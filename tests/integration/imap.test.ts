import { createServer } from "node:net";
import { beforeEach, describe, expect, it } from "vitest";
import { closeSession, openSession } from "../../src/imap.ts";
import { UserError } from "../../src/errors.ts";
import { listFolders, resetMailbox, testConfig } from "./helpers.ts";

beforeEach(resetMailbox);

describe("openSession", () => {
  it("resolves inbox and junk, creates Sent and Agent.Identities", async () => {
    const s = await openSession(testConfig());
    expect(s.folders).toEqual({
      inbox: "INBOX",
      junk: "INBOX.Spam",
      sent: "INBOX.Sent",
      identities: "INBOX.Agent.Identities",
    });
    expect(s.readKeyword).toBe("$AgentRead");
    await closeSession(s);
    expect(await listFolders()).toEqual(["INBOX", "INBOX.Agent", "INBOX.Agent.Identities", "INBOX.Sent", "INBOX.Spam"]);
  });

  it("is idempotent", async () => {
    await closeSession(await openSession(testConfig()));
    const before = await listFolders();
    await closeSession(await openSession(testConfig()));
    expect(await listFolders()).toEqual(before);
  });

  it("honours folder overrides from config", async () => {
    const s = await openSession(testConfig({ folders: { sent: "INBOX.Outbox", identities: "INBOX.Ids" } }));
    expect(s.folders.sent).toBe("INBOX.Outbox");
    expect(s.folders.identities).toBe("INBOX.Ids");
    await closeSession(s);
    expect(await listFolders()).toContain("INBOX.Outbox");
  });

  it("wrong password gives a UserError without the password", async () => {
    const secret = "wr0ng-S3cret-value";
    const err = await openSession(testConfig({ account: { user: "nobody@example.test", password: secret } })).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(UserError);
    if (err instanceof UserError) {
      expect(err.exitCode).toBe(1);
      expect(err.message).not.toContain(secret);
    }
  });

  it("gives up on a silent server within 12 seconds", async () => {
    const server = createServer(() => undefined);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const started = Date.now();
    const err = await openSession(testConfig({ imap: { host: "127.0.0.1", port, secure: false } })).catch((e: unknown) => e);
    server.close();
    expect(err).toBeInstanceOf(UserError);
    expect(Date.now() - started).toBeLessThan(12_000);
  }, 40_000);
});
