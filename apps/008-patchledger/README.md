# PatchLedger — Patch Compliance Dashboard

App #008 of the SaaS 200 campaign (N134). Downloadable Windows + Android app,
local-first, no login.

**Simple version:** 300 machines — are they patched within policy? Which are
late, reboot-pending, or never checked in? When an auditor asks "what percent
compliant?", PatchLedger answers with the working shown.

Distinct from RemedyQueue (#005, CVE findings): this is fleet patch posture by
device and OS build against policy windows.

## ⬇ Download

- Android: [app-debug.apk](https://github.com/Adventureronline/SaaS-Apps/releases/download/patchledger-v0.1.0/app-debug.apk)
- Windows: [PatchLedger_0.1.0_x64-setup.exe](https://github.com/Adventureronline/SaaS-Apps/releases/download/patchledger-v0.1.0/PatchLedger_0.1.0_x64-setup.exe)
  · [MSI](https://github.com/Adventureronline/SaaS-Apps/releases/download/patchledger-v0.1.0/PatchLedger_0.1.0_x64_en-US.msi)

Unsigned installers (free-only): Windows SmartScreen *More info → Run anyway*,
Android *Install anyway*.

## What it does

- **Compliance engine** — every device is explicitly compliant, due-soon,
  overdue, reboot-pending, stale (no check-in), OS end-of-life, exempt, or
  unknown, with a plain-English "why" per device. Missing data is unknown,
  never assumed compliant; stale/unknown stay in the denominator; exempt is
  separate and excluded from eligible; reboot-pending past grace and EOL OS
  are not compliant.
- **Policy** — critical patches 7d, standard security 14d, routine 30d,
  reboot grace 3d, stale after 14d without check-in (all configurable).
  Headline % compliant = compliant / eligible, also by OS, department, ring.
- **Live OS lifecycle** — endoflife.date lookup for Windows/macOS/Ubuntu/
  Android/iOS cycles (e.g. Windows 10 22H2 EOL 2025-10-14, Ubuntu 24.04 EOL
  2029-05-31, checked 2026-12-25, see `docs/live-os-proof.txt`). Unmatched
  versions stay EOL-unknown, never guessed.
- **Import** — device CSV from Intune/Jamf/spreadsheet, tolerant headers,
  preview-before-apply, dedupe by hostname + serial. Import timestamp/source
  recorded; a compliance snapshot (with the policy at that moment) is stored
  on import and on demand for trend.
- **Waves** — pilot/broad/critical rings, wave dates, freeze windows
  (chasing pauses, counting doesn't).
- **Outputs** — chase list CSV per owner (formula-injection neutralized),
  printable auditor report stating policy snapshot + data source, JSON
  backup/restore, overdue alerts (Android local notifications).

## Honest limits

- Grades imported/manual data only — no agent, no vendor API, cannot verify a
  machine itself or install patches. Reports state this.
- Last check-in and last patch are distinct fields; stale data is flagged,
  not trusted.
- Dates like 20/12/2026 in CSV are read day-first.
- Single-device local storage; move data PC ↔ phone via JSON backup.

## Develop

React + TypeScript + Vite, Capacitor (Android), Tauri (Windows).
`npm test` (vitest), `npm run build`, `node scripts/os-proof.mjs` re-checks
the live lifecycle source.

## Stack & architecture

**Stack:** React 19 + TypeScript + Vite (shared UI/domain code in `src/`,
pure logic in `src/lib.ts` with Vitest tests in `src/lib.test.ts`) ·
Capacitor 7 (Android shell + local notifications) · Tauri 2 / Rust
(Windows shell, `src-tauri/`) · GitHub Actions CI/CD
(`.github/workflows/build-patchledger.yml`) building the APK + NSIS/MSI
installers attached to GitHub Releases. Local-first: records persist in
on-device local storage, JSON backup/restore moves data PC ↔ phone, no
account and no app server.

```text
src/App.tsx (Flight Line board / Fleet / Waves / Import / Vault)
  -> src/lib.ts   compliance state machine (compliant / due-soon /
                  overdue / reboot-pending / stale / EOL / exempt /
                  unknown), policy windows, aging, snapshot trend,
                  Intune/Jamf-style CSV import dedupe
  -> live lookup  endoflife.date API (public, CORS-open, no key) for
                  Windows/macOS/Ubuntu/Android/iOS support cycles;
                  unmatched versions stay EOL-unknown
  -> local storage (devices + policy snapshots) + Capacitor local
     notifications (Android)
```

PatchLedger grades imported/manual fleet data only — no agent, no vendor
API, no patch installation — and the printable auditor report states the
policy snapshot and data source behind every percentage.
Proof: `docs/live-os-proof.txt`.
