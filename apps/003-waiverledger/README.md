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
**There is no live data source, by design:** exceptions, approvers and
evidence links never leave the device, so there is nothing to look up. The
"real" part is the core logic — expiry countdowns computed from today's
date and lint rules checked against real governance failure modes.

## Who it is for

Security/GRC owners, IT leads, and auditors who keep exceptions in
spreadsheets that quietly expire, self-approve, and renew forever.

## Start here (2 minutes)

1. **Load the labelled samples** (or import your register). Ten fictional
   SAMPLE records with dates relative to today: one expired-but-open, one
   self-approved and expiring, one healthy, one pending without an approver,
   one high-residual authority check, a twice-renewed chain, an incomplete
   draft, and a remediated closure. Clear them in Vault before real use.
2. **Open Review.** The governance lint lists every flag by severity with a
   decision checklist — that agenda is the product.
3. **Record each decision** (approve / renew / revoke / remediate) with your
   name as actor; history is append-only.

## Download & install

**Direct downloads (v0.1.0, published under the former WaiverLedger name,
no sign-in needed):**

- **Android:** [app-debug.apk](https://github.com/Adventureronline/SaaS-Apps/releases/download/waiverledger-v0.1.0/app-debug.apk)
- **Windows:** [WaiverLedger_0.1.0_x64-setup.exe](https://github.com/Adventureronline/SaaS-Apps/releases/download/waiverledger-v0.1.0/WaiverLedger_0.1.0_x64-setup.exe)
  (or the [MSI](https://github.com/Adventureronline/SaaS-Apps/releases/download/waiverledger-v0.1.0/WaiverLedger_0.1.0_x64_en-US.msi))

Release page: https://github.com/Adventureronline/SaaS-Apps/releases/tag/waiverledger-v0.1.0
Installers are unsigned (free-only campaign): Windows SmartScreen
(*More info → Run anyway*) and Android "install unknown apps" warnings are expected.
The rename and the fixes below are in source; the next release will carry
the WaiverDesk name on the installer itself.

## Features

- **Register:** policy/control ref, asset/scope, reason, risk owner,
  requester, approver, granted/expiry dates with exact countdown from
  today, compensating controls, status, renewal links, evidence links,
  append-only history. Expired status is *computed from dates*, so an
  approved-but-lapsed waiver shows EXPIRED even if nobody updated it.
  Summary cards (open / expired-still-open / expiring ≤30d / lint flags)
  jump straight to the filtered view.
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
- **Export:** CSV (formula-injection neutralized, round-trips back through
  import including risk scores and evidence links), JSON backup/restore
  (pre-rename WaiverLedger backups restore fine), printable audit dossier
  per exception or full register (only http/https evidence becomes a link).
- **Alerts:** 30/14/7/1-day expiry notifications in the **Android app**
  (local notifications, re-synced whenever the register changes, cancelled
  when switched off; samples never alert). Browsers and the Windows build
  cannot schedule background alerts and say so instead of pretending.
  Local-first, no login, no network calls.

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
| Release tag / v0.1.0 assets | `waiverledger-v0.1.0` | Published history |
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
- No live source and no network calls: if a control, policy or approver
  changes in the real world, the register only knows when you record it.

## Develop

```bash
npm install
npm test        # vitest: risk, lint rules, import parsing, renewal chains, samples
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

**Live sources: none, by design.** WaiverDesk makes no network calls —
exceptions, approvers and evidence links never leave the device. Imported
registers arrive as CSV/Markdown files the user supplies; exports are
formula-injection-neutralized CSV, JSON backup and printable dossiers.
