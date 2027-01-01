# CloudBill server · v0.3.0

FastAPI + PostgreSQL/SQLite. `docker compose up --build` then http://localhost:8000/docs

Endpoints: `/health` (version), `/rows` (POST dedupes + first real record clears sample rows, PUT edits in place, GET, DELETE), `/attribution` (partial-month coverage, daily run-rate growth or null, grouped findings, MoM anomalies, forecast), `/actions` (savings tracker CRUD + expected/realised totals, realised-unknown counted), `/export.csv` (formula-guarded, sample-labelled), `/rightsizing/azure-url` (allowlist-validated Azure Retail Prices query; AWS Price List is bulk/signed only, never guessed).
