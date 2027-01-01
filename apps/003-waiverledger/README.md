# WaiverDesk — Security Exception Register

> **Renamed 2026-12-26: WaiverDesk, formerly WaiverLedger.** Display name
> only — your existing register, backups and installed app carry over
> unchanged (see "Rename: what changed, what deliberately did not" below).
> The folder name and the v0.1.0 release tag keep the old name as history.

App #003 of the SaaS 200 campaign (idea N132, Tier A). A downloadable,
local-first register for security exceptions/waivers on Windows and Android:
every exception stamped, dated, risk-scored, and governance-linted.

**Honesty label:** WaiverDesk *documents decisions*. It does not decide
risk acceptance, verify approver identity, or give compliance advice. A clean
lint means "no configured rules triggered" — never "compliant", "audit-ready",
nor "acceptable risk". Approval recorded here is a record, not an e-signature.
**Live sources are user-initiated only (v0.3.0):** pressing an evidence-link
check sends that URL a HEAD/GET; pressing the CISA KEV check fetches the
public KEV feed (cached 24h on-device, no register data sent). Nothing is
fetched in the background, a reachable link or a KEV non-match never
approves a waiver, and a failed check reads **unknown** — never a pass.
Unknown risk likewise reads unknown, never low or zero.

## Who it is for

Security/GRC owners, IT leads, and auditors who keep exceptions in
spreadsheets that quietly expire, self-approve, and renew forever.

## Start here (2 minutes)

1. **Load the labelled samples** (or import your register). Ten fictional
   SAMPLE records with dates relative to today: one expired-but-open, one
   self-approved and expiring, one healthy, one pending without an approver,
   one high-residual authority check, a twice-renewed chain, an incomplete
   draft, and a remediated closure. Samples are excluded from totals and
   the overdue digest, labelled in CSV export, and purge automatically on
   your first real import/add (or clear them in Vault).
2. **Open Review.** The governance lint lists every flag by severity with a
   decision checklist — that agenda is the product.
3. **Record each decision** (approve / renew / revoke / remediate) with your
   name as actor; history is append-only.

## Download & install

**Direct downloads (v0.1.0, published under the former WaiverLedger name,
no sign-in needed):**

