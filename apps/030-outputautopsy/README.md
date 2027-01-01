# OutputAutopsy — AI Output Incident Autopsy

**Simple version:** when the AI output goes wrong in production, autopsy it properly — what happened, has it happened before, how long has the critical case been open, and did the fix actually stick?

App #30 in the SaaS-Apps series (Tier A). Download-only: Windows (Tauri) + Android (Capacitor), local-first, no login.

## What's new in v0.2.0
- **Full case workflow:** edit any incident in place (every field, including root cause, fix, regression test and action items), delete with confirmation, and move status open → investigating → fixed → closed (plus reopen). Entering fixed/closed stamps the resolved date; reopening clears it.
- **Backup restore fixed:** the exported JSON backup re-imports 100% (round-trip tested), and legacy v0.1 backups (`exportedIncidents` shape) still restore.
- **Re-import dedupe:** duplicate ids upsert instead of duplicating (no false repeat groups), with an import report — added / updated / skipped.
- **Stricter validation:** impossible dates (2027-02-31) are rejected, never rolled over; a future resolved date is flagged and excluded from MTTR; negative/non-numeric users-affected is unknown, never 0.
- **Tool import aliases:** Langfuse, LangSmith, Sentry, PagerDuty and Jira CSV/JSON exports map onto incidents (title/summary/name, created/start_time/first_seen, level/urgency/priority → severity, triggered/acknowledged/unresolved/to-do → status).
- **AI Incident Database seed:** an on-demand button fetches public incidents from incidentdatabase.ai, labelled with source + fetch time (never sample, never auto-fetched). Honest limit: the public REST shape is not guaranteed and the GraphQL API may require an account — if the fetch fails the app says "unknown — fetch failed" and your data is unchanged. Imported seeds keep category/severity/status unknown for you to classify.
- **ProbeDeck cross-app export:** per-incident and export-all buttons download `probedeck-test-cards` JSON — each incident becomes a regression test card (must-not-contain the bad output's first line, or must-contain the expected snippet when there is no bad output), with category/severity mapped and secrets redacted.
- **Exports hardened:** postmortems call out repeat incidents and source provenance; any key-like string (not just your current key) is stripped from every export; SAMPLE data is labelled in the UI and in every file, and the first real add/import/fetch replaces the sample automatically.

## Quota design (read this first)
- **Core is zero-call and fully offline.** Logging, repeat detection, aging, MTTR, trend and postmortem export never call a model and need no key. (The AI Incident Database seed is a separate, user-triggered public-data fetch — no key, no user data sent.)
- **Optional AI root-cause draft is bring-your-own-key only.** You enter your own key, an OpenAI-compatible base URL and a model. The key stays on your device, is masked in the UI, and is never exported or logged. **No key is embedded in this app.**
- Before generating, the app shows the estimate — **1 call**, estimated input/output tokens and cost at your editable prices — plus hard caps (max output tokens, max cost). Over cap = generation blocked.
- The result is labelled **“AI draft — unverified”** and never overwrites the human root cause.

## What it does
- Incident log: import CSV/JSON (aliases accepted, bad rows skipped + counted, never guessed) or add manually — date, model, prompt summary, bad vs expected output, category (hallucination / pii-leak / toxic / wrong-action / format / cost-runaway), severity sev1–sev4, users affected, detected by, status, root cause, fix, regression test, action items with due dates.
- **Repeat detection:** same category + same model ≥2 is flagged as a repeat, including in the exported postmortem.
- **Open-critical aging:** sev1/sev2 still open, days counted; future-dated incidents are flagged, never aged negative.
- **MTTR** for fixed/closed with recorded resolved dates (unknown when none recorded — never faked; future resolved dates excluded).
- Warnings: closed without a fix, fixed without a regression test, overdue action items, unknown category/severity recorded as unknown.
- Severity-weighted trend by week (sev1=8, sev2=4, sev3=2, sev4=1), counts by category/model/severity/status, timeline of case files.
- Postmortem Markdown export per incident + summary + JSON backup + ProbeDeck test cards — fully escaped, http/https links only, key-like strings stripped even if pasted into a field.
- Sample incidents labelled SAMPLE with relative dates, replaced on first real import/add/fetch.

## Honest limits
It autopsies what you record — it does not monitor your production traffic, judge output quality automatically, or verify a root cause. The AI draft is a hypothesis generator, not evidence. MTTR is only as honest as the resolved dates you enter. The AI Incident Database seed depends on that site's public endpoints staying reachable without an account; treat a failed fetch as "unknown", not as "no incidents exist".

## Stack
React + TypeScript, Capacitor (Android, `com.adventurer.outputautopsy`), Tauri (Windows, `outputautopsy_lib::run()`), Python FastAPI companion in `server/` (PostgreSQL schema + SQLite fallback, Dockerfile + docker-compose; server mirrors summary/repeat/aging, lifecycle transitions, edit/delete, upsert dedupe and backup export/import, and rejects key fields).

## Run / test
```bash
npm ci && npm test && npm run build
cd server && pip install -r requirements-dev.txt && pytest
```

Downloads: public GitHub Release `outputautopsy-v0.2.0` (APK + Windows setup/MSI) — unsigned, so Windows SmartScreen: *More info → Run anyway*; Android: allow install from your browser/files app.
