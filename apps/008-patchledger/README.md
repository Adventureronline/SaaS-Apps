# FleetPatch — Patch Compliance Dashboard

App #008 of the SaaS 200 campaign (N134). Downloadable Windows + Android app,
local-first, no login. **Renamed from PatchLedger to FleetPatch in v0.2.0**
(the old name collided with the campaign's other "Ledger" apps); on-device
data under the old storage key migrates automatically on first load, and
PatchLedger-era JSON backups still restore.

**Simple version:** 300 machines — are they patched within policy? Which are
late, reboot-pending, or never checked in? When an auditor asks "what percent
compliant?", FleetPatch answers with the working shown.

Distinct from RemedyQueue (#005, CVE findings): this is fleet patch posture by
device and OS build against policy windows.

## ⬇ Download

Latest published release is still the pre-rename **v0.1.0** (installers carry
the PatchLedger name; the FleetPatch v0.3.0 source in this folder is not yet
released):

- Android: [app-debug.apk](https://github.com/Adventureronline/SaaS-Apps/releases/download/patchledger-v0.3.0/app-debug.apk)
- Windows: [PatchLedger_0.3.0_x64-setup.exe](https://github.com/Adventureronline/SaaS-Apps/releases/download/patchledger-v0.3.0/PatchLedger_0.3.0_x64-setup.exe)
  · [MSI](https://github.com/Adventureronline/SaaS-Apps/releases/download/patchledger-v0.3.0/PatchLedger_0.3.0_x64_en-US.msi)

Unsigned installers (free-only): Windows SmartScreen *More info → Run anyway*,
Android *Install anyway*.

## What it does

- **Compliance engine** — every device is explicitly compliant, due-soon,
  at-risk, overdue, reboot-pending, stale (no check-in), OS end-of-life,
  exempt, or unknown, with a plain-English "why" per device. **Pending
  updates move the verdict** (v0.3.0): 1–3 pending with no high/critical =
  due-soon; 4+ pending or any high-severity pending = **at-risk** (not
  counted within policy); 10+ pending, any critical pending, or 3+ high =
  overdue/noncompliant — a machine patched yesterday with 12 updates
  pending is not compliant. Thresholds are configurable in Waves. Unknown
  pending count grades **unknown**, never compliant (negative/garbage
  counts import as unknown, not 0); a known backlog grades even when the
  last-patch date is missing. Missing data is unknown,
  never assumed compliant; stale/unknown stay in the denominator; exempt is
  separate and excluded from eligible; reboot-pending past grace and EOL OS
  are not compliant. A device whose OS lifecycle was never checked, whose
  version matches no known cycle, or whose cached lifecycle data is over
  30 days old grades **unknown**, not compliant — end-of-life must be ruled
  out, and the check runs automatically when the cache is missing/stale.
  Future patch/check-in dates grade unknown (data error). An empty or
  all-exempt fleet shows "—", never a flattering 100%.
- **Policy** — critical patches 7d, standard security 14d, routine 30d,
  reboot grace 3d, stale after 14d without check-in (all configurable).
  Headline % within policy = (compliant + due-soon) / eligible, with the
  due-soon count, exempt count and total shown next to it; also by OS,
  department, ring.
- **Live OS lifecycle** — endoflife.date lookup for Windows, Windows Server,
  macOS, Ubuntu, Android, iOS/iPadOS and Debian cycles, audited live
  2026-12-26 against the then-current versions (Windows 11 26H2 EOL
  2028-10-10, 24H2 workstation 2026-10-13 vs Enterprise 2027-10-12 vs LTSC
  2029-10-09, Windows 10 22H2 EOL 2025-10-14, macOS 27/26 supported, macOS 14
  EOL 2026-09-14, Ubuntu 26.04 EOL 2031-05-29, Android 17, iOS 27; proof in
  `docs/live-os-proof.txt`, re-runnable via `node scripts/os-proof.mjs`).
  Edition text, build-only exports ("10.0.26100"), codenames and Android API
  levels all map; unmatched versions stay EOL-unknown, never guessed.
- **Import presets** — header signatures auto-detect **Microsoft Intune**
  device compliance (DeviceName, PrimaryUserUPN, Compliance, OSVersion,
  LastCheckIn), **Jamf Pro** inventory (ComputerName, Username,
  OperatingSystemVersion, LastInventoryUpdate, AvailableSoftwareUpdates)
  and **WSUS** computer status (ComputerName, NeededCount + FailedCount =
  pending, LastStatusReport, PendingReboot), plus generic/Kandji/
  spreadsheet CSV; optional PendingCritical/PendingHigh severity columns.
  Every record carries provenance (source system + checked-at), shown on
  the card, in exports and in the auditor report. Re-importing the same
  file updates in place — never double-counts.
- **Import** — device CSV from Intune/Jamf/WSUS/spreadsheet, tolerant headers,
  comma/semicolon/tab delimiters, BOM-safe, preview-before-apply, dedupe by
  hostname + serial. Versions folded into the OS column ("Windows 11 24H2")
  are recovered, placeholder serials (N/A, unknown) are cleared, invalid
  calendar dates are rejected, and blank fields in an update keep the
  existing value instead of wiping it. Import timestamp/source recorded; a
  dated compliance snapshot (with the policy at that moment) is stored
  automatically on every import and manually on demand; the trend line
  plots real snapshots only — sample and empty-fleet snapshots are kept,
  labelled, and excluded (empty fleet % is "—", never 0/100).
- **Waves** — pilot/broad/critical rings, wave dates, freeze windows
  (chasing pauses, counting doesn't).
- **Outputs** — chase list CSV sorted worst-first plus a **per-owner chase
  list** (CSV and plain text, grouped by owner with device + reason, for
  pasting into a ticket/email), all formula-injection neutralized incl.
  leading-space tricks; printable auditor report stating policy snapshot +
  data source + denominator rules; JSON backup/restore (whitelisted fields
  only — injected keys/secrets in a backup file are dropped on restore;
  devices, policy, snapshots and provenance round-trip, duplicates
  collapse); overdue/at-risk alerts (Android local notifications).
- **Onboarding + samples** — empty state walks through import → policy →
  chase/prove; the sample fleet is 18 fictional machines (realistic owners,
  locations, serials; current OS cycles plus genuinely EOL ones) with all
  dates relative to today, so its state mix is identical whenever loaded.
  Samples never mix with real data: the first real import or added device
  auto-clears them, and if a restored backup contains both, samples are
  excluded from every total, score, trend and export (sample-only exports
  carry a SAMPLE label).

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
(`.github/workflows/build-patchledger.yml` — workflow file rename pending outside this folder) building the APK + NSIS/MSI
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
  -> local storage `fleetpatch-v1` (legacy `patchledger-v0.3.0` migrated once)
     + Capacitor local notifications (Android); Android/Tauri identity
     `com.adventurer.fleetpatch`, Rust lib `fleetpatch_lib`
```

FleetPatch grades imported/manual fleet data only — no agent, no vendor
API, no patch installation — and the printable auditor report states the
policy snapshot and data source behind every percentage.
Proof: `docs/live-os-proof.txt`.
