# RetentionRadar — Data Retention Policy Enforcer (App #25, N135)

What data do we keep, how long are we allowed to keep it, and what's past its delete date?

Example: rejected-applicant records in the HR system are 135 days past their
1-year delete-by — but an employment tribunal matter puts them under legal
hold. RetentionRadar flags them **hold-protected: must NOT be deleted**, while
old marketing leads with no hold are flagged **delete now**. Deleting held
data is blocked in the app and returns 409 from the server API.

## What it does
- Data inventory: system, category, owner, legal basis, collected date,
  retention days, record count, sensitivity — edit-in-place for every set
- Delete-by = collected + retention days, computed exactly (leap years,
  invalid dates like 2026-02-31 rejected). Blank retention/count stays
  **unknown** — never clamped to 0, never assumed safe or overdue
- Statuses: delete-now · hold-protected · due ≤30d · active · disposed ·
  unknown delete-by. A held set due within 30 days is never told to
  "schedule disposal" — hold wording is consistent everywhere
- Legal-hold vs retention conflict detection; holds require a reason/matter,
  stale holds (>1 year) and unknown hold-start dates flagged
- Disposal log with method/actor/certificate evidence; disposal under hold
  blocked; **partial disposals accumulate and decrement the remaining
  count** (set is disposed only when the cumulative total covers it;
  undoing a disposal entry restores the remaining count); cumulative
  over-count and orphan disposals flagged
- Import: CSV, **RoPA CSV** (processing activity / lawful basis / retention
  text like "7 years" or "Indefinite" = unknown), JSON, **AWS S3 lifecycle
  configuration JSON** and **Azure Blob lifecycle policy JSON** (disabled or
  tiering-only rules import as unknown, not enforced; collected date/count
  stay unknown until edited). Hostile rows skipped + counted, re-import
  upserts/dedupes by id instead of double-counting
- SAMPLE data is purged on the first real add/import, never mixes into
  totals/findings/exports, and exports are labelled SAMPLE while it is
  present. Imported sets carry provenance (source + checked-at)
- Formula/unsafe-link-guarded audit CSV export (with remaining records and
  provenance), JSON backup that **restores record sets and disposals**
  round-trip, secrets redacted from exports
- India DPDP readiness: retention/erasure duties (DPDP Act s.8(7) + DPDP
  Rules 2025 Rule 8) start **2027-05-13** (G.S.R. 846(E), notified
  2025-11-13) — source-labelled countdown with sets kept past that date and
  unknown delete-by sets counted separately

## Stack
React + TypeScript (Capacitor Android, Tauri Windows) · Python FastAPI
companion in `server/` (mirrors the core rules, incl. `/import`, `/backup`,
`/dpdp`) · PostgreSQL schema (`server/schema.sql`, generated delete-by
column + hold-reason CHECK) with SQLite fallback · Docker Compose.
Local-first, no login, zero AI calls — deterministic date maths only.

## Honest limits
Plans and evidences deletion; it does not delete from your systems, and it is
not legal advice — retention periods and holds are yours to set with counsel.
Lifecycle-policy imports know the rule, not your objects: set the collected
date (oldest object) and record count via Edit before trusting delete-by.

## Downloads
Public release (APK + Windows installer) from the repo front page /
releases, tag `retentionradar-v0.2.0`. Unsigned: Windows SmartScreen
“More info → Run anyway”, Android allow install from this source.
