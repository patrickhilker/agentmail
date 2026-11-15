# agentmail

Email for AI agents. `agentmail` is a command-line tool that lets an agent (primarily Claude Code) send and receive email on its own: create addresses, sign up for services, wait for verification codes and confirmation links, reply in threads and follow conversations.

It sits on top of an ordinary **catch-all IMAP/SMTP mailbox** with its own domain. Every address on that domain lands in the same mailbox, so the agent can create as many addresses ("identities") as it needs without touching the mail provider.

**All state lives in the mailbox.** The only local file is the config with the credentials. Several agents and machines can therefore use the same mailbox at the same time and always see the same identities, read status and sent mail.

- [Requirements](#requirements)
- [Installation](#installation)
- [Updates](#updates)
- [Usage](#usage)
- [How it works](#how-it-works)
- [Troubleshooting](#troubleshooting)
- [Development](#development)

## Requirements

| What | Why |
|---|---|
| A catch-all mailbox on a domain used only by the agent(s) | Every address on the domain must be delivered into this mailbox. Don't use a mailbox that contains your personal mail: the agent can read everything in it. |
| IMAP (port 993, TLS) and SMTP (port 465 TLS or 587 STARTTLS) with password login | The mail server must allow sending with any sender address on the domain. |
| Node.js 24 or newer | `agentmail` is a single JavaScript file. Check with `node --version`. |
| GitHub CLI (`gh`), logged in with access to this repository | The repository is private; installation and updates download the release through your GitHub login. Alternatively set `AGENTMAIL_GITHUB_TOKEN` (see [Updates](#updates)). |

Works on macOS and Linux.

## Installation

### 1. Log in to GitHub

Skip this if `gh auth status` already shows you as logged in.

```sh
brew install gh          # macOS; Linux: see https://cli.github.com
gh auth login
```

### 2. Download agentmail

```sh
mkdir -p ~/.local/bin
gh release download --repo patrickhilker/agentmail --pattern agentmail.mjs \
  --output ~/.local/bin/agentmail --clobber
chmod +x ~/.local/bin/agentmail
```

Make sure `~/.local/bin` is on your `PATH` (zsh):

```sh
echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc
source ~/.zshrc
agentmail --version
```

### 3. Create the config

```sh
agentmail config init
```

It asks for the catch-all domain, the mailbox login (default `inbox@<domain>`), the sender name, the password (hidden input) and the IMAP server, which your provider's mail settings list. The domain's MX record is shown as a hint, but it is often a different host. SMTP uses the IMAP server on port 465 unless you change it.

Before anything is written, `config init` logs in to IMAP and SMTP. If that fails, nothing is written. You can fix the input and run it again, or confirm that it should be saved anyway. The file is written to `~/.config/agentmail/config.toml` with mode 600 and never overwrites an existing config without asking (`--force` without a terminal).

Without a terminal (scripts, provisioning), pass everything as options. The password comes from stdin or `AGENTMAIL_PASSWORD`, never from the command line:

```sh
printf '%s' "$MAILBOX_PASSWORD" | agentmail config init \
  --domain agents.example.com --user inbox@agents.example.com \
  --imap-host mail.example.com --from-name "Example Assistant" --password-stdin
```

More options: `--smtp-host`, `--imap-port`/`--smtp-port` (143/587 switch to STARTTLS), `--no-store-password` (keep the password only in `AGENTMAIL_PASSWORD`), `--no-check`, `--force`. See `agentmail config init --help`.

The result is a short TOML file you can edit by hand later:

```toml
domains = ["agents.example.com"]      # your catch-all domain
fromName = "Example Assistant"         # sender name in the From header

[imap]
host = "mail.example.com"
port = 993
secure = true

[smtp]
port = 465
secure = true

[account]
user = "inbox@agents.example.com"
password = "..."                       # or leave it out and set AGENTMAIL_PASSWORD
```

All options:

| Key | Default | Meaning |
|---|---|---|
| `domains` | – | Catch-all domain(s). The first one is used for new identities. |
| `fromName` | none | Sender name in the From header (`Name <address>`) for identities without their own name. Without it, mail shows only the address. |
| `imap.host` / `imap.port` / `imap.secure` | – / `993` / `true` | IMAP server. |
| `smtp.host` / `smtp.port` / `smtp.secure` | `imap.host` / `465` / `true` | SMTP server. For port 587 set `secure = false` (STARTTLS is used automatically). |
| `account.user` / `account.password` | – | Login for IMAP and SMTP. The environment variable `AGENTMAIL_PASSWORD` overrides the password. |
| `limits.perIdentityPerHour` | `20` | Hard limit of sent mails per identity and hour. |
| `limits.globalPerHour` | none | Optional limit across all identities. |
| `reservedLocalparts` | `postmaster`, `abuse`, `admin`, … | Local parts that may never become identities. |
| `waitLookbackSeconds` | `300` | `wait` also accepts unread mail that arrived this many seconds before it was started. |
| `appendSent` | `true` | Store sent mail in the Sent folder. Set `false` only if your provider does that itself for SMTP mail. |
| `autoUpdate` | `"install"` | `"install"`, `"notify"` or `"off"`, see [Updates](#updates). |
| `folders.inbox` / `.junk` / `.sent` / `.identities` | detected | Override folder names if detection picks the wrong ones. |

The config is looked up at `$AGENTMAIL_CONFIG`, then `$XDG_CONFIG_HOME/agentmail/config.toml`, then `~/.config/agentmail/config.toml`.

### 4. Check the folders

```sh
agentmail config check
```

This shows which folders and server features are used. The folders `Sent` (if missing) and `Agent/Identities` were already created by `config init`. If something fails later, see [Troubleshooting](#troubleshooting).

### 5. Send a test mail

```sh
ADDR=$(agentmail identity new --purpose "Installation test")
agentmail send --from "$ADDR" --to "$ADDR" --subject "Test" --body "It works."
agentmail wait --to "$ADDR" --timeout 60
```

### 6. Set up Claude Code

Install the skill that teaches Claude Code how and when to use agentmail:

```sh
agentmail skill install        # writes ~/.claude/skills/agentmail/SKILL.md
```

Allow the tool without permission prompts by adding it to `~/.claude/settings.json`:

```json
{
  "permissions": {
    "allow": ["Bash(agentmail:*)"]
  }
}
```

Start a new Claude Code session. Ask for something like "sign up for the newsletter on example.com" or "write to info@example.com and ask for an offer".

### Installing on more machines

Repeat steps 1–4 (and 6) on every machine; `config init` takes a minute there too. Because all state is in the mailbox, every machine immediately sees the same identities and mail.

## Updates

agentmail keeps itself up to date. After a command it checks for a new GitHub release at most once a day (with a short timeout) and, by default, installs it right away. The new version is checked (`--version`) before it replaces the installed file. The message `agentmail updated from X to Y` appears on stderr.

- Update by hand: `agentmail update`
- Only get a hint instead: `autoUpdate = "notify"` in the config
- Disable: `autoUpdate = "off"` or the environment variable `AGENTMAIL_NO_UPDATE_CHECK=1`

Updates use your `gh` login (`gh auth token`). Without `gh`, set a token with read access to the repository in `AGENTMAIL_GITHUB_TOKEN` (or `GH_TOKEN` / `GITHUB_TOKEN`).

When run from a source checkout (`dist/cli.mjs` inside this repository), automatic updates are skipped; use `git pull && pnpm install && pnpm build`.

After an update, run `agentmail skill install` again to get the latest skill text.

### Switching from ki-mailer

Up to version 0.2.0 the tool was called `ki-mailer`. Old installations still update themselves, but the command keeps its old name. To switch on a machine:

```sh
mv ~/.local/bin/ki-mailer ~/.local/bin/agentmail
mv ~/.config/ki-mailer ~/.config/agentmail     # optional: the old path is still read
agentmail skill install                         # also removes the old ki-mailer skill
```

Old `KI_MAILER_*` environment variables still work, and the identities in the mailbox stay as they are. In `~/.claude/settings.json`, replace `Bash(ki-mailer:*)` with `Bash(agentmail:*)`.

## Usage

Add `--json` to any command for machine-readable output. `agentmail <command> --help` lists all options.

| Command | What it does |
|---|---|
| `identity new --purpose <text> [--name <n>] [--local <name>] [--domain <d>]` | Create an identity; prints the address. Without `--local` the address is generated from the purpose (e.g. `shop-xy-k3f9@…`). `--name` sets its own sender name instead of `fromName`. |
| `identity list [--all]` | List identities (`--all` includes retired ones). |
| `identity retire <address>` | Retire an identity. It stays as history and can never be created again. |
| `inbox [--unread] [--identity <a>] [--all] [--limit 20]` | List received mail to your identities (inbox and spam), newest first. `*` marks unread mail. |
| `read <id> [--full] [--mark-unread]` | Show a mail with detected codes, links and attachments; marks it as read. Quoted text is trimmed unless `--full`. |
| `thread <id>` | Show the whole conversation, oldest first, including your sent replies. |
| `wait --to <a> [--from <t>] [--subject <t>] [--timeout 120]` | Block until an unread mail to the address arrives, then show it (exit code 3 on timeout). |
| `send --from <identity> --to <a> --subject <s> --body <t>` | Send a mail. Body also via `--body-file` or stdin; `--cc`, `--attach <file>`, `--from-name <n>` for a different sender name on this mail. |
| `send --from <identity> --reply-to <id> --body <t>` | Reply in the thread to the original sender. |
| `attachment save <id> [--out <dir>]` | Save all attachments of a mail. |
| `watch [--identity <a>] [--all]` | Print new mail as it arrives (JSON Lines with `--json`) until stopped. |
| `config init` | Create the config interactively (or from options) and test IMAP and SMTP login. |
| `config check` | Test the connection and show folders and server features. |
| `skill install [--dir <d>]` | Install the Claude Code skill. |
| `update` | Install the latest release. |

Message ids look like `i42-k3f` (inbox), `s7-k3f` (spam) or `o9-k3f` (sent). They are the same on every machine.

Exit codes: `0` ok, `1` error, `2` wrong usage, `3` `wait` timed out, `4` sending limit reached.

### Example: signing up for a service

```sh
ADDR=$(agentmail identity new --purpose "Account at example.com")
# … submit the sign-up form with $ADDR …
agentmail --json wait --to "$ADDR" --from example.com --timeout 120
# → "codes": [{ "value": "482913", … }], "links": [{ "kind": "verification", "url": "…" }]
```

## How it works

| What | Where in the mailbox |
|---|---|
| Identities | Folder `Agent/Identities` (e.g. `INBOX.Agent.Identities`), one small mail per identity with address, optional sender name, purpose, creation time and host. Retired identities carry the keyword `$Retired`. |
| Read status | IMAP keyword `$AgentRead` on each mail. Opening a mail in your own mail client does not mark it as read for the agent. (Falls back to `\Seen` if the server does not allow custom keywords.) |
| Sent mail and sending limit | Sent folder. The limit counts the mails of an identity there in the last hour, so it applies across all machines. |
| Spam | The spam folder (`\Junk`) is watched together with the inbox, because sign-up mail often ends up there. |

Mail to addresses that are not an identity (e.g. spam to random addresses on the catch-all domain) is hidden unless you pass `--all`. agentmail never deletes or moves incoming mail; it only sets its read keyword, stores sent mail and maintains the identities folder.

Codes and links are detected heuristically: codes of 4–8 characters near words like "code", "verification", "Bestätigungscode", and links classified as `verification`, `reset`, `magic`, `unsubscribe` or `other`. If detection misses something, the full text is always included.

## Troubleshooting

| Problem | Solution |
|---|---|
| `config file not found` | Run `agentmail config init` (step 3) or set `AGENTMAIL_CONFIG`. |
| Mail shows only the address as sender | Set `fromName` in the config, or create the identity with `--name`. Identities created before 0.2.0 have no name of their own and use `fromName`. |
| `cannot log in to IMAP server … Authentication failed` | Check `account.user` / `account.password` (or `AGENTMAIL_PASSWORD`). |
| `getaddrinfo ENOTFOUND` | Wrong `imap.host` / `smtp.host`. Compare with your provider's settings or the MX record of the domain. |
| `sending failed: …` | Check `smtp.port` / `smtp.secure` (465 → `true`, 587 → `false`) and that the provider allows sending with addresses of the domain. |
| `warning: … is readable by others` | `chmod 600 ~/.config/agentmail/config.toml` |
| `message id … is no longer valid` | The folder was reset on the server; run `inbox` again to get current ids. |
| `rate limit reached` | Wait, or raise `limits.perIdentityPerHour` if that is intended. |
| Update fails with `no GitHub access` | `gh auth login`, or set `AGENTMAIL_GITHUB_TOKEN`. |
| Mail is missing from `inbox` | It was sent to an address that is not an identity; check with `inbox --all`. |

## Development

```sh
pnpm install
pnpm test                  # unit tests
pnpm test:integration:up   # starts a Dovecot test server in Docker (127.0.0.1:31143)
pnpm test:integration      # integration tests against it
pnpm typecheck
pnpm build                 # dist/cli.mjs, one self-contained file
```

Run the local build with `node dist/cli.mjs …`. `src/generated.ts` (version and skill text) is produced by `pnpm embed`, which `pnpm build` runs automatically; CI fails if it is out of date.

**Releases:** bump `version` in `package.json`, run `pnpm embed`, commit, then tag and push:

```sh
git tag v0.2.0 && git push origin main v0.2.0
```

The GitHub Action tests and builds every push. For `v*` tags it also creates a GitHub release with `agentmail.mjs` and `SKILL.md`; installed copies pick it up through the update check.
