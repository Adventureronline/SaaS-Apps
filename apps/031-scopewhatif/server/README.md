# ScopeWhatIf server

Python FastAPI companion mirroring the app's deterministic simulator, **v0.2.0**.
Simulates, never executes. Zero LLM calls, no API-key handling server-side
(payloads with key fields are rejected).

Mirrored v0.2.0 rules: all matching rules evaluated, most restrictive wins;
unknown/missing/invalid amount or records against a cap escalates to
NEEDS APPROVAL (never plain ALLOW, unknown spend counted separately, never
$0); missing environment is unknown (DENY for delete/send/pay/execute,
NEEDS APPROVAL otherwise — never silently prod/dev); empty resource pattern
never matches (not `*`); explicit deny overrides allow; prod
delete/send/pay/execute never plain ALLOW; empty-scenario blast meter is
`null`/"unknown", never 0/100.

```bash
pip install -r requirements.txt
uvicorn app.main:app --reload   # SQLite fallback (scopewhatif.db)
docker compose up --build       # API + PostgreSQL
```

Endpoints: `GET /health` (includes `version: 0.2.0`), `POST /simulate`
({permissions, steps} → per-step ALLOW / NEEDS APPROVAL / DENY with trace
reasons, counts, known spend + unknown-amount counts, meter). Only decision
counts are logged — never scenario contents, never keys.
Tests: `pip install -r requirements-dev.txt && pytest`.
