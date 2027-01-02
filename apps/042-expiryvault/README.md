# ExpiryVault — Document Expiry and Renewal Vault

**Simple version:** your passport, licence, permits, warranties and memberships
in one vault that tells you the **renew-by date** (expiry minus lead time) —
before the expiry surprise. Overdue / renew-now / expiring states, a renewal
checklist, renewal history, and a per-year cost forecast.

Sensitive numbers are **masked by default**: only the last 4 are stored, and
full passport/card numbers are refused on entry and import.

## What it does
- Import CSV/JSON/NDJSON (aliases, preview with skip reasons) or add manually:
  title, category, holder, issuer, last-4, expiry or lifetime, renewal lead
  days, renewal cost + currency.
- States: overdue, renew-now, expiring, ok, lifetime, unknown, superseded,
  archived. Lifetime documents never read overdue; unknown expiry never reads
  safe; a renewed document supersedes the old copy, which never alerts again.
- Renewal checklist per document; **Renew…** creates the new document and
  supersedes the old, keeping history.
- Cost forecast per year/currency; unknown cost/date counted separately,
  never zeroed.
- Exports: calendar `.ics` (renew-by dates, 7-day alarm), renewal plan
  Markdown, CSV (formula-guarded), backup JSON with restore.
- Advance standards: SAMPLE data labelled, excluded from metrics/exports and
  auto-purged on first real import/add; edit-in-place; re-import dedupe;
  provenance (source + checked-at); confirms on destructive actions.

## Stack
React + TypeScript, Capacitor (Android), Tauri (Windows), Python FastAPI
companion server (`server/`, PostgreSQL with SQLite fallback, Docker).
Zero AI calls, no embedded keys, local-first, no login.

## Run / test
```bash
npm ci && npm test && npm run build
cd server && pip install -r requirements-dev.txt && pytest
```

## Download
Release `expiryvault-v0.1.0`: Android APK + Windows setup.exe/MSI.
Installers are unsigned/debug-signed (free-only): Android may ask
"Install unknown apps"; Windows SmartScreen: More info → Run anyway.

## Honest limits
Judges from the dates you enter/import — it cannot verify a document with its
issuer, and reminders are calendar exports, not push notifications. Renewal
costs are your estimates. Last-4 masking reduces exposure but the vault is
not encrypted at rest; protect your device.
