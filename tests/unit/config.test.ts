import { describe, expect, it } from "vitest";
import { ConfigError, configPath, parseConfig } from "../../src/config.ts";

const minimal = `
domains = ["example.test"]
[imap]
host = "mail.example.test"
[account]
user = "inbox@example.test"
password = "s3cret-pass"
`;

describe("parseConfig", () => {
  it("parses full config", () => {
    const toml = `
domains = ["a.test", "b.test"]
reservedLocalparts = ["boss"]
waitLookbackSeconds = 60
appendSent = false
autoUpdate = "notify"
[imap]
host = "imap.test"
port = 143
secure = false
[smtp]
host = "smtp.test"
port = 587
secure = false
[account]
user = "u@a.test"
password = "pw"
[folders]
inbox = "INBOX"
junk = "INBOX.Junk"
sent = "INBOX.Sent"
identities = "INBOX.Ids"
[limits]
perIdentityPerHour = 5
globalPerHour = 50
`;
    expect(parseConfig(toml, {})).toEqual({
      imap: { host: "imap.test", port: 143, secure: false },
      smtp: { host: "smtp.test", port: 587, secure: false },
      account: { user: "u@a.test", password: "pw" },
      domains: ["a.test", "b.test"],
      folders: { inbox: "INBOX", junk: "INBOX.Junk", sent: "INBOX.Sent", identities: "INBOX.Ids" },
      limits: { perIdentityPerHour: 5, globalPerHour: 50 },
      reservedLocalparts: ["boss"],
      waitLookbackSeconds: 60,
      appendSent: false,
      autoUpdate: "notify",
    });
  });

  it("applies defaults", () => {
    const c = parseConfig(minimal, {});
    expect(c.imap).toEqual({ host: "mail.example.test", port: 993, secure: true });
    expect(c.smtp).toEqual({ host: "mail.example.test", port: 465, secure: true });
    expect(c.limits).toEqual({ perIdentityPerHour: 20 });
    expect(c.waitLookbackSeconds).toBe(300);
    expect(c.appendSent).toBe(true);
    expect(c.autoUpdate).toBe("install");
    expect(c.folders).toEqual({});
    expect(c.reservedLocalparts).toEqual([
      "postmaster", "abuse", "admin", "root", "hostmaster", "webmaster", "noreply", "no-reply", "mailer-daemon",
    ]);
  });

  it("rejects an unknown autoUpdate mode", () => {
    expect(() => parseConfig(`autoUpdate = "always"\n${minimal}`, {})).toThrow(/autoUpdate/);
  });

  it("KI_MAILER_PASSWORD overrides file password", () => {
    expect(parseConfig(minimal, { KI_MAILER_PASSWORD: "from-env" }).account.password).toBe("from-env");
  });

  it("missing password throws ConfigError mentioning KI_MAILER_PASSWORD", () => {
    const toml = minimal.replace('password = "s3cret-pass"', "");
    expect(() => parseConfig(toml, {})).toThrow(ConfigError);
    expect(() => parseConfig(toml, {})).toThrow(/KI_MAILER_PASSWORD/);
  });

  it("invalid config error lists the field path and never contains the password value", () => {
    const toml = minimal.replace('host = "mail.example.test"', "host = 42");
    let message = "";
    try {
      parseConfig(toml, {});
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      message = e instanceof Error ? e.message : "";
    }
    expect(message).toContain("imap.host");
    expect(message).not.toContain("s3cret-pass");
  });
});

describe("configPath", () => {
  it("prefers KI_MAILER_CONFIG", () => {
    expect(configPath({ KI_MAILER_CONFIG: "/x/c.toml", HOME: "/h" })).toBe("/x/c.toml");
  });
  it("uses XDG_CONFIG_HOME", () => {
    expect(configPath({ XDG_CONFIG_HOME: "/xdg", HOME: "/h" })).toBe("/xdg/ki-mailer/config.toml");
  });
  it("falls back to ~/.config", () => {
    expect(configPath({ HOME: "/h" })).toBe("/h/.config/ki-mailer/config.toml");
  });
});

describe("fromName", () => {
  it("is optional and parsed when set", () => {
    expect(parseConfig(minimal, {}).fromName).toBeUndefined();
    expect(parseConfig(`fromName = "Assistenz Müller"\n${minimal}`, {}).fromName).toBe("Assistenz Müller");
  });
});
