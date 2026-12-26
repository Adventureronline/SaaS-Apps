# DocWarden — AI Compliance Document Manager

App #17 (O127) in the SaaS-Apps series. Simple version: every AI system
needs its compliance papers — policy, DPIA, model card, risk assessment,
transparency notice, human-oversight plan. DocWarden registers them and
shows what's missing, expired, unapproved, or missing evidence.

## Download

- Android: https://github.com/Adventureronline/SaaS-Apps/releases/download/docwarden-v0.1.0/app-debug.apk
- Windows: https://github.com/Adventureronline/SaaS-Apps/releases/download/docwarden-v0.1.0/DocWarden_0.1.0_x64-setup.exe
- Release: https://github.com/Adventureronline/SaaS-Apps/releases/tag/docwarden-v0.1.0

Unsigned builds: Windows SmartScreen "More info → Run anyway"; Android
allow install from browser. Free-only direct downloads, no store listing.

## Features

- Register: title, type (AI Policy / DPIA / Model Card / Risk Assessment /
  Data Processing Record / Incident Plan / Transparency Notice / Human
  Oversight Plan), AI system, owner, approver, status, framework, control,
  evidence link, expiry/review date.
- Gap engine: expired, expiring ≤30d, not approved, no owner, no approver,
  no evidence — plus missing required documents per AI system (Model Card,
  DPIA, Risk Assessment, Transparency Notice, Human Oversight Plan;
  drafts/expired don't count). Coverage % headline.
- Approval gate: a document cannot be approved without an evidence link
  and a named approver (enforced in app and API, HTTP 409).
- Framework mapping checklist: EU AI Act, NIST AI RMF (Govern/Map/Measure/
  Manage), ISO 42001, Internal — approved-document count per control.
- CSV import, formula-guarded CSV export, JSON backup/restore, printable
  report, search, SAMPLE data.

## Honest limits

A document register and gap checklist — **not legal advice** and not a
compliance certification. Framework mapping is a starting checklist;
confirm obligations with qualified counsel. No document storage in v1
(evidence links only), local-first, no login.

## Stack & architecture

React 19 + TypeScript + Vite (`src/App.tsx`, pure logic `src/lib.ts`,
Vitest `src/lib.test.ts`) · Capacitor 7 Android · Tauri 2 / Rust Windows
(`src-tauri/`, `docwarden_lib`) · GitHub Actions workflow building APK +
NSIS/MSI for Releases · local-first on-device storage, JSON backup
PC ↔ phone.

Companion server (`server/`): Python FastAPI (`/documents`,
`/documents/{id}/approve` gate, `/gaps` coverage, `/frameworks`,
`/health`), PostgreSQL `schema.sql` + SQLite fallback, Dockerfile +
docker-compose (api + postgres). Run: `cd server && docker compose up --build`,
docs at http://localhost:8000/docs.
