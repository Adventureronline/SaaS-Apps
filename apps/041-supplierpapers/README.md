# SupplierPapers — Supplier Document Expiry Manager

**Simple version:** every supplier needs a folder of papers — insurance, ISO
certificate, tax document, NDA, audit report. SupplierPapers checks each
supplier against the required set for their category and tells you whose folder
is **complete**, whose papers **expire within 30 days**, whose have **expired**,
which required document is **missing**, and which are **unknown** (never counted
as compliant). Superseded or revoked copies never satisfy a requirement.

## What it does

- Import supplier documents as CSV / JSON / NDJSON (supplier/vendor, category,
  contact, document type, issuer, reference/policy number, issued/expiry dates,
  status) with import preview, diff, skipped-row reasons, dedupe, and
  secret redaction/refusal. A blank expiry column means *no expiry*; a missing
  column means *unknown* — neither reads as compliant.
- Required-set templates by category: manufacturing (insurance, ISO, tax,
  audit), software (insurance, NDA, tax), logistics (insurance, tax, audit),
  healthcare (insurance, ISO, NDA, audit), construction, services, and a
  default set — overridable per supplier.
- Per-supplier compliance with findings, chase list grouped by supplier
  (worst first), evidence pack export (Markdown escaped / CSV
  formula-guarded), and `.ics` expiry reminders with a 30-day alarm.
- Manual supplier + document entry, edit-in-place, backup export/restore.
- SAMPLE suppliers are labelled, excluded from metrics/exports, and auto-purged
  on the first real import or entry. Sample-only metrics show unknown, not zero.
- Provenance (source + checked-at) on every record. Zero AI calls, no embedded
  keys, local-first, no login.

## Stack

React + TypeScript, wrapped with Capacitor (Android) and Tauri (Windows).
Python FastAPI companion server (`server/`) mirrors the compliance logic
(`POST /analyze`, `GET /health`) with PostgreSQL/SQLite storage and Docker.

## Run / test

```bash
npm ci
npm test
npm run build
npm run icons
cd server && python -m pytest tests -q
```

## Download

Release `supplierpapers-v0.1.0`: Android APK
(`SupplierPapers-v0.1.0-debug.apk`) + Windows installer
(`SupplierPapers_0.1.0_x64-setup.exe` / MSI). Installers are
unsigned/debug-signed (free-only): Android may ask "Install unknown apps";
Windows SmartScreen: More info → Run anyway.

## Honest limits

SupplierPapers judges the register you import — it does not fetch documents
from suppliers, verify authenticity with issuers, or send chase emails.
Category templates are a starting point; set required types per supplier to
match your own policy. A document marked active with a future expiry is taken
at face value.
