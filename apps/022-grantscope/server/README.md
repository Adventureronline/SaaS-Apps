# GrantScope server · v0.2.0
Python FastAPI + PostgreSQL (SQLite fallback). `docker compose up --build` → http://localhost:8000/docs
Endpoints: GET /health (version) · POST /import {text, source?} (CloudTrail/GCP/Azure/CSV;
deduped re-imports, skipped bad rows counted, secret fields stripped, provenance stored) ·
POST /snapshot {text, source?} (principal/role CSV/JSON, IAM credential-report CSV, or
get-account-authorization-details JSON → grants, admin, dormant, dormantUnknown) ·
GET /events · GET /findings (mirrors src/lib.ts: detach/remove/revoke/delete is a LOW
removal, never an admin grant/escalation).
