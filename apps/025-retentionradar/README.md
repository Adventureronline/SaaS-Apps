# RetentionRadar — Data Retention Policy Enforcer (App #25, N135)

What data do we keep, how long are we allowed to keep it, and what's past its delete date?

Example: rejected-applicant records in the HR system are 135 days past their
1-year delete-by — but an employment tribunal matter puts them under legal
hold. RetentionRadar flags them **hold-protected: must NOT be deleted**, while
old marketing leads with no hold are flagged **delete now**. Deleting held
data is blocked in the app and returns 409 from the server API.

## What it does
- Data inventory: system, category, owner, legal basis, collected date,
  retention days, record count, sensitivity
- Delete-by = collected + retention days, computed exactly (leap years,
  invalid dates like 2026-02-31 rejected, never assumed safe)
- Statuses: delete-now · hold-protected · due ≤30d · active · disposed · invalid
- Legal-hold vs retention conflict detection; holds require a reason/matter,
  stale holds (>1 year) flagged for re-confirmation
- Disposal log with method/actor/certificate evidence; disposal under hold
  blocked; over-count and orphan disposals flagged
- CSV/JSON import (hostile rows skipped + counted, duplicate ids rejected),
  formula-guarded audit CSV export, JSON backup, relative-dated SAMPLE data

## Stack
React + TypeScript (Capacitor Android, Tauri Windows) · Python FastAPI
companion in `server/` · PostgreSQL schema (`server/schema.sql`, generated
delete-by column + hold-reason CHECK) with SQLite fallback · Docker Compose.
Local-first, no login, zero AI calls — deterministic date maths only.

## Honest limits
Plans and evidences deletion; it does not delete from your systems, and it is
not legal advice — retention periods and holds are yours to set with counsel.

## Downloads
Public release (APK + Windows installer) from the repo front page /
releases, tag `retentionradar-v0.1.0`. Unsigned: Windows SmartScreen
“More info → Run anyway”, Android allow install from this source.
