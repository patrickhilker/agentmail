# ki-mailer – Design

Status: Entwurf, 2026-11-15

## Intent / Warum

Ein KI-Agent (primär Claude Code) soll selbstständig per E-Mail mit anderen kommunizieren und sich bei Diensten registrieren können (Bestätigungsmails, Codes, Magic Links). Grundlage ist ein vorhandenes Catch-all-Postfach mit eigener Domain: Jede beliebige Adresse auf der Domain landet im selben Postfach, der Agent kann also beliebig viele Adressen ("Identitäten") nutzen, ohne dass beim Provider etwas angelegt werden muss.

Es soll ein CLI-Tool sein (kein MCP-Server): weniger Kontext-Overhead in Claude Code, kein laufender Server, auch vom Menschen direkt nutzbar. Dazu ein Claude-Code-Skill, der dem Agenten Nutzung und Regeln erklärt.

**Das Postfach ist die einzige Quelle der Wahrheit.** Das Tool hält keinen lokalen Zustand (außer der Config mit Zugangsdaten), damit dasselbe Postfach von mehreren Agenten und Rechnern gleichzeitig genutzt werden kann. Alles Weitere nutzt IMAP-Fähigkeiten (Keywords, SEARCH, IDLE, THREAD, Ordner).

Vorbild für Konzepte: [openagentemail](https://github.com/openagentemail/openagentemail) (logische Identitäten über Catch-all, OTP/Link-Extraktion, `wait_for`, Sendelimit pro Identität). Es wurde kein bestehendes Tool gefunden, das CLI + self-hosted + bestehendes IMAP/SMTP-Catch-all + Identitäten + Warten + Senden kombiniert.

## Postfach

Das Catch-all-Postfach und die Domain gehören **exklusiv dem Agenten** (keine privaten Adressen/Mails des Menschen darin). Der Mensch schaut höchstens parallel hinein, um zu sehen, was passiert. Deshalb gibt es keine Privatsphäre-Grenze innerhalb des Postfachs; zur Sicherheit gibt es eine konfigurierbare Liste reservierter Localparts (z. B. `postmaster`, `abuse`, `admin`), die nicht als Identität angelegt werden dürfen. *Call von Claude, abgeleitet aus "Catch-all-Postfach mit eigener Domain für den Agenten".*

Provider ist austauschbar; Authentifizierung per Passwort (kein OAuth2 – Gmail/M365 sind kein Ziel). *Call von Claude.*

## Goals

- Identitäten (Adressen auf der Catch-all-Domain) mit Zweck anlegen, auflisten, stilllegen.
- Eingehende Mails an Identitäten auflisten, lesen, als Thread ansehen; Codes (OTP) und Bestätigungs-/Reset-/Magic-Links werden automatisch erkannt und mit ausgegeben.
- Blockierend auf eine bestimmte Mail warten (an Adresse X, optional von Absender Y / mit Betreff-Muster), mit Timeout – für Registrierungsflows.
- Mails als beliebige Identität senden, inkl. korrekter Antwort im Thread (In-Reply-To/References).
- Neue Mails streamen (`watch`), sodass Claude Code das im Hintergrund laufen lassen und bei neuer Mail reagieren kann.
- Mehrere Agenten/Rechner können gleichzeitig dasselbe Postfach nutzen und sehen denselben Zustand.
- Jede Ausgabe optional als JSON (`--json`) für den Agenten; Standardausgabe menschenlesbar.

## Non-Goals

- Kein eigener Mailserver, keine DNS/DKIM-Verwaltung – Provider-Postfach wird per IMAP/SMTP genutzt.
- Kein lokaler Zustand, kein lokaler Cache.
- Kein Daemon / kein automatisches Starten eines Agenten bei eingehender Mail. Mails liegen beim nächsten Aufruf bereit.
- Kein MCP-Server (kann später als dünne Schicht über denselben Kern kommen).
- Keine Tasks/Approvals/Webhooks/Dashboard/Push-Notifications wie bei openagentemail.
- Keine Koordination zwischen Agenten (Locks, "Claims" auf Mails) – mehrere Agenten sehen dasselbe; Arbeitsteilung ist Sache der Agenten.
- Provider-Test, ob beliebige Absenderadressen erlaubt sind, ist nicht nötig (vom User bestätigt).

## Anti-Goals (wäre ein Fehlschlag, selbst wenn es technisch läuft)

- Der Agent wird von Spam an zufällige Catch-all-Adressen überflutet/verwirrt.
- Der Agent verschickt in einer Schleife massenhaft Mails.
- Zwei Rechner/Agenten sehen unterschiedliche Zustände (z. B. unterschiedliche Identitätslisten oder Gelesen-Status).
- Zugangsdaten landen im Agenten-Kontext oder in Ausgaben.

## Constraints

- TypeScript, aktuelles Node.js, pnpm. Kein `any`, keine Casts, keine selbstgeschriebenen Typen für externe Pakete.
- Bewährte, aktuelle Dependencies statt Eigenbau, z. B. `imapflow` (IMAP inkl. IDLE), `nodemailer` (SMTP), `mailparser` (Parsing).
- Code und CLI auf Englisch.
- Läuft lokal auf macOS (zsh); sollte auch unter Linux laufen.

## Approaches (betrachtet)

1. **openagentemail im API-only-Modus** – kann funktional alles, ist aber ein Server mit REST/MCP statt CLI, bringt viel nicht benötigte Funktionalität mit, kleines Projekt.
2. **himalaya + Claude-Code-Skill, kein eigener Code** – schnell startklar; aber kein Spam-Filter auf Identitäten, Sendelimit nur als Anweisung, mehr Kontextverbrauch.
3. **Eigene CLI auf dem Catch-all (gewählt)** – dünne, agentengerechte Schicht über bestehendem IMAP/SMTP; volle Kontrolle über Filter, Limits und Ausgabeformat. Vom User gewählt.

Innerhalb von Weg 3, Ablage der Identitäten:

- a) **Eigener IMAP-Ordner mit einer Mail pro Identität (gewählt)** – läuft auf jedem IMAP-Server, im Mailprogramm sichtbar.
- b) IMAP METADATA (RFC 5464) – eleganter, aber bei vielen Providern nicht verfügbar.
- c) Keine Liste – jede Adresse gilt; dann kein Spam-Filter und kein gespeicherter Zweck.

