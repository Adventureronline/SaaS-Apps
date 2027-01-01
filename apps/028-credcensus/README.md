# CredCensus — Credential Inventory

**Simple version:** a census of every credential that exists — who owns it, where it lives, what it can do. Metadata only, never the secret value.

App #28 in the SaaS-Apps series (Tier A). Download-only: Windows (Tauri) + Android (Capacitor), local-first, no login. **Zero LLM calls.** Distinct from RotateWise (rotation schedule): this is the coverage/ownership census.

## What it does
- Import credential inventory CSV/JSON (`name,type,owner,system,environment,scope,created,expiry,last_used,shared,status`; aliases accepted), add manually, or **edit in place** (fix owner/expiry without delete + re-add). Re-importing the same credential (name + system + environment) updates it instead of double-counting. Bad rows skipped + counted, never guessed; impossible dates (`2026-02-31`) are rejected, never rolled over.
- **Provider metadata imports, recognised automatically:** AWS IAM credential-report CSV (`user`, `password_enabled`, `access_key_1_active`, `access_key_1_last_rotated`, `access_key_1_last_used_date`, … → one census row per console password / access key / signing certificate; owner = the IAM user, environment unknown, root = admin scope) and GCP service-account keys list JSON (`{keys:[{name,validAfterTime,validBeforeTime,keyType}]}`; key id truncated to its last 8 chars). A downloaded GCP key *file* contains `private_key` and is refused — import the keys list instead.
- **Secret values refused everywhere** (form, import, API), in **any** field (name/scope/owner/…): secret-named columns/fields (`password`, `api_key`, `access_token`, `secret`, `private_key`, `client_secret`, …) and secret-shaped values (`sk_live_…`, `sk-…`, `ghp_…`, `AKIA…`, private-key blocks, Bearer/JWT, hex tokens ≥32 chars, long `-`/`_`-segmented tokens) are rejected with a counted error, never stored, never exported. Metadata lookalikes (`password_enabled`, `private_key_id`) are not secrets and pass.
- **Census map:** counts by owner/system/environment/type plus an owner × system matrix — ownerless credentials are visible at a glance. Each row shows its provenance (source + imported date).
- **Findings, every reason listed:** ownerless, expired, expiring ≤30 days, unused >90 days (unknown last-used = UNKNOWN, never counted unused), admin/wildcard scope, shared credential, prod credential with no expiry, duplicate name across systems, no created date. Revoked credentials are excluded from active findings. Admin scope: bare `*`, `*:*` or a service wildcard (`s3:*`) flags as full wildcard; a resource wildcard (`arn:…:bucket/*`), domain wildcard (`*.example.com`) and negations (`non-admin`, `not admin`, `no admin access`) do **not**.
- **Coverage score scaled by census size:** `score = 100 − Σ(weight × affected ÷ active)`, weights sum to 100 (expired 20, admin/ownerless 15, shared/prod-no-expiry 10, unused/duplicate 8, expiring/no-created 7), every deduction listed with count, share and points — the same proportions score the same at 10 credentials or 10,000, so it never saturates to 0 just because the census is large. Empty census scores "unknown", not 100.
- Audit CSV export (formula-guarded) + JSON backup that **restores via Import** (round-trip tested) + expiry `.ics`. Sample rows carry the SAMPLE label in the data itself and in every export, are purged on your first real import/add, and never mix with real data. Clear-all and restore-sample are in the inventory.

## Honest limits
The census is only as complete as the inventory you import — CredCensus cannot discover credentials you don't list, and it never contacts your providers or validates that a credential still works. Scope text is read as written; an unlisted permission is invisible. Last-used dates come from your import. IAM/GCP imports carry no environment or permission detail beyond what those reports contain (shown as unknown, never guessed).

## Stack
React + TypeScript, Capacitor (Android, `com.adventurer.credcensus`), Tauri (Windows, `credcensus_lib::run()`), Python FastAPI companion in `server/` (PostgreSQL schema + SQLite fallback, Dockerfile + docker-compose) mirroring the same refusal/findings/score/import rules.

## Run / test
```bash
npm ci && npm test && npm run build
cd server && pip install -r requirements-dev.txt && pytest
```

Downloads: public GitHub Release `credcensus-v0.2.0` (APK + Windows setup/MSI) — unsigned, so Windows SmartScreen: *More info → Run anyway*; Android: allow install from your browser/files app.
