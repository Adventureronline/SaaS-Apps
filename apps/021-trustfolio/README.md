# TrustFolio — Customer Trust Center Builder (App #21, N136)

Simple version: customers ask "can we trust you?" — TrustFolio builds the page that answers: security controls, certifications with expiry, policies, subprocessors, and live service status. Publish only what you can evidence.

## What it does
- Folio: publish-readiness %, fix-before-publishing findings (expired certs, published-with-no-evidence, expiring ≤30d, empty sections), live status presets (GitHub, Cloudflare, OpenAI, Vercel, Discord, Atlassian — vendor-reported, failed check = unknown, never operational)
- Content: add controls / certifications / subprocessors / policies as drafts, publish/unpublish, delete with confirm
- Publish: generates a real standalone `trust-center.html` (only published + unexpired, everything escaped), live preview, CSV export (formula-guarded), JSON backup
- Sample folio labelled SAMPLE with relative expiry dates

## Honest limits
- Claims are yours; TrustFolio enforces evidence-link + expiry discipline, it does not verify your SOC 2 is real
- No hosted trust center / NDA-gated document vault in v1 — export is a static file you host
- Status is vendor-reported and can lag reality

## Stack & architecture
React 19 + TypeScript + Vite (`src/App.tsx`, pure logic `src/lib.ts`, Vitest) · Capacitor 7 Android (`com.adventurer.trustfolio`) · Tauri 2 / Rust Windows (`trustfolio_lib::run()`) · GitHub Actions APK + NSIS/MSI · local-first, JSON backup.
Server: Python FastAPI (`/items`, `/readiness`, `/export.html`, `/status/{preset}`, publish-without-evidence 409 gate), PostgreSQL `server/schema.sql` + SQLite fallback, Dockerfile + docker-compose (api+postgres).
Run server: `cd server && docker compose up --build` → http://localhost:8000/docs

## Downloads
Release `trustfolio-v0.1.0` (parent batch): Android APK + Windows installer on the repo Releases page. Unsigned — Windows SmartScreen "More info → Run anyway", Android allow unknown apps.
