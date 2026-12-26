# RemedyQueue — Vulnerability Remediation Tracker

App #005 of the SaaS 200 campaign (idea O39). Downloadable Windows + Android
app, local-first, no login.

**Simple version:** the scanner finds 500 holes — which do we fix first, who
owns each, and are we past deadline? A critical, known-exploited CVE on an
internet server due in days outranks a low finding on a test laptop, and
RemedyQueue shows exactly why.

## ⬇ Download

- Android: [app-debug.apk](https://github.com/Adventureronline/SaaS-Apps/releases/download/remedyqueue-v0.1.1/app-debug.apk)
- Windows: [RemedyQueue_0.1.1_x64-setup.exe](https://github.com/Adventureronline/SaaS-Apps/releases/download/remedyqueue-v0.1.1/RemedyQueue_0.1.1_x64-setup.exe) · [MSI](https://github.com/Adventureronline/SaaS-Apps/releases/download/remedyqueue-v0.1.1/RemedyQueue_0.1.1_x64_en-US.msi)
- Release page: https://github.com/Adventureronline/SaaS-Apps/releases/tag/remedyqueue-v0.1.1

Unsigned installers (free-only): Windows SmartScreen *More info → Run anyway*,
Android *Install anyway*.

## What it does

- **Priority queue** — transparent 100-point heuristic: CVSS band (25) + EPSS
  exploit probability (20) + CISA KEV known-exploited (25) + exposure (15) +
  asset importance (15). Bands P1 (75+) / P2 / P3 / P4; KEV is always P1,
  internet-facing critical is at least P2. Every card shows the breakdown and
  "why urgent". Missing CVSS/EPSS is shown as unknown, never scored as zero risk.
- **Live CVE lookup (real input, no key)** — paste a CVE ID: NVD summary + CVSS
  (all CVEs; v3.1/v4/v3.0, Primary preferred) first, OSV.dev fills gaps for
  open-source packages, FIRST EPSS probability/percentile, CISA KEV status via
  the cisagov GitHub mirror (catalog date shown, cached on-device, manual JSON
  import fallback). Results cached 24h; NVD no-key rate limit (5/30s) surfaced
  honestly. Proof: `docs/live-cve-proof.txt` (`node scripts/cve-proof.mjs`) —
  CVE-2026-138442 CVSS 10.0 CRITICAL + KEV due 2026-12-25, CVE-2026-146868
  9.9 + KEV, CVE-2026-152070/-152079 8.8 + KEV, CVE-2021-44228 10.0, EPSS
  99.999%, KEV-listed. (v0.1.1 fix: v0.1.0 used OSV only, which has no record
  for non-open-source CVEs.)
- **SLA clock** — due dates from discovery: Critical 7d, High 14d, Medium 30d,
  Low 90d, KEV target 3d (configurable; recommended defaults, not compliance).
  Overdue flags, aging buckets, SLA compliance %, owner workload, kanban board.
- **Scanner CSV import** — auto column mapping, dry-run preview, dedupe on
  CVE+asset preserving history. CSV export (formula-injection neutralized),
  JSON backup/restore, printable report (overdue first).
- **Alerts** — due/overdue Android local notifications + web fallback.
- Opt-in labelled samples; empty state starts from lookup/import.

## Honest limits

- RemedyQueue tracks remediation; it does **not** scan anything.
- CISA's KEV feed sends no CORS header, so in-app fetch may be blocked —
  import the KEV catalog JSON in the Lookup screen instead; KEV status is
  shown as *unknown* until checked, never guessed.
- Priority score is an explainable heuristic, not a risk verdict. SLA
  defaults are recommendations, not a compliance standard.
- Data stays on-device; JSON backup moves PC ↔ phone. CVE lookups send only
  the CVE ID to OSV.dev / FIRST / CISA.

## Develop

React + TypeScript + Vite, Capacitor (Android), Tauri (Windows).
`npm test` (14 vitest tests) · `npm run build` · icons `node scripts/make-icons.mjs`.
Installers are built by `.github/workflows/build-remedyqueue.yml` on tag
`remedyqueue-v*`.

## Stack
React + TypeScript + Vite · Capacitor (Android) · Tauri/Rust (Windows) ·
**SQL layer:** `db/schema.sqlite.sql` + `db/schema.postgres.sql` +
`db/queries.sql` (priority queue, SLA overdue, owner workload, compliance %,
aging) · **Python loader:** `tools/load_csv.py` imports scanner CSV into
SQLite (dedupe CVE+asset), `tools/test_load_csv.py` pytest.
