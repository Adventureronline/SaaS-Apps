-- VendorScope PostgreSQL schema (SQLite fallback uses same table)
CREATE TABLE IF NOT EXISTS vendors(id TEXT PRIMARY KEY, data JSONB NOT NULL);
CREATE INDEX IF NOT EXISTS vendors_data_gin ON vendors USING GIN(data);
