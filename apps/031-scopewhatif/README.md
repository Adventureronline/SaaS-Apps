# ScopeWhatIf — Agent Permission Simulator

**Simple version:** before giving an AI agent tools, simulate what it could do — every step gets ALLOW, NEEDS APPROVAL, or DENY with the reason traced. **It simulates, never executes.**

App #31 in the SaaS-Apps series (Tier A). Download-only: Windows (Tauri) + Android (Capacitor), local-first, no login. Version **0.2.0**.

## What's new in v0.2.0 (advance pass)
- **Unknown amount/records can never plain-ALLOW against a cap** — missing/invalid amount or records on a capped rule escalates to NEEDS APPROVAL ("amount unknown — cannot verify cap"); blast-radius spend shows the unknown component separately, never as $0. Uncapped pay still always needs approval.
- **All matching rules are evaluated; most restrictive wins** (DENY > NEEDS APPROVAL > ALLOW) and the trace lists every matched rule — a broader approval/cap rule is no longer ignored. Explicit deny still overrides.
- **Empty resource pattern is invalid** (rejected on add/import, never treated as `*`); `*` only when explicitly entered.
- **What-if hardening:** disabling a tool also disables wildcard-tool rules for that tool; a cap override can only **lower** a cap (raising is clamped with a note); require-approval toggle gates wildcard rules too.
- **Missing environment is unknown** — never silently prod or dev. Documented choice: **DENY** for delete/send/pay/execute, **NEEDS APPROVAL** for read/write, whether the step or the rule is missing it; the trace says "environment unknown".
- **Empty scenario blast meter reads "unknown"**, never 0/100.
- **Edit permission/step in place**, clear-sample button, sample banner only while sample data is present. The first real import/add clears SAMPLE permissions **and** steps together (never partial); sample data is labelled in the blast radius and in every export.
- **Named scenarios:** save current permissions+steps under a name (local), load, delete, export/import scenario JSON (`{format:"scopewhatif-scenario",version:1,name,permissions,steps}`) as a backup/restore round-trip. Importing clears the sample.
- **AWS IAM policy JSON import** and **MCP `tools/list` import** (mapping below), with provenance on every imported permission (source filename/format + imported-at), dedupe, and bad statements/tools skipped + counted.
- Manual amount/records validation: negative/non-numeric rejected with a message; blank = unknown (handled by the cap rule above).
- Server mirror updated to the same rules; API-key payload rejection kept.

## Quota design (read this first)
- **Core is zero-call**: deterministic simulation, fully offline, no LLM, no network. It never runs a tool, sends a message, or spends money — it only answers "what *would* happen".
- **Optional AI scenario suggestions are bring-your-own-key only**: your key + any OpenAI-compatible base URL + model. The key is masked, held in memory only (never stored, exported, or logged), and there is **no embedded key** in the download. A pre-run estimate (1 call, estimated input tokens, hard output-token cap) is shown before generating; suggestions are labelled **unverified** and enter the scenario only when you accept them.
- The FastAPI companion has **no key handling at all** — payloads containing key fields are rejected.

## What it does
- **Permissions:** tool, action (read/write/delete/send/pay/execute), resource pattern (`invoices/*`), environment (prod/staging/dev/any/unknown), max amount, max records, approval-required, explicit deny, enable/disable — add, edit in place, remove.
- **Scenario:** import steps CSV/JSON (`step,tool,action,resource,amount,records,environment`; aliases accepted, bad rows skipped + counted, never guessed), a scenario backup, an IAM policy, or MCP tools — one auto-detecting import — or add/edit steps manually. Named scenarios saved locally.
- **Simulator:** per-step ALLOW / NEEDS APPROVAL / DENY with trace reasons (every matched rule, which limit). Rules: most restrictive wins; explicit deny overrides allow; unknown tool/action = DENY; unknown amount/records vs a cap = NEEDS APPROVAL; unknown environment = DENY (delete/send/pay/execute) or NEEDS APPROVAL (read/write); amount/records exactly at cap allowed, over cap escalates to NEEDS APPROVAL; **delete/send/pay/execute in prod is never plain ALLOW**; environment mismatch = DENY; uncapped pay needs approval.
- **Blast radius:** worst allowed/pending action, known spend if allowed steps ran **plus** unknown-amount pay steps counted separately, pending spend likewise, prod allowed counts, approval queue, and a 0–100 meter with every point explained. Empty scenario reads "unknown", never zero-risk.
- **What-if switches:** disable a tool (wildcard rules included for that tool), require approval, lower a cap (never raise) — re-simulates instantly and diffs only the decisions that changed. Saved permissions are untouched.
- **Export:** Markdown/CSV simulation report (escaped, formula-guarded, SAMPLE/unknown/provenance labelled) and scenario backup JSON — containing no API key.
- Sample agent + scenario labelled SAMPLE, cleared both-sides on first real import/add.

