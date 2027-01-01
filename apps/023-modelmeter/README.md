# ModelMeter — LLM Cost & Token Budget Controller

**Simple version:** your AI bill — which model, which feature, is eating it, and when do you hit budget?

App #23 in the SaaS-Apps series (Tier A, N139). Download-only: Windows (Tauri) + Android (Capacitor), local-first, no login. **Zero LLM calls** — quota engineering without burning quota.

## What it does
- Import real usage CSV/JSON (`date,model,feature,calls,input_tokens,cached_tokens,output_tokens`; aliases accepted). Bad rows skipped + counted, never guessed.
- Cost by **model / feature / day**, budget burn-down, projected month-end at current daily pace.
- **Switch saving:** same token counts repriced on another model (quality not measured — cheaper ≠ equal).
- **Pre-run estimator:** calls × tokens/call → cost before you spend quota.
- **Dated, editable pricing** ($/1M tokens, source-linked). Prices >60 days old flagged stale, never shown as current. Unknown model = unknown cost until you add a price.
- Audit CSV (formula-guarded) + JSON backup. Sample data labelled SAMPLE, replaced on first real import.

Shipped prices checked 2026-12-05…2027-01-01 (see Prices tab sources). **v0.1.1 date-aware pricing:** Gemini 3.8 Flash usage through 2026-12-31 prices at the promo $0.75/$3.75 (cached $0.075); from 2027-01-01 it prices at $1.50/$7.50 (cached $0.15), chosen by each row's date — December imports are not repriced. Claude Haiku 5.5 >100K prompts price higher — noted in-app, edit the rate.

## Honest limits
Token counts come from your import; no provider billing API in v1, no API key embedded or needed. Projection assumes the imported daily pace continues.

## Stack
React + TypeScript, Capacitor (Android, `com.adventurer.modelmeter`), Tauri (Windows, `modelmeter_lib::run()`), Python FastAPI companion in `server/` (PostgreSQL schema + SQLite fallback, Dockerfile + docker-compose).

## Run / test
```bash
npm ci && npm test && npm run build
cd server && pip install -r requirements-dev.txt && pytest
```

Downloads: public GitHub Release `modelmeter-v0.1.1` (APK + Windows setup/MSI) — unsigned, so Windows SmartScreen: *More info → Run anyway*; Android: allow install from your browser/files app.
