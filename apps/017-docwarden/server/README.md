# DocWarden server

Python FastAPI companion at parity with the app (`src/lib.ts`): document
register, full approval gate (title, AI system, owner, approver != owner,
valid http(s) evidence link without embedded credentials, valid in-date
expiry — 409 with blockers named), approved-but-incomplete creates
downgraded to draft, duplicate title/type/system rejected (409),
ambiguous/invalid expiry rejected (422; unambiguous variants like
31/12/2027 convert to ISO), gap/coverage engine, audited framework
checklists (EU AI Act, GDPR, NIST AI RMF, ISO 42001, Internal) with
applicability notes at `/frameworks/notes`. Not legal advice.

PostgreSQL via `DATABASE_URL` (schema auto-applied), SQLite in-memory
fallback for local dev/tests.

Run: `docker compose up --build` → http://localhost:8000/docs
Tests: `pip install -r requirements-dev.txt && pytest` (relative dates,
never rots)
