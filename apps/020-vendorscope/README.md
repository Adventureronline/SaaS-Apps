# VendorScope — Vendor Risk Assessment Portal (App #20, N131)

Simple version: every vendor you trust with data — is their security evidence
current, questionnaire answered, domain email protected, review due? One
transparent trust score, every deduction listed. Example: a support-chat vendor
with expired ISO cert, overdue review and missing DMARC scores Critical with
reasons, not a black box.

## Download (v0.1.0, pending batch release)
- Android APK: https://github.com/Adventureronline/SaaS-Apps/releases/download/vendorscope-v0.1.0/app-debug.apk
- Windows: https://github.com/Adventureronline/SaaS-Apps/releases/download/vendorscope-v0.1.0/VendorScope_0.1.0_x64-setup.exe
- Unsigned: Windows SmartScreen "More info → Run anyway"; Android allow install.

## Features
- Vendor register: category, owner, criticality, data access, contract end
- Transparent scoring: expired/expiring evidence, overdue review, questionnaire
  completion, live DMARC/SPF, owner, subprocessor count — reasons shown
- Live domain check via Cloudflare DNS-over-HTTPS (DMARC policy + SPF);
  failed lookup = unknown, never scored as missing. Proof: docs/live-dmarc-proof.txt
  (google/stripe p=reject, github p=quarantine, neverssl genuinely missing)
- Evidence expiry (SOC 2 / ISO / PCI), subprocessors, questionnaire import CSV,
  review calendar, audit CSV export (formula-guarded), JSON backup, print report
- SAMPLE vendors labelled, relative dates

Honest limits: register + live DNS checks only; no vendor API, breach feed or
certification. Evidence is what you record; score is an aid, not compliance.

## Stack & architecture
React 19 + TypeScript + Vite (`src/App.tsx`, logic `src/lib.ts`, Vitest) ·
Capacitor 7 Android (`com.adventurer.vendorscope`) · Tauri 2 / Rust Windows
(`vendorscope_lib::run()`) · Python FastAPI server (`server/`: /vendors CRUD,
/reviews/due, /vendors/{id}/live-check, scoring mirrors app) · PostgreSQL
schema (`server/schema.sql`, JSONB+GIN) with SQLite fallback · Docker compose
(api+postgres) · GitHub Actions APK + NSIS/MSI.

Run server: `cd server && docker compose up --build` → http://localhost:8000/docs
