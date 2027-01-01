-- PostgreSQL schema (SQLite fallback auto-created by API for local/tests), v0.3.0
-- score NULL = not assessed (blank/all-unknown), never 0
CREATE TABLE IF NOT EXISTS assessments(id BIGSERIAL PRIMARY KEY,created TIMESTAMPTZ DEFAULT now(),score INT CHECK(score IS NULL OR score BETWEEN 0 AND 100),payload JSONB NOT NULL);
CREATE INDEX IF NOT EXISTS idx_assessments_created ON assessments(created);
-- trend query
-- SELECT created,score FROM assessments ORDER BY created;
