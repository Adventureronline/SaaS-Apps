# RemedyQueue — Vulnerability Remediation Tracker

App #005 of the SaaS 200 campaign (idea O39). Downloadable Windows + Android
app, local-first, no login.

**Simple version:** the scanner finds 500 holes — which do we fix first, who
owns each, and are we past deadline? A critical, known-exploited CVE on an
internet server due in days outranks a low finding on a test laptop, and
RemedyQueue shows exactly why.

**Start in 3 steps:** 1) add findings (live CVE lookup, scanner report import —
Trivy / Grype / Snyk / SARIF / CSV —
or + Finding), 2) set owner + exposure on each, 3) work the queue top-down —
P1 and overdue first. Or load the labelled SAMPLE queue (13 findings: real
well-known CVEs on fictional assets/owners, discovered dates relative to
today so overdue / due-soon / inside-SLA / closed states always read the
same; EPSS left unknown on purpose because it changes daily).

## ⬇ Download

- Android: [app-debug.apk](https://github.com/Adventureronline/SaaS-Apps/releases/download/remedyqueue-v0.3.0/app-debug.apk)
- Windows: [RemedyQueue_0.3.0_x64-setup.exe](https://github.com/Adventureronline/SaaS-Apps/releases/download/remedyqueue-v0.3.0/RemedyQueue_0.3.0_x64-setup.exe) · [MSI](https://github.com/Adventureronline/SaaS-Apps/releases/download/remedyqueue-v0.3.0/RemedyQueue_0.3.0_x64_en-US.msi)
- Release page: https://github.com/Adventureronline/SaaS-Apps/releases/tag/remedyqueue-v0.3.0

Unsigned installers (free-only): Windows SmartScreen *More info → Run anyway*,
Android *Install anyway*. Note: downloads are the v0.3.0 release; the source
in this folder may be ahead of it until the next release is cut.

## What it does

- **Priority queue** — transparent 100-point heuristic: CVSS band (25) + EPSS
  exploit probability band (20) + CISA KEV known-exploited (25) + exposure
  (15) + asset importance (15). Bands P1 (75+) / P2 / P3 / P4; KEV is always
  P1 and sorts before P2, internet-facing critical is at least P2. Every card
  shows due date, status and the score breakdown ("why urgent"). Missing
  CVSS/EPSS is shown as **unknown**, never scored or labelled as zero risk,
  and the band is floored so unknown never sinks to P4 (a scanner "critical"
  with no CVSS, or a critical CVSS with unknown EPSS, floors at P2);
  "KEV not flagged" means not checked/flagged on that finding, not proof the
  CVE is absent from KEV.
- **Live CVE lookup (real input, no key)** — paste a CVE ID: NVD summary +
  CVSS (all CVEs; v3.1/v4/v3.0, Primary preferred, exact-ID match only)
  first, OSV.dev fills gaps for open-source packages, FIRST EPSS
  probability/percentile, CISA KEV status via the cisagov GitHub mirror
  (catalog date shown, cached on-device, manual JSON import fallback).
  Malformed IDs are rejected locally before anything is sent; unknown CVEs
  show unknown CVSS/EPSS, never invented values. Results cached 24h (total
  failures are not cached); NVD no-key rate limit (5/30s) surfaced honestly.
  Proof: `docs/live-cve-proof.txt` (`node scripts/cve-proof.mjs`), checked
  2026-12-26 — current CVE-2026-138442: NVD CVSS 10.0 CRITICAL (Primary v3.1;
  v4 Secondary 9.3), EPSS 3.33%, KEV yes due 2026-12-25, OSV no record
  (non-open-source); ordinary CVE-2024-6387: 8.1 HIGH, EPSS 99.54%, not in
  KEV; classic CVE-2021-44228: 10.0, EPSS 99.999%, KEV due 2021-12-24;
  unknown CVE-9999-00000: NVD 0 results, OSV 404, EPSS empty.
- **Bulk intel refresh** — "Refresh intel for all real CVEs" re-checks every
  unique CVE on real findings (samples never refreshed, 50 per run, spaced
  for the NVD no-key rate limit, 24h cache reused, cancellable). Each updated
  finding records its intel source + checked date; a lookup that returns
  nothing leaves the finding untouched — unknown never overwrites known.
- **Risk acceptance with expiry** — accepting a risk requires a review/expiry
  date; past that date the finding automatically reopens into the queue
  (flagged on the card, board and totals), and an acceptance with no expiry
  is flagged for review instead of being silently accepted forever.
- **SLA clock** — due dates from discovery: Critical 7d, High 14d, Medium
  (and unknown CVSS) 30d, Low 90d, None 90d, KEV target 3d (configurable;
  recommended defaults, not compliance). Overdue flags, aging buckets,
  "% of open inside SLA", owner workload, kanban board (incl. false-positive
  lane), printable overdue-first report.
- **Scanner report import** — one import box auto-detects **Trivy**
  (`-f json`), **Grype** (`-o json`), **Snyk** (`--json`, single project or
  array), **SARIF**, or scanner **CSV**. Package, installed/fixed versions
  and scanner severity are kept; GHSA/Snyk IDs resolve to their CVE where
  present; SARIF `security-severity` is used as CVSS, level as severity
  fallback. Dry-run preview with skipped/warning counts (malformed entries
  counted, unsafe/non-http reference links dropped, embedded credentials
  stripped, 10,000-entry cap); dedupe on CVE/title + asset + package, so
  re-importing the same report adds nothing. A severity word alone never
  invents a precise CVSS (stays unknown until Lookup, band floored);
  invalid/future dates and out-of-range numbers are warned about, not
  silently trusted. CSV export (formula-injection neutralized, SAMPLE flag,
  package/versions, risk-acceptance expiry and intel provenance included),
  JSON backup/restore (whitelist-validated, secrets in a backup file never
  enter the app, round-trip tested, confirm before replace).
- **Alerts** — "Notify me now" for due/overdue ≤7d: Android local
  notifications + web fallback. It is a nudge about a minute later, not a
  due-date alarm.
- Opt-in labelled samples with a visible SAMPLE banner; samples are excluded
  from every total (queue stats, board counts, SLA % — unknown, never 100%,
  when there are no real findings), labelled in exports/print, and clear
  automatically on your first real import, add or bulk refresh. Empty state
  is the 3-step start above. Findings are editable in place (tap a card).

## Honest limits

- RemedyQueue tracks remediation; it does **not** scan anything.
- KEV status is only as fresh as the cached catalog (date shown in Lookup);
  if the mirror is unreachable and no catalog is cached/imported, KEV shows
  *unknown*, never guessed.
- Priority score is an explainable heuristic, not a risk verdict. SLA
  defaults are recommendations, not a compliance standard.
- Data stays on-device; JSON backup moves PC ↔ phone. CVE lookups send only
  the CVE ID to NVD / OSV.dev / FIRST and fetch the KEV catalog mirror;
  asset names, owners and notes never leave the device.
- Sample EPSS/CVSS are a labelled snapshot for demo; run Lookup for current
  intel before acting on any real finding.

## Develop

React + TypeScript + Vite, Capacitor (Android), Tauri (Windows).
`npm test` (46 vitest tests) · `npm run build` · icons `node scripts/make-icons.mjs`.
Python: `python -m pytest tools/test_load_csv.py` (3 tests).
Installers are built by `.github/workflows/build-remedyqueue.yml` on tag
`remedyqueue-v*`.

## Stack
React + TypeScript + Vite · Capacitor (Android) · Tauri/Rust (Windows) ·
**SQL layer:** `db/schema.sqlite.sql` + `db/schema.postgres.sql` +
`db/queries.sql` / `db/queries.postgres.sql` (priority queue mirroring the
app formula, SLA overdue, owner workload, compliance %, aging) ·
**Python loader:** `tools/load_csv.py` imports scanner CSV into SQLite
(dedupe CVE+asset, invalid values warned not invented),
`tools/test_load_csv.py` pytest.