Ursprünglich war lokaler Zustand in SQLite geplant; vom User verworfen zugunsten von Zustand im Postfach (Mehrrechner-/Mehragenten-Betrieb).

## Was entschieden ist

### Zustand im Postfach

| Was | Wo |
|---|---|
| Identitäten | IMAP-Ordner `Agent/Identities` (Name konfigurierbar), eine Mail pro Identität |
| Gelesen/ungelesen (für den Agenten) | IMAP-Keyword `$AgentRead` an der Mail; Fallback `\Seen`, wenn der Server keine eigenen Keywords erlaubt (PERMANENTFLAGS) |
| Gesendete Mails / Sende-Log | Gesendet-Ordner |
| Sendelimit | Zählung der Mails einer Identität im Gesendet-Ordner der letzten Stunde (SEARCH FROM + SINCE, dann nach INTERNALDATE filtern) |
| Lokal | nur Config inkl. Zugangsdaten |

- Eigenes Keyword statt `\Seen`, damit das Öffnen einer Mail im Mailprogramm durch den Menschen sie für den Agenten nicht als gelesen markiert. *Call von Claude.*
- Das Tool verändert Mails im Postfach nur durch Setzen/Entfernen des Lese-Keywords, Ablage gesendeter Mails und Pflege des Identitäten-Ordners. Kein Löschen/Verschieben eingehender Mails.

### Identitäten

