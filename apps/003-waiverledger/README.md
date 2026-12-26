# WaiverLedger — Security Exception Register

App #003 of the SaaS 200 campaign (idea N132, Tier A). A downloadable,
local-first register for security exceptions/waivers on Windows and Android:
every exception stamped, dated, risk-scored, and governance-linted.

**Honesty label:** WaiverLedger *documents decisions*. It does not decide
risk acceptance, verify approver identity, or give compliance advice. A clean
lint means "no configured rules triggered" — never "compliant", "audit-ready",
or "acceptable risk". Approval recorded here is a record, not an e-signature.

## Who it is for

Security/GRC owners, IT leads, and auditors who keep exceptions in
spreadsheets that quietly expire, self-approve, and renew forever.

## Download & install

**Direct downloads (v0.1.0, no sign-in needed):**

- **Android:** [app-debug.apk](https://github.com/Adventureronline/SaaS-Apps/releases/download/waiverledger-v0.1.0/app-debug.apk)
- **Windows:** [WaiverLedger_0.1.0_x64-setup.exe](https://github.com/Adventureronline/SaaS-Apps/releases/download/waiverledger-v0.1.0/WaiverLedger_0.1.0_x64-setup.exe)
  (or the [MSI](https://github.com/Adventureronline/SaaS-Apps/releases/download/waiverledger-v0.1.0/WaiverLedger_0.1.0_x64_en-US.msi))

Release page: https://github.com/Adventureronline/SaaS-Apps/releases/tag/waiverledger-v0.1.0
Installers are unsigned (free-only campaign): Windows SmartScreen
(*More info → Run anyway*) and Android "install unknown apps" warnings are expected.

## Features

- **Register ledger:** policy/control ref, asset/scope, reason, risk owner,
  requester, approver, granted/expiry dates with exact countdown, compensating
  controls, status, renewal links, evidence links, append-only history.
  Expired status is *computed from dates*, so an approved-but-lapsed waiver
  shows EXPIRED even if nobody updated it.
- **5×5 risk matrix:** inherent and residual (likelihood × impact) scoring,
  open exceptions plotted by residual risk.
- **Governance lint (the differentiator):** expired-but-open, expiring ≤30d,
  missing approver/owner/expiry, approver = requester (four-eyes),
  approver = risk owner (hidden self-approval), approval-authority check for
  high residual risk, missing/vague/unproven compensating controls,
  implausible scoring (residual > inherent, or drops with no controls),
  unbounded scope, duplicate/overlap, repeated renewals and >12-month
  cumulative age, term beyond risk-tier maximum, renewal-after-lapse gaps,
  future-dated grants, stale basis, material edit after approval.
  Review agenda ordered by severity with a decision checklist.
- **Approval flow:** approve / reject / renew / revoke / withdraw / remediate,
  each recorded with actor + date in append-only history. Renewal creates a
  linked pending record; a pending renewal never extends the old expiry.
- **Import real registers:** CSV or Markdown pipe tables with tolerant column
  mapping and dry-run preview + dedupe. Imported approvals are recorded as
  **not verified**; missing fields stay missing and get flagged.
- **Export:** CSV (formula-injection neutralized), JSON backup/restore,
  printable audit dossier per exception or full register.
- **Alerts:** 30/14/7/1-day expiry notifications (Android local notifications,
  web fallback). Local-first, no login, no network calls.

## Design

Audit dossier / stamp ledger: ink-black on off-white, signal-red rotated
APPROVED/EXPIRED/PENDING stamps with stamp-in animation, serif display +
mono tabular data, ruled ledger rows, 5×5 matrix as signature element.
Reduced-motion respected. Distinct from RenewWatch and VersionDusk.

## Honest limits

- No identity verification: anyone with the unlocked device can edit records
  and type any approver name. History timestamps are system UTC.
- Lint rules are heuristics (e.g. approval-authority title check) — prompts
  for human review, not verdicts. No auto-approve/renew/score.
- Dates in `dd/mm/yyyy` import format are assumed day-first.
- Data lives on-device; use JSON backup to move between PC and phone.

## Develop

```bash
npm install
npm test        # vitest: risk, lint rules, import parsing, renewal chains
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
(`.github/workflows/build-waiverledger.yml`) building the APK + NSIS/MSI
installers attached to GitHub Releases. Local-first: records persist in
on-device local storage, JSON backup/restore moves data PC ↔ phone, no
account and no app server.

```text
src/App.tsx (Register / Risk Matrix / Review Agenda / Dossier)
  -> src/lib.ts   5x5 inherent/residual risk, governance lint rules,
                  approval/renewal state machine, CSV/Markdown import
  -> local storage (append-only history) + Capacitor local notifications
```

**Live sources: none, by design.** WaiverLedger makes no network calls —
exceptions, approvers and evidence links never leave the device. Imported
registers arrive as CSV/Markdown files the user supplies; exports are
formula-injection-neutralized CSV, JSON backup and printable dossiers.
