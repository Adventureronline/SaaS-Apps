-- ScopeWhatIf PostgreSQL schema (SQLite fallback uses same table via app/db.py)
-- Counts only: scenario contents and API keys are never stored server-side.
CREATE TABLE IF NOT EXISTS simulation_log(
  id BIGSERIAL PRIMARY KEY, created_at TIMESTAMPTZ DEFAULT now(),
  allow INTEGER NOT NULL, needs_approval INTEGER NOT NULL, deny INTEGER NOT NULL,
  spend_allowed DOUBLE PRECISION NOT NULL, spend_pending DOUBLE PRECISION NOT NULL);
-- Decisions are computed by app/main.py simulate_step() mirroring the app:
-- explicit deny > unknown DENY > NEEDS APPROVAL triggers > ALLOW. Simulates, never executes.
