# VendorScope server (v0.2.0)
Python FastAPI + PostgreSQL (SQLite fallback). `docker compose up --build`
Endpoints: GET /health (reports version 0.2.0), POST /vendors (upserts by
domain), GET /vendors, GET/PUT/DELETE /vendors/{id} (PUT = edit-in-place),
GET /reviews/due, POST /vendors/{id}/live-check.
Live check mirrors the app: DMARC/SPF via Cloudflare DoH with DNS Status
handling (NXDOMAIN/non-zero/failed = unknown, never missing; Status 0 + no
record = genuinely missing), RDAP age/expiry (rdap.org), certificate expiry
(CertSpotter CT log), security.txt — each signal carries source + checked-at.
Scoring mirrors src/lib.ts exactly, including unknowns (never deducted),
contract-end, criticality/data-access exposure and open incidents.
