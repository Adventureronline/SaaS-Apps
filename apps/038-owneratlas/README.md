# OwnerAtlas — Service Ownership Catalog

App #38 in the SaaS-Apps series (Tier B, N147). **v0.1.0.**

**Simple version:** import your service catalog and OwnerAtlas maps who owns
what — orphan services with no effective owner, stale ownership reviews,
single points of knowledge (one person owning many critical services), and
who depends on a service before you change it. An owner who left the company
is **not** ownership, unknown tier is never assumed low, and deprecated
services are excluded (no owner there is not an orphan finding).

## What it does
- Import CSV / JSON / NDJSON, including Backstage `catalog-info` entities as
  JSON (`metadata.name`, `spec.owner` group:/user:, `spec.lifecycle`,
  `spec.dependsOn`, metadata links/annotations incl. `github.com/project-slug`).
  Bad rows counted with reasons; duplicate names deduped; import preview with
  skip reasons before anything is applied.
- Coverage score per service (100 minus listed deductions: no owner, owner
  left, no on-call, unknown tier/lifecycle, missing runbook/repo/dashboard,
  stale/unknown review) and catalog coverage % over eligible
  (non-deprecated) services — unknown, never 0, when nothing is eligible.
  Categories: orphan / at-risk / covered / unknown / deprecated.
- Single-point-of-knowledge list (3+ critical/high per person, departed and
  deprecated excluded), stale-review list, dependency blast list (direct +
  transitive, cycle-safe, unresolved dependency names shown), owner chase
  list export (Markdown, escaped, http/https links only).
- Manual add + edit-in-place, search/filter, re-import diff (partial imports
  never delete; full-snapshot mode drops removed), backup export/restore.

## Advance standards
SAMPLE services are labelled, excluded from metrics/exports, and auto-purged
on the first real import/add. Unknown tier/lifecycle/review never reads as
covered. Secret-named fields are dropped and secret-shaped values
redacted/refused on import and backup restore; unsafe/credential links are
dropped. Every service carries provenance (source + checked-at). Destructive
actions confirm. Zero AI calls, no embedded keys, local-first, no login.

## Stack
React + TypeScript, Capacitor (Android), Tauri (Windows), Python FastAPI
companion server (`server/`, PostgreSQL + SQLite fallback, Docker) mirroring
the scoring engine. Distinct atlas/map design (compass, map grid, pins),
reduced-motion respected, responsive.

## Run / test
`npm ci && npm test && npm run build` · server: `cd server && pytest`

## Download
Release `owneratlas-v0.1.0`: Android APK + Windows setup.exe/MSI.
Installers are unsigned/debug-signed (free-only): Android may ask
"Install unknown apps"; Windows SmartScreen: More info → Run anyway.

## Honest limits
Ownership is judged from the catalog you give it — if owner/on-call/review
fields are missing or wrong, services read orphan/at-risk/unknown, not
covered. It does not sync live with Backstage/PagerDuty or verify that a
named owner still works there; `owner_status` must come from your export.
