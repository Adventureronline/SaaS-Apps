# QuestDesk — App #15 (O36 Security Questionnaire Automation) v0.2.0

> Renamed QuestDesk (formerly AnswerLedger, briefly AnswerVault) in the v0.2 deep-fix pass. Folder, app identifier and v0.1 release history keep the old name for upgrade-in-place.


**Simple version:** a customer sends 200 security questions. QuestDesk answers only from your human-approved answer vault, with evidence links and confidence — and shows gaps as gaps, with the reason. It never invents an answer. No LLM.

Example: "Is data encrypted at rest?" matches the approved AES-256 answer (evidence + CISO approval + expiry). "Is data encrypted in transit?" matches the TLS answer — never the at-rest one. "Do you hold ISO 27001?" with no vault entry stays a gap for a human. An incident-response answer that expired 21 days ago is shown as an expired gap, not quietly reused.

## Features
- Import questions: paste one per line or CSV `Section,Question` (quoted commas, numbering and duplicates handled)
- Explainable keyword matching vs the approved vault: confidence % + High/Medium/Low label, matched terms shown, threshold 25%
  - One shared word can never look like high confidence; a close second match is flagged ambiguous and capped
  - Opposite-scope guard: transit questions never receive at-rest answers (and vice versa)
- Expired answers are never matched; expiring ≤30d flagged with countdown; re-running matching demotes approvals whose answer expired or was retired
- Gaps carry a reason: no approved answer / only an expired answer / weak match / answer expired / retired / reviewer-marked
- Filters (matched / approved / gaps / unanswered), ready-to-send coverage %, vault search, empty states with next steps
- Reviewer approve / mark gap; export filled questionnaire CSV (formula-guarded, expired answers blanked, gap reasons included)
- Answer vault: topic, answer, evidence link (http(s) only), owner, approver (required), expiry (past dates rejected), keywords
- SAMPLE data labelled, with dates generated relative to today (one expired, one expiring in 18 days) so it never goes stale
- JSON backup/restore (validated), printable dossier

## Download
Re-release under the QuestDesk name is pending (v0.2.0) — download links will be added with that release. Installers are unsigned (free-only): Windows SmartScreen "More info → Run anyway", Android install-anyway.

## Stack & architecture
React 19 + TypeScript + Vite (`src/App.tsx`, pure logic `src/lib.ts`, Vitest) · Capacitor 7 Android (`com.adventurer.questdesk`) · Tauri 2 / Rust Windows (`questdesk_lib`) · GitHub Actions APK + NSIS/MSI · local-first, no login.
Companion service `server/`: Python FastAPI (`/answers`, `/questions`, `/match`, `/gaps`, `/stale`, `/stats`, approve gate) with the same matching rules as the app + PostgreSQL `schema.sql` / SQLite fallback + Docker Compose (api + postgres:16). Run: `cd server && docker compose up --build`, docs http://localhost:8000/docs

Matching audit: 28 realistic SIG/CAIQ-style questions are pinned in `src/lib.test.ts` (9 must match the right answer, 19 must stay gaps — ISO/SOC 2/SSO/pentest/background-checks etc. must not borrow a nearby answer; "Are backups encrypted?" is an ambiguous gap, not a coin flip). The Python companion mirrors the same rules with its own audit test.

Honest limits: keyword matching, not semantic AI — confidence and matched terms are shown precisely so a human can judge; review is required before sending. Evidence links are recorded, not fetched/verified.
