# RenewalDeck — Contract & Renewal Tracker

App #35 in the SaaS-Apps series (Tier B, O19). **v0.1.0.**

## Simple version

Contracts auto-renew when you miss the notice window — and the date that
matters is not the end date, it's the **decision deadline: end date minus
notice period**. RenewalDeck is a deck of contract cards sorted by that
deadline: safe, decide-now (≤30 days), notice-window-missed, expired, or
unknown. It totals your auto-renew exposure per currency, checks a proposed
renewal price against the contract's uplift cap (breach / ok / unknown),
warns on duplicate counterparty+type pairs, and exports a renewal calendar
(.ics with 7-day alarms) plus a Markdown negotiation brief.

Import contracts from CSV/JSON (vendor/counterparty, renewal date, notice
period as `60`, `60 days` or `2 months`, auto-renew, annual value, uplift
cap, owner, status aliases) with a preview that lists skipped rows and
reasons before anything is saved. Re-importing the same file dedupes.

Honest rules: unknown notice/end/uplift stays **unknown — never safe, ok, or
0**; terminated and notice-given contracts never alert and never count in
exposure; SAMPLE contracts are labelled, excluded from totals/exports, and
auto-purged on your first real contract or import. Local-first, no login,
zero AI calls.

## Download

Public release tag `renewaldeck-v0.1.0` in
[Adventureronline/SaaS-Apps](https://github.com/Adventureronline/SaaS-Apps/releases/tag/renewaldeck-v0.1.0):
Android APK (`RenewalDeck-v0.1.0-debug.apk`) + Windows installer
(`RenewalDeck_0.1.0_x64-setup.exe` / MSI). Installers are unsigned/debug-signed
(free-only): Android may ask "Install unknown apps"; Windows SmartScreen:
More info → Run anyway.

## Stack

React + TypeScript (Capacitor Android, Tauri Windows), Python FastAPI
companion server mirroring deadline/state/uplift/exposure (PostgreSQL with
SQLite fallback, Docker). Advance standards baked in: sample purge,
unknown-never-pass/fail, edit-in-place, backup restore round-trip, dedupe,
provenance (source + checked-at), import preview, confirm-before-destructive,
secret redaction, http/https-only links.

## Run / test

```bash
npm ci && npm test && npm run build
cd server && pip install -r requirements-dev.txt && pytest -q
```

## Limits

- Dates are calendar dates in your device timezone; notice periods in months
  convert at 30 days/month on import — check the exact contract wording.
- Exposure is annual value of auto-renewing contracts, not a forecast;
  unknown value/currency/auto-renew is counted separately, never zeroed.
- No e-signature, contract drafting, or legal advice; document links are
  references only.
