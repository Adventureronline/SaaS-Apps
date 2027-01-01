# RotateWise — Secrets Rotation Tracker

**Which keys/passwords are old, who owns them, and what's overdue to change?**
Metadata only — RotateWise never stores, imports, or accepts the secret itself.
Paste a real key anywhere and it is refused or stripped.

App #24 in the SaaS-Apps series (Tier A, N145 Secrets Rotation Orchestrator),
download-only for Windows + Android, local-first, no login. **v0.2.0**

## What it does

- **Inventory (metadata only):** name, system, owner, environment
  (prod/staging/dev/**unknown**), kind (API key/token, password, certificate,
  SSH key, database), created / last-rotated dates, blast radius (dependents
  that break if this rotates), criticality, evidence link, provenance
  (where each record came from and when), edit-in-place.
- **Policy engine:** prod 90d, staging 180d, dev 365d by default, with
  API-token (180d) and password (90d) caps and per-secret overrides
  (e.g. a 365d certificate). Effective policy = override, else the stricter
  of environment policy and kind cap — and the app shows which rule fired.
  **Unknown environment has no policy**: it is flagged
  *needs-classification*, never silently given the lax dev policy and never
  counted as ok — even with an override or exception.
- **Honest dates:** future or impossible dates (rotated before created)
  read *invalid/unknown*, never ok. Missing dates read *unknown*, never
  overdue and never ok.
- **Exceptions that expire:** an overdue secret can be covered only by an
  exception with a reason, an approver, and an expiry date. Expiry is a
  **local calendar date**: honored through that day, expired from the next
  local day — then the overdue finding returns automatically.
  No approver = not honored.
- **Findings in fix-first order:** needs-classification, invalid dates,
  overdue (CRITICAL for prod + critical / wide blast radius), expired
  exceptions, due within 14d, unknown age, auto-rotation off, no owner.
- **Rotation calendar:** everything due in the next 90 days, overdue first
  (real inventory only).
- **Rotation checklist per secret:** notify dependents → overlap new+old →
  deploy → **revoke the old credential** → verify → mark rotated.
- **Sample data is labelled and quarantined:** a banner marks the demo rows;
  they are excluded from totals, calendar, findings and exports, and are
  purged automatically when the first real secret is added/imported.
  *Clear sample data* and *Reset everything* are separate actions — neither
  destroys real inventory silently.

## Import / export

Paste into Data → Import; the format is detected:

- **Generic CSV/JSON** metadata (name, system, owner, environment, kind,
  created_at, last_rotated_at, policy_days, dependents, exception fields,
  evidence_url). Missing environment imports as **unknown**, never dev.
- **AWS IAM credential report CSV** — one record per console password and
  per active access key (last-changed / last-rotated, MFA state, password
  next-rotation → policy override). Environment unknown (IAM is global):
  classify after import.
- **AWS Secrets Manager `list-secrets` JSON** — name, created / last-rotated
  / last-changed, rotation enabled + `AutomaticallyAfterDays` override,
  environment/owner from tags. `SecretString`/`SecretBinary` from a pasted
  get-secret-value result are stripped and counted, never stored.
- **Azure Key Vault `az keyvault secret list` JSON** — name, vault,
  created/updated (updated is the last-rotated proxy, labelled as such),
  expiry, environment/owner from tags. A pasted `value` field is stripped
  and counted.
- **RotateWise JSON backup** — restores items + policies + audit log.
  Round-trips dates, dependents, exceptions, policy overrides and
  provenance exactly.

Re-importing **updates in place** (matched by name+system+environment;
an unknown-environment re-import matches your classified record and never
unclassifies it, wipes dependents/exceptions, or duplicates).

Exports: audit CSV (real inventory only, provenance column, formula-guarded)
and JSON backup. Exports are built from known metadata fields only.

## Secret-value refusal

Form validation rejects, and importers strip + count, value-shaped fields
(`value`, `password`, `secret_value`, `SecretString`, `api_key`,
`client_secret`, `private_key`, `token`, … — while metadata keys like
`secret_name` and `password_last_changed` are kept). Recognized value shapes
include AWS `AKIA…`/`ASIA…` ids, GitHub `ghp_` / `github_pat_`, GitLab
`glpat-`, `sk-…`, Stripe `sk_live_…`, `whsec_…`, Slack `xox…`/`xapp-…`,
Google `AIza…`, npm/PyPI/Hugging Face tokens, JWTs, bearer tokens,
private-key blocks, labelled `password=…` values, and URLs with embedded
passwords. ARNs are metadata and are not mistaken for values. Evidence
links must be http/https. The database schema has no column that can hold
a value. If a value was pasted into an import, rotate it — stripping here
does not un-paste it elsewhere.

## Stack

React + TypeScript (Capacitor Android, Tauri Windows) · Python FastAPI
companion in `server/` mirroring the same policy/refusal/import logic ·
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
garbage dates read as *unknown/invalid*, not as findings of ok. Cloud
imports are paste-in metadata snapshots, not live sync. Unsigned installers:
Windows SmartScreen “More info → Run anyway”, Android “Install unknown apps”.
