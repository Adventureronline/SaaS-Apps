-- ModelDocket PostgreSQL schema (reference only).
-- The downloadable app is local-first and the companion API is stateless;
-- nothing connects to this schema yet. It mirrors the app's register fields
-- (src/lib.ts) for a future team-hosted register. pgvector is optional:
-- enable the extension where available (CREATE EXTENSION IF NOT EXISTS
-- vector;) for semantic model search / duplicate detection.
-- CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS models (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  register_id TEXT UNIQUE,              -- app id, e.g. MDL-001
  name TEXT NOT NULL,
  provider TEXT,
  hf_id TEXT,
  pinned_version TEXT,
  owner TEXT,
  purpose TEXT,
  data_sensitivity TEXT NOT NULL DEFAULT 'internal'
    CHECK (data_sensitivity IN ('public','internal','confidential','personal','sensitive')),
  autonomy TEXT NOT NULL DEFAULT 'supervised'
    CHECK (autonomy IN ('assistive','supervised','autonomous')),
  human_oversight TEXT,                 -- who checks outputs, how (free text)
  approval TEXT NOT NULL DEFAULT 'proposed'
    CHECK (approval IN ('proposed','approved','conditional','rejected','retired')),
  approver TEXT,
  approval_verified BOOLEAN,            -- false = imported, not verified
  licence TEXT,
  deployment TEXT NOT NULL DEFAULT 'unknown'
    CHECK (deployment IN ('api','self-hosted','embedded','unknown')),
  review_due DATE,
  source_url TEXT,
  upstream_last_modified TIMESTAMPTZ,
  downloads BIGINT,                     -- trailing 30 days (Hub API)
  downloads_all_time BIGINT,
  likes BIGINT,
  pipeline_tag TEXT,
  is_sample BOOLEAN NOT NULL DEFAULT FALSE,
  notes TEXT,
  -- embedding vector(384),  -- uncomment with pgvector (e.g. all-MiniLM-L6-v2)
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (name, pinned_version)
);

CREATE INDEX IF NOT EXISTS idx_models_approval ON models(approval);
CREATE INDEX IF NOT EXISTS idx_models_review ON models(review_due);
CREATE INDEX IF NOT EXISTS idx_models_owner ON models(owner);
-- CREATE INDEX idx_models_embedding ON models
--   USING hnsw (embedding vector_cosine_ops);

CREATE TABLE IF NOT EXISTS model_history (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  model_id BIGINT NOT NULL REFERENCES models(id) ON DELETE CASCADE,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  actor TEXT,
  action TEXT NOT NULL,
  note TEXT
);

-- Review agenda: overdue / unowned first
-- SELECT name, owner, approval, review_due FROM models
-- WHERE approval NOT IN ('retired','rejected')
-- ORDER BY (owner IS NULL) DESC, review_due ASC NULLS LAST;
