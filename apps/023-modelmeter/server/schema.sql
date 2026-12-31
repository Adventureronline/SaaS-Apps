-- ModelMeter PostgreSQL schema (SQLite fallback uses same tables via app/db.py)
CREATE TABLE IF NOT EXISTS usage_rows(
  id TEXT PRIMARY KEY, date DATE NOT NULL, model TEXT NOT NULL, feature TEXT NOT NULL,
  input_tokens BIGINT NOT NULL CHECK(input_tokens>=0), output_tokens BIGINT NOT NULL CHECK(output_tokens>=0),
  cached_tokens BIGINT NOT NULL DEFAULT 0 CHECK(cached_tokens>=0), calls BIGINT NOT NULL DEFAULT 1 CHECK(calls>=0));
CREATE INDEX IF NOT EXISTS idx_usage_date_model ON usage_rows(date,model);
CREATE INDEX IF NOT EXISTS idx_usage_feature ON usage_rows(feature);
CREATE TABLE IF NOT EXISTS prices(
  model TEXT PRIMARY KEY, provider TEXT, input_per_m DOUBLE PRECISION NOT NULL CHECK(input_per_m>=0),
  output_per_m DOUBLE PRECISION NOT NULL CHECK(output_per_m>=0), cached_per_m DOUBLE PRECISION,
  as_of DATE NOT NULL, source TEXT);
-- Cost query: unknown models return NULL cost, never a guessed price.
-- SELECT model, SUM(((input_tokens-LEAST(cached_tokens,input_tokens))*p.input_per_m
--   + LEAST(cached_tokens,input_tokens)*COALESCE(p.cached_per_m,p.input_per_m)
--   + output_tokens*p.output_per_m)/1000000) AS cost_usd
-- FROM usage_rows u LEFT JOIN prices p ON lower(p.model)=lower(u.model) GROUP BY model;
