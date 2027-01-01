# TrustFolio — Customer Trust Center Builder (App #21, N136) · v0.2.0

Simple version: customers ask "can we trust you?" — TrustFolio builds the page that answers: security controls, certifications with expiry, policies, subprocessors, and live service status. Publish only what you can evidence.

## What it does (v0.2.0 advance pass)
- Folio: publish-readiness % over **real items only** (— when no real data yet; unknown is never 0%), fix-before-publishing findings, live status presets (GitHub, Cloudflare, OpenAI, Vercel, Discord, Atlassian) **plus your own Statuspage URL** (https only, derives `/api/v2/status.json`; failed check = unknown with source + checked-at, never operational)
- Content: add / **edit in place** controls, certifications, subprocessors, policies; **import CSV/JSON** (including restoring a TrustFolio JSON backup — re-import dedupes); clear-sample
- Publish gate (UI + server): an item can publish only with a **safe http/https evidence link** and a **valid, unexpired expiry/review date**. Missing evidence, `javascript:`/`data:` links, and unknown/invalid/expired expiry block publishing with the reasons shown. Blocked items never reach any export
- Publish: standalone `trust-center.html` (only publishable items, everything escaped, live status with source + checked-at provenance), live preview, CSV export (formula-guarded, real items only), JSON backup (real items only, re-importable, secret-like fields never exported)
- Sample folio: all 8 items labelled SAMPLE, excluded from readiness/totals/exports; your first real add/import clears it automatically

## Honest limits
- Claims are yours; TrustFolio enforces evidence-link + expiry discipline, it does not verify your SOC 2 is real
- No hosted trust center / NDA-gated document vault — export is a static file you host
- Status is vendor-reported and can lag reality; every item needs an expiry/review date to publish (unknown never counts as valid)

## Stack & architecture
React 19 + TypeScript + Vite (`src/App.tsx`, pure logic `src/lib.ts`, Vitest) · Capacitor 7 Android (`com.adventurer.trustfolio`) · Tauri 2 / Rust Windows (`trustfolio_lib::run()`) · GitHub Actions APK + NSIS/MSI · local-first, JSON backup.
Server: Python FastAPI (`/items` POST/PUT/GET, `/readiness`, `/export.html`, `/status/{preset}` with source+checked-at, publish gate 409 mirroring the UI, duplicate-item 409), PostgreSQL `server/schema.sql` + SQLite fallback, Dockerfile + docker-compose (api+postgres).
Run server: `cd server && docker compose up --build` → http://localhost:8000/docs

## Downloads
Release `trustfolio-v0.2.0` (parent batch): Android APK + Windows installer on the repo Releases page. Unsigned — Windows SmartScreen "More info → Run anyway", Android allow unknown apps.
