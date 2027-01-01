# ScopeWhatIf — Agent Permission Simulator

**Simple version:** before giving an AI agent tools, simulate what it could do — every step gets ALLOW, NEEDS APPROVAL, or DENY with the reason traced. **It simulates, never executes.**

App #31 in the SaaS-Apps series (Tier A). Download-only: Windows (Tauri) + Android (Capacitor), local-first, no login.

## Quota design (read this first)
- **Core is zero-call**: deterministic simulation, fully offline, no LLM, no network. It never runs a tool, sends a message, or spends money — it only answers "what *would* happen".
- **Optional AI scenario suggestions are bring-your-own-key only**: your key + any OpenAI-compatible base URL + model. The key is masked, held in memory only (never stored, exported, or logged), and there is **no embedded key** in the download. A pre-run estimate (1 call, estimated input tokens, hard output-token cap) is shown before generating; suggestions are labelled **unverified** and enter the scenario only when you accept them.
- The FastAPI companion has **no key handling at all** — payloads containing key fields are rejected.

## What it does
- **Permissions:** tool, action (read/write/delete/send/pay/execute), resource pattern (`invoices/*`), environment (prod/staging/dev/any), max amount, max records, approval-required, explicit deny, enable/disable.
- **Scenario:** import steps CSV/JSON (`step,tool,action,resource,amount,records,environment`; aliases accepted, bad rows skipped + counted, never guessed) or add manually.
- **Simulator:** per-step ALLOW / NEEDS APPROVAL / DENY with trace reasons (matched rule, which limit). Rules: explicit deny overrides allow; unknown tool/action/environment = DENY; amount/records exactly at cap allowed, over cap escalates to NEEDS APPROVAL; **delete/send/pay/execute in prod is never plain ALLOW**; environment mismatch = DENY; uncapped pay needs approval.
- **Blast radius:** worst allowed/pending action, spend if allowed steps ran, pending spend, prod allowed counts, approval queue, and a 0–100 meter with every point explained. Empty scenario reads "unknown", never zero-risk.
- **What-if switches:** disable a tool, require approval, lower a cap — re-simulates instantly and diffs only the decisions that changed. Saved permissions are untouched.
- **Export:** Markdown/CSV simulation report, escaped and formula-guarded, containing no API key.
- Sample agent + scenario labelled SAMPLE, replaced on first real import/add.

## Honest limits
Simulation is only as complete as the permissions and steps you define — an unlisted tool is denied here, but a real agent runtime must enforce the same rules; ScopeWhatIf does not enforce anything in production. Resource patterns are simple `*` globs, not a policy language. AI suggestions are unverified text until you accept and simulate them.

## Stack
React + TypeScript, Capacitor (Android, `com.adventurer.scopewhatif`), Tauri (Windows, `scopewhatif_lib::run()`), Python FastAPI companion in `server/` (PostgreSQL schema + SQLite fallback, Dockerfile + docker-compose; `POST /simulate` mirrors the engine, logs decision counts only).

## Run / test
```bash
npm ci && npm test && npm run build
cd server && pip install -r requirements-dev.txt && pytest
```

Downloads: public GitHub Release `scopewhatif-v0.1.0` (APK + Windows setup/MSI) — unsigned, so Windows SmartScreen: *More info → Run anyway*; Android: allow install from your browser/files app.
