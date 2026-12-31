# RotateWise — Secrets Rotation Tracker

**Which keys/passwords are old, who owns them, and what's overdue to change?**
Metadata only — RotateWise never stores, imports, or accepts the secret itself.
Paste a real key anywhere and it is refused.

App #24 in the SaaS-Apps series (Tier A, N145 Secrets Rotation Orchestrator),
download-only for Windows + Android, local-first, no login.

## What it does

- **Inventory (metadata only):** name, system, owner, environment
  (prod/staging/dev), kind (API key/token, password, certificate, SSH key,
  database), created / last-rotated dates, blast radius (dependents that
  break if this rotates), criticality, evidence link.
- **Policy engine:** prod 90d, staging 180d, dev 365d by default, with
  API-token (180d) and password (90d) caps and per-secret overrides
  (e.g. a 365d certificate). Effective policy = override, else the stricter
  of environment policy and kind cap — and the app shows which rule fired.
- **Exceptions that expire:** an overdue secret can be covered only by an
  exception with a reason, an approver, and an expiry date. When it expires,
  the overdue finding returns automatically. No approver = not honored.
- **Findings in fix-first order:** overdue (CRITICAL for prod + critical /
  wide blast radius), expired exceptions, due within 14d, unknown age
  (missing dates read *unknown*, never overdue), no owner.
- **Rotation calendar:** everything due in the next 90 days, overdue first.
- **Rotation checklist per secret:** notify dependents → overlap new+old →
  deploy → **revoke the old credential** → verify → mark rotated.
- **Import/export:** CSV/JSON inventory import (a column of actual secret
  values is refused row-by-row), formula-guarded audit CSV, JSON backup,
  local audit log of adds/rotations/exceptions/imports.

## Secret-value refusal

Form, import, and API all reject: AWS `AKIA…` ids, GitHub `ghp_` /
`github_pat_` tokens, `sk-…` keys, Slack `xox…` tokens, Google `AIza…` keys,
JWTs, private-key blocks, labelled `password=…` values, and URLs with
embedded passwords. Evidence links must be http/https; anything else is
dropped. The database schema has no column that can hold a value.

## Stack

React + TypeScript (Capacitor Android, Tauri Windows) · Python FastAPI
companion in `server/` mirroring the same policy/refusal logic ·
PostgreSQL schema (`server/schema.sql`) with SQLite fallback · Docker
(`server/docker-compose.yml`) · Vitest + pytest.

## Run / test

```bash
npm ci && npm test && npm run build
cd server && pip install -r requirements-dev.txt && pytest
```

## Honest limits

Tracks rotation; does not rotate anything, connect to your vault/cloud, or
verify a rotation actually happened. Dates and owners are what you record —
garbage dates read as *unknown*, not as findings. Unsigned installers:
Windows SmartScreen “More info → Run anyway”, Android “Install unknown apps”.