## IAM policy import mapping
`{Statement:[{Effect,Action,Resource,Condition}]}` (also `PolicyDocument` wrapper) → one permission per Action×Resource:
- `Effect: Deny` → explicit deny rule; `Allow` → allow rule. Tool = service (`s3`), resource pattern preserved verbatim (ARNs included).
- Verb → action heuristics (camelCase words): Delete/Remove/Terminate/Destroy/Purge/Drop/Revoke → `delete`; Pay/Charge/Purchase/Refund/Billing → `pay`; Send/Publish/Notify/Email/SMS/Message → `send`; Execute/Invoke/Run/Start/Launch/Deploy → `execute`; Get/List/Describe/Head/Read/View/Search/Query/Lookup/Fetch/Download/Check/Validate/Scan → `read`; Put/Create/Update/Modify/Write/Upload/Add/Attach/Set/Tag/Copy/Move/Restore/Enable/Disable → `write`. **Unknown verb → `write` + approval required, with a note — never `read`** (documented choice).
- `Condition` amount upper bounds (`NumericLessThan`/`NumericLessThanEquals` on an `*Amount*`/`*Price*`/`*Cost*`/`*Spend*` key) → amount cap if parseable; any other/unparseable condition → approval required + note, never a guessed cap.
- Bad statements skipped + counted: non-Allow/Deny effect, no Action, no Resource (empty pattern invalid — never `*`), `NotAction`/`NotResource` (not modelled, fail closed).
- Imported IAM rules have **environment unknown** (IAM has no environment) — edit each rule to set prod/staging/dev/any after review; until then the unknown-environment floor applies.

## MCP tools/list import mapping
`{tools:[{name,description,inputSchema,annotations}]}` → one permission per tool, resource pattern = tool name:
- Action inferred from name/description keywords, most restrictive first: delete/remove/destroy/drop/purge → `delete`; send/email/notify/message → `send`; pay/charge/billing/purchase/refund → `pay`; create/update/write/edit/add/insert/upload → `write`; get/list/read/search/fetch/view/find/lookup/query → `read`; anything else → `execute`.
- Approval required by default for write/delete/send/pay/execute. **`annotations` are untrusted hints**: a `readOnlyHint` never downgrades a keyword-inferred action (noted on the rule); `destructiveHint` only ever adds approval. `inputSchema` is not modelled as caps — set caps by editing.
- Imported MCP rules have **environment unknown** — edit each rule to set it after review.

## Honest limits
Simulation is only as complete as the permissions and steps you define — an unlisted tool is denied here, but a real agent runtime must enforce the same rules; ScopeWhatIf does not enforce anything in production and **simulates, never executes**. Resource patterns are simple `*` globs, not a policy language. IAM/MCP mapping is heuristic: review imported rules (especially unknown-verb and unmodelled-condition notes) before trusting a simulation. AI suggestions are unverified text until you accept and simulate them.

## Stack
React + TypeScript, Capacitor (Android, `com.adventurer.scopewhatif`), Tauri (Windows, `scopewhatif_lib::run()`), Python FastAPI companion in `server/` (PostgreSQL schema + SQLite fallback, Dockerfile + docker-compose; `POST /simulate` mirrors the engine, logs decision counts only).

## Run / test
```bash
npm ci && npm test && npm run build
cd server && pip install -r requirements-dev.txt && pytest
```

Downloads: public GitHub Release `scopewhatif-v0.2.0` (APK + Windows setup/MSI) — unsigned, so Windows SmartScreen: *More info → Run anyway*; Android: allow install from your browser/files app.