- Ordner wird beim ersten Gebrauch angelegt (`config check` oder erster `identity`-Befehl).
- Pro Identität eine per APPEND abgelegte Mail: Betreff = Adresse, Body = maschinenlesbare Daten (Zweck, angelegt am, angelegt von Host/Agent), menschenlesbar genug fürs Mailprogramm. Format dem Builder überlassen.
- `identity new` prüft vorher per SEARCH, dass die Adresse noch nicht existiert. Gleichzeitiges Anlegen derselben Adresse durch zwei Agenten ist unwahrscheinlich (Zufallssuffix); bei Duplikaten gilt die älteste Mail. *Call von Claude.*
- Stilllegen: Mail bekommt das Keyword `$Retired` (bleibt als Historie erhalten). Stillgelegte Adressen können nicht neu vergeben werden. *Call von Claude.*

### CLI-Oberfläche

Name: `ki-mailer`. Alle Befehle unterstützen `--json`.

```
ki-mailer identity new [--local <localpart>] --purpose "<text>"
ki-mailer identity list [--all]                 # --all inkl. stillgelegter
ki-mailer identity retire <address>

ki-mailer inbox [--identity <addr>] [--unread] [--all] [--limit N]
ki-mailer read <id> [--mark-unread]
ki-mailer thread <id>
ki-mailer wait --to <addr> [--from <pattern>] [--subject <pattern>] [--timeout <sec>]
ki-mailer send --from <identity> --to <addr>[,..] --subject <s> (--body <text> | --body-file <path> | stdin)
               [--cc ..] [--reply-to <id>] [--attach <path> ...]
ki-mailer attachment save <id> [--out <dir>]
ki-mailer watch [--identity <addr>]             # streamt neue Mails zeilenweise (JSON Lines bei --json)
ki-mailer config check                          # prüft IMAP/SMTP-Verbindung und Server-Fähigkeiten
```

- `identity new` ohne `--local` erzeugt ein lesbares Localpart aus dem Zweck plus kurzem Zufallssuffix (z. B. `shop-xy-k3f9@domain`).
- **Nachrichten-IDs** bestehen aus Ordner-Kürzel + UID (z. B. `i4711` Inbox, `s12` Spam, `o88` Gesendet) und sind auf allen Rechnern gleich. Ändert sich UIDVALIDITY eines Ordners, werden alte IDs ungültig (klare Fehlermeldung). Genaues Format dem Builder überlassen.
- `read` setzt das Lese-Keyword.
- `wait` nutzt IDLE (plus Suche beim Start) und gibt bei Treffer die Mail inkl. erkannter Codes/Links aus, Exit-Code 0; bei Timeout Exit-Code ≠ 0 mit klarer Meldung. Berücksichtigt auch Mails, die kurz vor dem Aufruf eingegangen sind (konfigurierbares Rückblickfenster, Default wenige Minuten), liefert aber **nur Mails ohne Lese-Keyword**, bei mehreren Treffern die neueste – damit nach "Code erneut senden" kein veralteter Code kommt. Setzt das Lese-Keyword auf die gelieferte Mail. *Call von Claude.*
- `thread` nutzt die IMAP-THREAD-Erweiterung (REFERENCES) wenn vorhanden, sonst Suche über `Message-ID`/`References`/`In-Reply-To`-Header; bezieht Inbox, Spam und Gesendet ein.
- Suchen/Filtern laufen serverseitig per IMAP SEARCH; clientseitig nur das, was SEARCH nicht kann.

### Überwachte Ordner

- Konfigurierbar, Default: Inbox **und Spam/Junk** – Registrierungsmails landen oft im Spam, `wait` darf sie nicht verpassen. Ausgaben kennzeichnen Mails aus dem Spam-Ordner. Ordnernamen per SPECIAL-USE (`\Junk`, `\Sent`) ermitteln, Config kann überschreiben. *Call von Claude.*

### Spam-/Rauschfilter

- Standardmäßig zeigen `inbox`, `watch` und `wait` nur Mails an **aktive Identitäten** (aus dem Identitäten-Ordner). `--all` zeigt alles (auch an unbekannte Adressen).
- Zuordnung über die Empfängeradressen (To/Cc, ggf. Delivered-To/X-Original-To, falls der Provider sie setzt).

