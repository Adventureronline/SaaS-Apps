# VendorScope server
Python FastAPI + PostgreSQL (SQLite fallback). `docker compose up --build`
Endpoints: GET /health, POST/GET /vendors, GET/DELETE /vendors/{id},
GET /reviews/due, POST /vendors/{id}/live-check (live DMARC/SPF via DoH).
Scoring mirrors the app exactly.
