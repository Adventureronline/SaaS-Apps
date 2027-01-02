-- SupplierPapers analysis log (PostgreSQL; SQLite fallback uses same shape)
CREATE TABLE IF NOT EXISTS analysis_log (
  id SERIAL PRIMARY KEY,
  created_at TIMESTAMPTZ DEFAULT now(),
  suppliers INTEGER NOT NULL,
  attention INTEGER NOT NULL,
  expiring INTEGER NOT NULL
);
