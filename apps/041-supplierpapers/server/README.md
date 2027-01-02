# SupplierPapers API

FastAPI companion mirroring the app's supplier-document compliance logic.

- `GET /health`
- `POST /analyze` — `{suppliers, documents, now?}` → per-supplier category
  (complete/expiring/expired/missing/unknown), requirement results, findings,
  and counts. Sample rows excluded; secret-shaped values and unknown fields
  rejected with 422. Zero AI calls.

Storage: PostgreSQL when `DATABASE_URL` is `postgres*`, else SQLite
(`supplierpapers.db`). Counts-only analysis log.

```bash
pip install -r requirements-dev.txt
python -m pytest tests -q
uvicorn app.main:app --port 8000
# or: docker compose up --build
```