- **Android:** [app-debug.apk](https://github.com/Adventureronline/SaaS-Apps/releases/download/waiverledger-v0.3.0/app-debug.apk)
- **Windows:** [WaiverLedger_0.3.0_x64-setup.exe](https://github.com/Adventureronline/SaaS-Apps/releases/download/waiverledger-v0.3.0/WaiverLedger_0.3.0_x64-setup.exe)
  (or the [MSI](https://github.com/Adventureronline/SaaS-Apps/releases/download/waiverledger-v0.3.0/WaiverLedger_0.3.0_x64_en-US.msi))

Release page: https://github.com/Adventureronline/SaaS-Apps/releases/tag/waiverledger-v0.3.0
Installers are unsigned (free-only campaign): Windows SmartScreen
(*More info → Run anyway*) and Android "install unknown apps" warnings are expected.
**Source is now v0.3.0 (advance pass, not yet released)** — the download
links above remain the last published release (historic tag
`waiverledger-v0.3.0`) until a `waiverdesk-v0.3.0` release is cut; no
v0.3.0 installer exists yet, so no such link is shown. The next release
will carry the WaiverDesk name on the installer itself.

## Features

- **Register:** policy/control ref, asset/scope, reason, risk owner,
  requester, approver, granted/expiry dates with exact countdown from
  today, compensating controls, status, renewal links, evidence links,
  append-only history. Expired status is *computed from dates*, so an
  approved-but-lapsed waiver shows EXPIRED even if nobody updated it.
  Summary cards (open / expired-still-open / expiring ≤30d / lint flags)
  jump straight to the filtered view and count real records only;
  status counts read pending/draft past expiry as expired.
- **5×5 risk matrix:** inherent and residual (likelihood × impact) scoring,
  open exceptions plotted by residual risk.
- **Governance lint (the differentiator):** expired-but-open (including
  pending/draft past expiry), expiring ≤30d, missing approver/owner/expiry,
  approver = requester (four-eyes), approver = risk owner (hidden
  self-approval), approval-authority check for high residual risk,
  missing/vague/unproven compensating controls, implausible scoring
  (residual > inherent, or drops with no controls), unbounded scope,
  duplicate/overlap, repeated renewals and >12-month cumulative age, term
  beyond risk-tier maximum, renewal-after-lapse gaps, future-dated grants,
  stale basis, material edit after approval, incomplete records, and
  imported-but-unscored risk. Closed/rejected records are history and are
  not linted. Review agenda ordered by severity with a decision checklist.
- **Approval flow:** approve / reject / renew / revoke / withdraw / remediate,
  each recorded with actor + date in append-only history. **Renewal creates
  a linked pending record and the original stays in force until the renewal
  is approved** — a pending or rejected renewal never ends coverage, and a
  pending renewal never extends the old expiry. Approving with a four-eyes
  conflict or a past expiry date asks for explicit confirmation first.
- **Import real registers:** CSV or Markdown pipe tables with tolerant column
  mapping (BOM, `policy_ref`-style headers, quoted cells), dry-run preview,
  dedupe against the register *and* within the file. Imported approvals are
  recorded as **not verified**; missing fields stay missing and get flagged;
  rows without risk scores are flagged "Risk not scored yet" instead of
  being given invented scores. Dates: ISO, `dd/mm/yyyy`, unambiguous
  `mm/dd/yyyy` (e.g. `12/31/2026`), and `1 Dec 2026` / `Dec 1, 2026`;
  truly ambiguous slash dates are read day-first.
- **Evidence-link liveness (v0.3.0):** per-entry user-initiated HEAD
  (GET fallback) check, http/https only — `javascript:`/`data:`/`file:`
  links are stripped on save/import/export and rejected by the checker.
  Live / unreachable (404/410) / unknown (network, CORS, 401/403/5xx)
  are labelled with check time; a reachable link never auto-approves.
- **CISA KEV check (v0.3.0):** user-initiated fetch of
  `https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json`
  (24h on-device cache, force-refresh available), matched against CVE ids
  in waiver records (explicit CVE field or mentioned in text). A match
  reopens/flags the waiver for re-approval with source + checked-at in
  history and lint; closed records are flagged, not resurrected. Fetch
  failure = **unknown** (labelled, waivers unchanged), never "not in KEV".
- **Overdue digest (v0.3.0):** Markdown/CSV escalation export of
  expired/overdue open approvals (pending/draft past expiry included),
  most-overdue first, samples excluded, cells escaped, secrets redacted.
- **Unknown risk (v0.3.0):** missing/invalid risk inputs read unknown
  everywhere (register, matrix unknown tray, lint, exports blank) —
  never clamped to the lowest score or shown as 0.
- **Export:** CSV (formula-injection neutralized, secrets redacted,
  SAMPLE rows labelled, round-trips back through import including risk
  scores, CVE ids and evidence links; re-import dedupes by id and by
  content fingerprint), JSON backup/restore (pre-rename WaiverLedger
  backups restore fine; samples in a backup with real records purge),
  printable audit dossier per exception or full register (only
  http/https evidence becomes a link, secrets redacted).
- **Alerts:** 30/14/7/1-day expiry notifications in the **Android app**
  (local notifications, re-synced whenever the register changes, cancelled
  when switched off; samples never alert). Browsers and the Windows build
  cannot schedule background alerts and say so instead of pretending.
  Local-first, no login; network only on the user-pressed evidence/KEV checks.

## Design

Audit dossier / stamp desk: ink-black on off-white, signal-red rotated
APPROVED/EXPIRED/PENDING stamps with stamp-in animation, serif display +
mono tabular data, ruled register rows, 5×5 matrix as signature element,
summary cards and a three-step start strip for first run. Reduced-motion
respected. Distinct from RenewWatch and VersionDusk.
Screenshots: `docs/screenshots/waiverdesk-desktop.png` and
`docs/screenshots/waiverdesk-mobile.png` (sample register, relative dates).

## Rename: what changed, what deliberately did not

Changed (display identity): app title/header, Android app name, Windows
product name + window title, npm/Cargo package names (`waiverdesk`),
export file names (`waiverdesk-register.csv`, `waiverdesk-backup.json`),
backup `app` field (`WaiverDesk`; old `WaiverLedger` backups still restore).

Kept on purpose, because changing them would break updates or orphan data:

| Identifier | Value | Why kept |
|---|---|---|
| Folder | `apps/003-waiverledger` | History; renaming churns every link |
| Release tag / v0.1.0 assets | `waiverledger-v0.3.0` | Published history |
| Android `applicationId` / Capacitor `appId` | `com.adventurer.waiverledger` | New id = different app, data orphaned |
| Tauri `identifier` | `com.adventurer.waiverledger` | Same: upgrade-in-place + app data dir |
| On-device storage keys | `waiverledger.items.v1`, `waiverledger.settings.v1` | Existing register must survive the rename |
| CI workflow file | `.github/workflows/build-waiverledger.yml` | Root-owned; still builds this folder |

One visible consequence: the next Windows installer will be named
`WaiverDesk_…-setup.exe` and install as WaiverDesk; because the Tauri
identifier is unchanged it upgrades the same app and keeps its data.

## Honest limits

- No identity verification: anyone with the unlocked device can edit records
  and type any approver name. History timestamps are system UTC;
  granted/expiry dates are local calendar dates as entered, and "expires
  today" follows the device's local day.
- Lint rules are heuristics (e.g. approval-authority title check) — prompts
  for human review, not verdicts. No auto-approve/renew/score.
- Ambiguous slash dates in import are assumed day-first (`01/12/2026` =
  1 Dec); unambiguous ones are detected either way.
- Expiry alerts exist only in the Android app; nothing runs in the
  background on Windows/web.
- Data lives on-device (local storage); if the device refuses to save, the
  app warns and tells you to export. Use JSON backup to move PC ↔ phone.
- Live checks are manual and point-in-time: evidence liveness and KEV
  status are only as fresh as your last pressed check (KEV cache 24h,
  labelled with source + checked-at). CORS can make a live evidence link
  read unknown in some builds — that is labelled unknown, not a pass.
  If a control, policy or approver changes in the real world, the
  register only knows when you record it or re-run a check.

## Develop

```bash
npm install
npm test        # vitest: risk/unknown, lint, import/dedupe, renewal, samples,
                # evidence liveness, overdue digest, KEV flag/inverse/failure
npm run build   # tsc + vite
node scripts/make-icons.mjs
npx cap sync android
npx tauri build # Windows installer (on Windows / CI)
```

## Stack & architecture

**Stack:** React 19 + TypeScript + Vite (shared UI/domain code in `src/`,
pure logic in `src/lib.ts` with Vitest tests in `src/lib.test.ts`) ·
Capacitor 7 (Android shell + local notifications) · Tauri 2 / Rust
(Windows shell, `src-tauri/`) · GitHub Actions CI/CD
(`.github/workflows/build-waiverledger.yml`, filename kept from before the
rename) building the APK + NSIS/MSI installers attached to GitHub Releases.
Local-first: records persist in on-device local storage, JSON backup/restore
moves data PC ↔ phone, no account and no app server.

```text
src/App.tsx (Register / Risk Matrix / Review Agenda / Import / Vault)
  -> src/lib.ts   5x5 inherent/residual risk, governance lint rules,
                  approval/renewal state machine, CSV/Markdown import,
                  record sanitizing, labelled relative-date samples
  -> local storage (append-only history) + Capacitor local notifications
```

**Live sources (user-initiated only):** evidence-link HEAD/GET liveness
and the CISA KEV feed
(`https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json`,
24h cache in local storage, failure = unknown). No background fetching,
no register data sent to CISA. Imported registers arrive as CSV/Markdown
files the user supplies; exports are secret-redacted,
formula-injection-neutralized CSV, overdue-digest Markdown/CSV, JSON
backup (private restore file, round-trips) and printable dossiers.
