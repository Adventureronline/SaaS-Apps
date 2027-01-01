# AckDesk — Policy Acknowledgement Tracker

App #36 in the SaaS-Apps series (Tier B, N158). **v0.1.0.**

**Simple version:** a new policy version comes out — who actually acknowledged
*that* version, who only signed the old one, and who never signed at all?
AckDesk answers per policy, by team and manager, with an evidence pack.

## What it does

- **Policies** (name, version, effective date, owner, ack-due days). Coverage
  counts the **current version only** — an old-version acknowledgement reads
  **stale-version**, never compliant. Publishing a new version resets the
  requirement.
- **People roster** import (CSV/JSON/NDJSON, HR aliases: `employee_id`,
  `full_name`, `work_email`, `department`, `manager`, `employment_status`)
  with import preview + skipped-row reasons. **Leavers are excluded** from
  the denominator; **unknown status is flagged separately**, never guessed.
- **Acknowledgements** import/manual (person, policy, version, acked-at).
  Unknown ack date = recorded but **not compliant**; future ack date flagged.
  Never-acked and stale-version are distinct states.
- Due-date countdown, overdue list grouped by **team/manager**, reminder list
  export, and an **evidence pack** (Markdown/CSV, escaped + formula-guarded,
  timestamps included) with optional **PII redaction** (masked names/emails).
- Advance standards: labelled SAMPLE data auto-purges on first real import and
  never mixes into metrics/exports; unknown coverage reads **unknown, never
  0%**; edit-in-place; backup export/restore round-trip; re-import dedupe;
  provenance (source + checked-at) on every record; confirms on destructive
  actions; secret-named import columns dropped, secret values redacted.

## Stack

React + TypeScript, Capacitor (Android), Tauri (Windows), Python FastAPI
companion (`server/`, PostgreSQL + SQLite fallback, Docker) mirroring the
coverage engine. Zero AI calls, no embedded keys, local-first, no login.

## Run / test

```bash
npm ci && npm test && npm run build
cd server && pip install -r requirements-dev.txt && pytest -q
```

## Download

Release `ackdesk-v0.1.0`: Android APK + Windows setup.exe/MSI attached.
Installers are unsigned/debug-signed (free-only): Android may ask
"Install unknown apps"; Windows SmartScreen: More info → Run anyway.

## Honest limits

- AckDesk tracks acknowledgements you import or record — it does not send
  reminders itself or sync live with an HRIS/LMS (export the reminder list).
- Person matching is by email/id/name as imported; duplicate identities in
  the source roster stay duplicate until merged there.
- A missing employment status is treated as unknown (excluded + flagged),
  so coverage is only as complete as the roster.
