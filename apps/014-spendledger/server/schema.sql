-- SpendLedger PostgreSQL schema (SQLite fallback uses same table)
CREATE TABLE IF NOT EXISTS subs(id TEXT PRIMARY KEY,tool TEXT NOT NULL,vendor TEXT,category TEXT,owner TEXT,department TEXT,amount REAL,currency TEXT,cycle TEXT,seats INT,renewal TEXT,notice_days INT,contract_end TEXT,auto_renew INT,criticality TEXT);
CREATE INDEX IF NOT EXISTS idx_subs_category ON subs(category);
CREATE INDEX IF NOT EXISTS idx_subs_renewal ON subs(renewal);
-- Portfolio queries:
-- Overlap categories: SELECT category, COUNT(*) tools, SUM(amount) FROM subs GROUP BY category HAVING COUNT(*)>1;
-- Vendor concentration: SELECT vendor, SUM(amount) FROM subs GROUP BY vendor ORDER BY 2 DESC;
