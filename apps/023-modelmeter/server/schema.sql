-- ModelMeter v0.2.0 PostgreSQL schema (SQLite fallback uses same tables via app/db.py;
-- app/db.py also adds the v0.2.0 columns in place to pre-existing databases)
CREATE TABLE IF NOT EXISTS usage_rows(
  id TEXT PRIMARY KEY, date DATE NOT NULL, model TEXT NOT NULL, feature TEXT NOT NULL,
  input_tokens BIGINT NOT NULL CHECK(input_tokens>=0), output_tokens BIGINT NOT NULL CHECK(output_tokens>=0),
  cached_tokens BIGINT NOT NULL DEFAULT 0 CHECK(cached_tokens>=0), calls BIGINT NOT NULL DEFAULT 1 CHECK(calls>=0),
  -- cached_mode: 'subset' = cached inside input_tokens (OpenAI shape);
  -- 'additional' = cache read/creation extra on top of input_tokens (Anthropic shape)
  cached_mode TEXT NOT NULL DEFAULT 'subset' CHECK(cached_mode IN ('subset','additional')),
  cache_creation_tokens BIGINT NOT NULL DEFAULT 0 CHECK(cache_creation_tokens>=0),
  sample INTEGER NOT NULL DEFAULT 0,
  row_key TEXT);
CREATE INDEX IF NOT EXISTS idx_usage_date_model ON usage_rows(date,model);
CREATE INDEX IF NOT EXISTS idx_usage_feature ON usage_rows(feature);
CREATE INDEX IF NOT EXISTS idx_usage_row_key ON usage_rows(row_key);
CREATE TABLE IF NOT EXISTS prices(
  model TEXT PRIMARY KEY, provider TEXT, input_per_m DOUBLE PRECISION NOT NULL CHECK(input_per_m>=0),
  output_per_m DOUBLE PRECISION NOT NULL CHECK(output_per_m>=0), cached_per_m DOUBLE PRECISION,
  as_of DATE NOT NULL, source TEXT,
  cache_write_per_m DOUBLE PRECISION, note TEXT,
  prior_json TEXT);  -- date-aware prior rate, e.g. Gemini 3.8 Flash promo through 2026-12-31
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);
-- Cost query: unknown models return NULL cost, never a guessed price.
-- SELECT model, SUM(((CASE WHEN cached_mode='additional' THEN input_tokens
--     ELSE input_tokens-LEAST(cached_tokens,input_tokens) END)*p.input_per_m
--   + (CASE WHEN cached_mode='additional' THEN cached_tokens
--     ELSE LEAST(cached_tokens,input_tokens) END)*COALESCE(p.cached_per_m,p.input_per_m)
--   + cache_creation_tokens*COALESCE(p.cache_write_per_m,p.input_per_m)
--   + output_tokens*p.output_per_m)/1000000) AS cost_usd
-- FROM usage_rows u LEFT JOIN prices p ON lower(p.model)=lower(u.model) GROUP BY model;
