# OutputAutopsy — AI Output Incident Autopsy

**Simple version:** when the AI output goes wrong in production, autopsy it properly — what happened, has it happened before, how long has the critical case been open, and did the fix actually stick?

App #30 in the SaaS-Apps series (Tier A). Download-only: Windows (Tauri) + Android (Capacitor), local-first, no login.

## Quota design (read this first)
- **Core is zero-call and fully offline.** Logging, repeat detection, aging, MTTR, trend and postmortem export never call a model and need no key.
- **Optional AI root-cause draft is bring-your-own-key only.** You enter your own key, an OpenAI-compatible base URL and a model. The key stays on your device, is masked in the UI, and is never exported or logged. **No key is embedded in this app.**
- Before generating, the app shows the estimate — **1 call**, estimated input/output tokens and cost at your editable prices — plus hard caps (max output tokens, max cost). Over cap = generation blocked.
- The result is labelled **“AI draft — unverified”** and never overwrites the human root cause.

## What it does
- Incident log: import CSV/JSON (aliases accepted, bad rows skipped + counted, never guessed) or add manually — date, model, prompt summary, bad vs expected output, category (hallucination / pii-leak / toxic / wrong-action / format / cost-runaway), severity sev1–sev4, users affected, detected by, status, root cause, fix, regression test, action items with due dates.
- **Repeat detection:** same category + same model ≥2 is flagged as a repeat.
- **Open-critical aging:** sev1/sev2 still open, days counted; future-dated incidents are flagged, never aged negative.
- **MTTR** for fixed/closed with recorded resolved dates (unknown when none recorded — never faked).
- Warnings: closed without a fix, fixed without a regression test, overdue action items, unknown category/severity recorded as unknown.
- Severity-weighted trend by week (sev1=8, sev2=4, sev3=2, sev4=1), counts by category/model/severity/status, timeline of case files.
- Postmortem Markdown export per incident + summary + JSON backup — fully escaped, http/https links only, your key stripped even if pasted into a field.
- Sample incidents labelled SAMPLE with relative dates, replaced on first real import/add.

## Honest limits
It autopsies what you record — it does not monitor your production traffic, judge output quality automatically, or verify a root cause. The AI draft is a hypothesis generator, not evidence. MTTR is only as honest as the resolved dates you enter.

## Stack
React + TypeScript, Capacitor (Android, `com.adventurer.outputautopsy`), Tauri (Windows, `outputautopsy_lib::run()`), Python FastAPI companion in `server/` (PostgreSQL schema + SQLite fallback, Dockerfile + docker-compose; server mirrors summary/repeat/aging and rejects key fields).

## Run / test
```bash
npm ci && npm test && npm run build
cd server && pip install -r requirements-dev.txt && pytest
```

Downloads: public GitHub Release `outputautopsy-v0.1.0` (APK + Windows setup/MSI) — unsigned, so Windows SmartScreen: *More info → Run anyway*; Android: allow install from your browser/files app.