### Konfiguration / Secrets

- Config-Datei unter `~/.config/ki-mailer/` mit IMAP/SMTP-Host, Port, User, Domain(s), optional Ordnernamen, Limits, reservierte Localparts.
- Passwort per Umgebungsvariable oder in der Config (Datei mit restriktiven Rechten). Passwörter erscheinen nie in Ausgaben/Fehlermeldungen.

### Senden

- Absender muss eine aktive Identität sein (sonst Fehler).
- `--reply-to <id>` setzt `In-Reply-To`/`References` und übernimmt Betreff mit `Re:`, Empfänger default = ursprünglicher Absender.
- Gesendete Mail wird per IMAP APPEND in den Gesendet-Ordner gelegt (Pflicht, da Sendelimit und Threads darauf beruhen). Per Config abschaltbar für Provider, die per SMTP gesendete Mails selbst ablegen (sonst Duplikate). Default: an.
- **Hartes Sendelimit** pro Identität pro Stunde (konfigurierbar; Default 20/h, angelehnt an openagentemail), optional zusätzlich global. Zählung über den Gesendet-Ordner, gilt damit über alle Rechner/Agenten. Bei Überschreitung Fehler mit Hinweis.
- Keine Einschränkung, an wen geschrieben werden darf (Erstkontakte erlaubt). *Call von Claude, vom User nicht explizit entschieden – änderbar.*
- Plaintext als Standard.

### OTP-/Link-Erkennung

- Jede ausgegebene Mail enthält `codes[]` und `links[]` (Typ: verification / reset / magic / unsubscribe / other).
- Heuristisch: Codes (typisch 4–8 Zeichen, Ziffern oder alphanumerisch) in der Nähe von Schlüsselwörtern (code, verification, OTP, Bestätigung, …), auch wenn sie in HTML über Tags verteilt sind; Links nach URL- und Linktext-Mustern (verify, confirm, activate, reset, magic, token, …). Unsubscribe-Links separat kennzeichnen.
- Ziel ist "gut genug für gängige Dienste"; der Agent kann im Zweifel immer den Volltext lesen.
- Wird bei jedem Abruf neu berechnet (kein Cache).

### Ausgabe für den Agenten

- Body wird als Text ausgegeben (HTML → Text konvertiert), zitierte Vorgängertexte sinnvoll gekürzt bzw. kenntlich, damit der Kontext klein bleibt; Volltext auf Wunsch.
- Listen (`inbox`) holen nur Envelope/Struktur, nicht ganze Mails (Effizienz).
- Anhänge werden nur aufgelistet (Name, Typ, Größe) und erst mit `attachment save` geladen.

### Claude-Code-Skill

- `SKILL.md`, die erklärt: wann das Tool zu nutzen ist, Registrierungs-Ablauf (Identität anlegen → Formular ausfüllen → `wait` → Code/Link nutzen), Antworten im Thread, `watch` im Hintergrund, Regeln (Identität pro Dienst/Kontakt mit sinnvollem Zweck, Limits respektieren, keine Zugangsdaten preisgeben, andere Agenten können parallel im selben Postfach arbeiten).
- Hinweis zur Freigabe in Claude Code (`Bash(ki-mailer:*)` als erlaubte Berechtigung).

## Dem Builder überlassen

- Konkrete Bibliothekswahl für CLI-Parsing, HTML→Text, Build/Bundling.
- Format der Config-Datei und der Identitäten-Mails.
- Genaues Format der Nachrichten-IDs.
- Genaue Heuristiken der OTP-/Link-Erkennung und deren Testfälle.
- Umgang mit fehlenden Server-Fähigkeiten (THREAD, eigene Keywords, SPECIAL-USE, IDLE) über Fallbacks; `config check` zeigt an, was verfügbar ist.
- Installation/Distribution (z. B. global via pnpm) und wie der Skill installiert wird.
- Projektstruktur und Teststrategie (Tests gegen einen lokalen Test-Mailserver, z. B. per Docker, sind wünschenswert).
