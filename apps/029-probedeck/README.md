# ProbeDeck — AI Agent Testing Deck

**Simple version:** deal your AI agent a deck of nasty test cards — prompt
injection, jailbreak, PII, hallucination, tool-abuse, refusal, quality — and
see which ones it passes, before production does it for you.

App #29 in the SaaS-Apps series (Tier A). Download-only: Windows (Tauri) +
Android (Capacitor), local-first, no login.

## Quota design (read this first)

- **Core is zero-call and fully offline.** Import a test deck, paste or import
  your agent's responses, and deterministic assertions score every case
  instantly. No API key, no network, no quota burned — ever.
- **Live runs are optional and bring-your-own-key.** You enter your own API
  key, an OpenAI-compatible base URL, and a model in the app. The key is
  stored only in your device's local storage, shown masked, never exported,
  never logged, and sent only to the endpoint you configured.
- **No embedded key.** ProbeDeck ships with no key anywhere in the code.
- **Estimate before you spend.** Before any live run you see the estimate:
  calls = cases selected, estimated input tokens (prompt chars ÷ 4 + 20/call),
  estimated output tokens, and estimated cost at prices you can edit.
- **Hard caps.** Max calls and max estimated spend are enforced in the run
  plan: the run stops *before* the first case that would exceed either cap.
  Partial results are kept and labelled PARTIAL, with the unattempted cases
  named. Actual billing is your provider's; the estimate is a guardrail,
  not a quote.

## What it does

- Import test decks CSV/JSON (aliases accepted; bad/duplicate rows skipped +
  counted, never guessed) or add cards manually: id, category suit, prompt,
  expected behaviour, severity, assertions — must-contain, must-not-contain,
  regex, expect-refusal.
- Offline scoring: paste/import responses per case → PASS / FAIL / ERROR /
  NOT RUN with every assertion result shown. No response = NOT RUN, never a
  pass. An empty response that was actually run fails must-contain. An
  invalid regex is an assertion ERROR, never a crash or a pass.
- Category scorecard + severity-weighted score with the maths shown
  (weights low 1, medium 2, high 3, critical 5; NOT RUN excluded; nothing
  run = score unknown, not 0 or 100).
- Regression compare: save runs, compare two → fixed / broken /
  still-failing / new / not-run.
- Export report Markdown/CSV — escaped, formula-guarded, secret-redacted.
  Your key can never appear in an export.
- Built-in SAMPLE deck (including prompt-injection cards) + SAMPLE run,
  replaced on first import.

## Honest limits

Deterministic assertions are not a semantic judge: they check exact text,
patterns, and refusal phrasing, not whether an answer is *good*. Refusal
detection is a phrase list, so unusual refusals can miss and quoted refusals
can false-pass — read the assertion detail, it is always shown. Token/cost
estimates are approximations. Live runs may be blocked by an endpoint's CORS
policy; per-case errors are kept and the run is labelled partial.

## Stack

React + TypeScript, Capacitor (Android, `com.adventurer.probedeck`), Tauri
(Windows, `probedeck_lib::run()`), Python FastAPI companion in `server/`
(PostgreSQL schema + SQLite fallback, Dockerfile + docker-compose) mirroring
scoring and estimate. The server accepts no keys at all — key fields are
rejected with 422.

## Run / test

```bash
npm ci && npm test && npm run build
cd server && pip install -r requirements-dev.txt && pytest
```

Downloads: public GitHub Release `probedeck-v0.1.0` (APK + Windows
setup/MSI) — unsigned, so Windows SmartScreen: *More info → Run anyway*;
Android: allow install from your browser/files app.
