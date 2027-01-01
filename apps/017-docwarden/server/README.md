# DocWarden server

Python FastAPI companion (v0.3.0) at parity with the app (`src/lib.ts`):
document register with version chain (`version`/`supersedesId`,
self/cycle/dangling links rejected 422, superseded docs excluded from
coverage), EU AI Act style risk classification driving required
documents (unknown/unacceptable coverage is `null`, never 0), full
approval gate (title, AI system, owner, approver != owner, valid http(s)
evidence link without embedded credentials, valid in-date expiry — 409
with blockers named), approved-but-incomplete creates/edits downgraded
to draft, edit-in-place (`PUT /documents/{id}`), unsafe evidence links
(javascript:/data:/file:) stripped, duplicate
title/type/system/version rejected (409), ambiguous/invalid expiry
rejected (422; unambiguous variants like 31/12/2027 convert to ISO),
gap/coverage engine (`/gaps`, `/systems`), EU AI Act timeline
(`/timeline`, verify against the official source), audited framework
checklists (EU AI Act, GDPR, NIST AI RMF, ISO 42001, Internal) with
applicability notes at `/frameworks/notes`. Not legal advice.

PostgreSQL via `DATABASE_URL` (schema auto-applied), SQLite in-memory
fallback for local dev/tests.

Run: `docker compose up --build` → http://localhost:8000/docs
Tests: `pip install -r requirements-dev.txt && pytest` (relative dates,
never rots)
