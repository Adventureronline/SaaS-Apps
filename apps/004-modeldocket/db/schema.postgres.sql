-- ModelDocket PostgreSQL schema, pgvector-ready.
-- Embeddings column is optional: enable the extension where available
-- (CREATE EXTENSION IF NOT EXISTS vector;) for semantic model search /
-- duplicate detection. The register works fully without it.
-- CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS models (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name TEXT NOT NULL,
  provider TEXT,
  hf_id TEXT,
  pinned_version TEXT,
  owner TEXT,
  purpose TEXT,
  data_sensitivity TEXT NOT NULL DEFAULT 'public'
    CHECK (data_sensitivity IN ('public','internal','confidential','restricted')),
  autonomy TEXT,
  human_oversight BOOLEAN NOT NULL DEFAULT FALSE,
  approval TEXT NOT NULL DEFAULT 'proposed'
    CHECK (approval IN ('approved','conditional','proposed','retired')),
  approver TEXT,
  licence TEXT,
  deployment TEXT,
  review_due DATE,
  -- embedding vector(384),  -- uncomment with pgvector (e.g. all-MiniLM-L6-v2)
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (name, pinned_version)
);

CREATE INDEX IF NOT EXISTS idx_models_approval ON models(approval);
CREATE INDEX IF NOT EXISTS idx_models_review ON models(review_due);
CREATE INDEX IF NOT EXISTS idx_models_owner ON models(owner);
-- CREATE INDEX idx_models_embedding ON models
--   USING hnsw (embedding vector_cosine_ops);

CREATE TABLE IF NOT EXISTS model_history (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  model_id BIGINT NOT NULL REFERENCES models(id),
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  field TEXT NOT NULL,
  old_value TEXT,
  new_value TEXT,
  actor TEXT
);

-- Review agenda: overdue / unowned first
-- SELECT name, owner, approval, review_due FROM models
-- WHERE approval <> 'retired'
-- ORDER BY (owner IS NULL) DESC, review_due ASC NULLS LAST;
