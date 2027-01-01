# CredCensus — Credential Inventory

**Simple version:** a census of every credential that exists — who owns it, where it lives, what it can do. Metadata only, never the secret value.

App #28 in the SaaS-Apps series (Tier A). Download-only: Windows (Tauri) + Android (Capacitor), local-first, no login. **Zero LLM calls.** Distinct from RotateWise (rotation schedule): this is the coverage/ownership census.

## What it does
- Import credential inventory CSV/JSON (`name,type,owner,system,environment,scope,created,expiry,last_used,shared,status`; aliases accepted) or add manually. Bad rows skipped + counted, never guessed.
- **Secret values refused everywhere** (form, import, API): `sk-…`, `ghp_…`, `AKIA…`, private-key blocks, Bearer/JWT, long high-entropy tokens, and any `value`/`secret` field are rejected with a counted error and never stored.
- **Census map:** counts by owner/system/environment/type plus an owner × system matrix — ownerless credentials are visible at a glance.
- **Findings, every reason listed:** ownerless, expired, expiring ≤30 days, unused >90 days (unknown last-used = UNKNOWN, never counted unused), admin/wildcard scope (`admin`, `*`, `AdministratorAccess`, `root`), shared credential, prod credential with no expiry, duplicate name across systems, no created date. Revoked credentials are excluded from active findings.
- **Coverage score** with every deduction listed (rule × count × points) — never a mystery number; empty census scores "unknown", not 100.
- Audit CSV export (formula-guarded) + JSON backup. Sample data labelled SAMPLE with relative dates, replaced on first real import.

## Honest limits
The census is only as complete as the inventory you import — CredCensus cannot discover credentials you don't list, and it never contacts your providers or validates that a credential still works. Scope text is read as written; an unlisted permission is invisible. Last-used dates come from your import.

## Stack
React + TypeScript, Capacitor (Android, `com.adventurer.credcensus`), Tauri (Windows, `credcensus_lib::run()`), Python FastAPI companion in `server/` (PostgreSQL schema + SQLite fallback, Dockerfile + docker-compose).

## Run / test
```bash
npm ci && npm test && npm run build
cd server && pip install -r requirements-dev.txt && pytest
```

Downloads: public GitHub Release `credcensus-v0.1.0` (APK + Windows setup/MSI) — unsigned, so Windows SmartScreen: *More info → Run anyway*; Android: allow install from your browser/files app.
