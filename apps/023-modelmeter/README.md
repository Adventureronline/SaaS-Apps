# ModelMeter — LLM Cost & Token Budget Controller (v0.2.0)

**Simple version:** your AI bill — which model, which feature, is eating it, and when do you hit budget?

App #23 in the SaaS-Apps series (Tier A, N139). Download-only: Windows (Tauri) + Android (Capacitor), local-first, no login. **Zero LLM calls** — quota engineering without burning quota.

## What it does
- Import real usage CSV/JSON (`date,model,feature,calls,input_tokens,cached_tokens,output_tokens`; aliases, Anthropic cache fields and nested `usage` objects accepted). Bad rows skipped + counted, never guessed. **Re-importing the same file adds nothing** — duplicates are detected by stable row identity and reported.
- **Cached-token shapes, stated plainly:** OpenAI reports cached tokens *inside* `input_tokens` (subset); Anthropic reports `cache_read_input_tokens`/`cache_creation_input_tokens` *extra on top of* `input_tokens` (additional). ModelMeter auto-detects (Anthropic fields, or cached > input), or you pick the shape at import; the mode is stored per row so costs never silently undercount. Cache-creation tokens price at the price table's cache-write rate, or the input rate if none is set.
- Cost by **model / feature / day**, budget burn-down, and an honest projection: recent (≤30-day) pace from priced rows only, month-to-date + pace × remaining days. **Stale data is labelled and not projected onto the current month**; unknown-model rows never extend the span or dilute the pace.
- **Switch saving:** same token counts repriced on another model (quality not measured — cheaper ≠ equal).
- **Pre-run estimator:** calls × tokens/call → cost before you spend quota.
- **Live prices:** one tap checks `https://openrouter.ai/api/v1/models` (no key, no usage data sent), shows source + checked-at provenance, and lets you apply/refresh the price table. If the check fails, the dated table stays and is labelled with its as-of dates — never shown as live. Unknown model = unknown cost until priced, never $0.
- **Edit/delete usage rows in place**, add rows by hand. SAMPLE data carries a banner, is excluded from real totals, labelled in exports, and cleared on first real import/add.
- Audit CSV (formula-guarded, sample-labelled) + JSON backup that **restores rows, prices, budget and settings** (round-trip tested; keys can never leak into an export — there are none).

Shipped prices checked 2026-12-05…2027-01-01 (see Prices tab sources). **Date-aware pricing (v0.1.1, preserved):** Gemini 3.8 Flash usage through 2026-12-31 prices at the promo $0.75/$3.75 (cached $0.075); from 2027-01-01 it prices at $1.50/$7.50 (cached $0.15), chosen by each row's date — December imports are not repriced, including after an OpenRouter refresh (prior rates are preserved). Claude Haiku 5.5 >100K prompts price higher — noted in-app, edit the rate.

## Honest limits
Token counts come from your import; no provider billing API, no API key embedded or needed. OpenRouter list prices are what OpenRouter charges, which can differ from a provider's direct price — every price stays dated, sourced and editable. Projection assumes the recent daily pace continues and says so.

## Stack
React + TypeScript, Capacitor (Android, `com.adventurer.modelmeter`), Tauri (Windows, `modelmeter_lib::run()`), Python FastAPI companion in `server/` mirroring the same pricing/projection/dedupe logic (PostgreSQL schema + SQLite fallback, Dockerfile + docker-compose).

## Run / test
```bash
npm ci && npm test && npm run build
cd server && pip install -r requirements-dev.txt && pytest
```

Downloads: public GitHub Release `modelmeter-v0.2.0` (APK + Windows setup/MSI) — unsigned, so Windows SmartScreen: *More info → Run anyway*; Android: allow install from your browser/files app.
