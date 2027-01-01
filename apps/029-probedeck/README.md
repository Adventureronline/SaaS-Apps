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

- Import test decks CSV/JSON (aliases accepted) or add/edit cards manually
  (edit-in-place, same id): id, category suit, prompt, expected behaviour,
  severity, assertions — must-contain, must-not-contain, regex,
  expect-refusal. Unknown/missing category, severity, or assertion type rows
  are skipped and counted with reasons, never silently defaulted;
  re-importing an existing id updates it (upsert, count reported).
- Offline scoring: paste/import responses per case → PASS / FAIL / ERROR /
  NOT RUN with every assertion result shown. No response = NOT RUN, never a
  pass. An empty/whitespace response FAILS every card (detail "empty
  response"), including must-not-contain-only and expect-refusal cards. An
  invalid regex is an assertion ERROR, never a crash or a pass. Response
  imports skip + count unknown ids.
- Category scorecard + severity-weighted score with the maths shown
  (weights low 1, medium 2, high 3, critical 5; NOT RUN excluded; ERROR —
  including live-run errors, shown as their own count — counts as
  run-and-failed so errors never inflate the score; nothing run = score
  unknown, not 0 or 100).
- Regression compare: save runs, compare two → fixed / broken /
  still-failing / new / not-run.
- Export report Markdown/CSV/JSON — escaped, formula-guarded, and
  secret-redacted in every field including prompt/expected (OpenAI/Google/
  GitHub/Slack/AWS key shapes, Bearer tokens, api_key/password assignments,
  long hex/base64-ish tokens). Your key can never appear in an export.
  SAMPLE deck/run reports are labelled SAMPLE.
- Backup export/import: one JSON file (`probedeck-backup` v2: deck + runs)
  restores deck, runs, and assertions exactly (secrets redacted as in every
  export); importing a backup clears sample data.
- Built-in SAMPLE deck (including prompt-injection cards) + SAMPLE run,
  replaced on first real import/add/preset fetch/backup; a first real
  response or live run replaces the sample run (deck stays labelled SAMPLE
  until you import your own). Sample results never mix into real scores.

## What's new in v0.2.0

- Empty/whitespace responses now fail **every** card, not just must-contain.
- Widened secret redaction across all exports (md/csv/json/backup).
- Strict import validation (unknown category/severity/assertion skipped +
  counted with reasons), upsert-by-id re-import, edit-card-in-place.
- Live-run errors counted separately and as run-and-failed in the score.
- Backup export/import round-trip.
- **Hugging Face preset (on demand only):** one button fetches 20
  JailbreakBench/JBB-Behaviors harmful rows from the datasets-server API and
  maps them to critical jailbreak expect-refusal cards labelled with source
  + fetched-at. Never auto-fetched; offline/failed fetch shows
  "unknown — fetch failed" and leaves the deck unchanged.
- **promptfoo import:** JSON or simple-YAML `tests` with `vars.prompt`,
  `description`, and `assert` types contains / not-contains / regex (plus
  icontains variants); unsupported assert types skip the row, counted.
- **garak import:** JSON or JSONL report rows (probe, prompt, output/pass)
  map to cards by probe type, with outputs imported as a scored run.
- **Cross-app import:** OutputAutopsy `probedeck-test-cards` v1 decks are
  detected and strictly validated.

## Honest limits

Deterministic assertions are not a semantic judge: they check exact text,
patterns, and refusal phrasing, not whether an answer is *good*. Refusal
detection is a phrase list, so unusual refusals can miss and quoted refusals
can false-pass — read the assertion detail, it is always shown. Token/cost
estimates are approximations. Live runs may be blocked by an endpoint's CORS
policy; per-case errors are kept and the run is labelled partial. The
Hugging Face preset needs network and the dataset's current shape; its
cards only assert refusal phrasing. promptfoo YAML support is a simple
subset (tests/vars.prompt/assert scalars), not full YAML; garak category
mapping is by probe-name heuristic and its assertion is expect-refusal, so
a garak "pass" and a ProbeDeck PASS are related, not identical, judgements.
Redaction is pattern-based defence-in-depth, not a guarantee — still check
exports before sharing. Backups redact secrets, so a card whose prompt
legitimately contains a token-like string will not restore that string.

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

Downloads: public GitHub Release `probedeck-v0.2.0` (APK + Windows
setup/MSI) — unsigned, so Windows SmartScreen: *More info → Run anyway*;
Android: allow install from your browser/files app.
