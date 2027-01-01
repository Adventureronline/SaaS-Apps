# VendorScope — Vendor Risk Assessment Portal (App #20, N131)

Simple version: every vendor you trust with data — is their security evidence
current, questionnaire answered, domain email protected, review due? One
transparent trust score, every deduction listed, and **unknown is never scored
as missing**. Example: a support-chat vendor with expired ISO cert, overdue
review and genuinely missing DMARC scores Critical with reasons, not a black
box; a vendor whose domain lookup fails (NXDOMAIN) shows "DMARC unknown" and
loses no points for it.

## Download (v0.2.0)
- Android APK: https://github.com/Adventureronline/SaaS-Apps/releases/download/vendorscope-v0.2.0/app-debug.apk
- Windows: https://github.com/Adventureronline/SaaS-Apps/releases/download/vendorscope-v0.2.0/VendorScope_0.2.0_x64-setup.exe
- Unsigned: Windows SmartScreen "More info → Run anyway"; Android allow install.

## What's new in v0.2.0
- **DNS Status fix (the big one):** live DMARC/SPF now reads the DNS-over-HTTPS
  `Status` field. NXDOMAIN (Status 3), SERVFAIL and failed fetches are
  **unknown** and deduct nothing — previously a non-existent domain read as
  DMARC+SPF "missing" for a fake −18. Only Status 0 with no record is
  genuinely missing and deducts. Fixed in the app and mirrored in the server,
  with mocked-payload tests on both sides.
- **Full edit-in-place UI** for every scored field: evidence rows (type +
  expiry), questionnaire status/total/answered, criticality, data access,
  contract end, review date, owner, subprocessors, website.
- **More live signals**, each present/missing/unknown with source + checked-at:
  RDAP domain age/expiry (rdap.org bootstrap), certificate expiry (CertSpotter
  CT log), security.txt presence + Expires (a CORS-blocked fetch is unknown,
  never missing). Only genuinely-missing signals deduct.
- **Score now uses criticality, data access and contract end:** ended contract
  −10 / ending ≤30d −4; critical/high vendor with sensitive data access and an
  open gap −5 extra; open incidents deduct (capped −15). Unknown inputs are
  listed separately, never zeroed silently. Full weights are documented in
  `src/lib.ts`.
- **Proper CSV** (RFC 4180): quoted commas/quotes/newlines round-trip,
  formula-guarded export, full-fidelity re-importable audit CSV.
- **Breach/incident log** per vendor + reminders list (reviews, contract ends,
  evidence expiries due soon).
- SAMPLE register is opt-in, flagged, excluded from averages, labelled in
  exports, and auto-cleared by the first real add/import/live-check.
  Re-import dedupes/upserts by domain; JSON backup restores round-trip
  (signals, incidents, SAMPLE flags included).

## Features
- Vendor register: category, owner, criticality, data access, contract end,
  evidence (SOC 2 / ISO / PCI) with expiry, subprocessors, questionnaire
- Transparent scoring with reasons + unknowns; review calendar + reminders
- Live domain check: DMARC/SPF via Cloudflare DNS-over-HTTPS, RDAP age/expiry,
  CT-log certificate expiry, security.txt — provenance per signal.
  Proof: docs/live-dmarc-proof.txt
- CSV import (upsert) / audit export, JSON backup + restore, print report
- Domain validation (bare domain only; IDN converted to punycode and noted);
  only http/https links render or export — `javascript:` links are rejected

Honest limits: register + live public signals only; no vendor API, breach
feed or certification. security.txt reads are often CORS-blocked in a browser
and then honestly show unknown. Evidence is what you record; score is an aid,
not compliance.

## Stack & architecture
React 19 + TypeScript + Vite (`src/App.tsx`, logic `src/lib.ts`, Vitest) ·
Capacitor 7 Android (`com.adventurer.vendorscope`) · Tauri 2 / Rust Windows
(`vendorscope_lib::run()`) · Python FastAPI server (`server/`: /vendors CRUD +
PUT edit, upsert-by-domain, /reviews/due, /vendors/{id}/live-check,
scoring + DNS/signal logic mirrors app) · PostgreSQL schema
(`server/schema.sql`, JSONB+GIN) with SQLite fallback · Docker compose
(api+postgres) · GitHub Actions APK + NSIS/MSI.

Run server: `cd server && docker compose up --build` → http://localhost:8000/docs
