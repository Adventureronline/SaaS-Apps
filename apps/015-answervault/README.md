# QuestDesk — App #15 (O36 Security Questionnaire Automation) v0.3.0

> Renamed QuestDesk (formerly AnswerLedger, briefly AnswerVault) in the v0.2.0 deep-fix pass. Folder, app identifier and v0.1 release history keep the old name for upgrade-in-place. (Historical version references in this note only.)

**Simple version:** a customer sends 200 security questions (usually as an Excel SIG/CAIQ file). QuestDesk imports that file, answers only from your human-approved answer vault, with evidence links and confidence — and shows gaps as gaps, with the reason. It never invents an answer. No LLM.

Example: "Is data encrypted at rest?" matches the approved AES-256 answer (evidence + CISO approval + review date). "Is data encrypted in transit?" matches the TLS answer — never the at-rest one. "Do you hold ISO 27001?" with no vault entry stays a gap for a human. An incident-response answer that went stale 21 days ago is shown as a stale gap, not quietly reused.

## Features
- **Excel import/export (v0.3.0):** import SIG/CAIQ `.xlsx`/`.xls` directly (SheetJS, loaded on demand) — header row detected (Question / Domain / Control ID / Assigned To / Due Date …), best sheet picked, answers already in the file kept only as **unapproved drafts**, never vault answers. Export the filled questionnaire as `.xlsx` or CSV. Paste / CSV `Section,Question` import still works (quoted commas, numbering, duplicates handled)
- **Starter question sets (v0.3.0):** CAIQ-style (16 domains) and NIST CSF-style (14 questions) built-in paraphrases — blank, unapproved answers, labelled STARTER. A checklist, not official CSA/NIST questionnaires and not sample answers
- **Sample honesty (v0.3.0):** first real import/add/starter load auto-clears the SAMPLE vault + questions; sample never counts in coverage (sample-only coverage reads "unknown", never 0%/100%), sample answers can never match real questions, and any sample rows still present are labelled `SAMPLE` in exports
- **No answer is approved forever (v0.3.0):** an answer with no expiry date goes stale after the **default 365-day review policy** from approval; unknown freshness (no expiry, no approval date) is never matched or exported as approved
- **Edit-in-place + version history (v0.3.0):** edit questions (wording edit clears its match) and answers; rewording an answer keeps the previous wording with changed-by/at, viewable in the vault, and restarts the review clock
- **Assignment & deadlines (v0.3.0):** assignee + deadline per question (imported from Excel or set in Edit/assign), OVERDUE flag in desk/review/exports (approved questions are never overdue)
- **Provenance (v0.3.0):** every question/answer shows source + imported-at; re-importing the same file/paste dedupes instead of double-counting
- Explainable keyword matching vs the approved vault: confidence % + High/Medium/Low label, matched terms shown, threshold 25%
  - One shared word can never look like high confidence; a close second match is flagged ambiguous and capped
  - Opposite-scope guard: transit questions never receive at-rest answers (and vice versa)
- Stale answers are never matched; review due ≤30d flagged; re-running matching demotes approvals whose answer went stale or was retired
- Gaps carry a reason: no approved answer / only a stale answer / weak match / answer stale / retired / reviewer-marked
- Filters (matched / approved / gaps / unanswered / overdue), ready-to-send coverage % over real questions only, vault search, empty states with next steps
- Reviewer approve / mark gap; export filled questionnaire XLSX/CSV (formula-guarded, `javascript:` evidence stripped in UI and exports, stale answers blanked, gap reasons included)
- Answer vault: topic, answer, evidence link (http(s) only), owner, approver (required), expiry (past dates rejected; blank = 365-day review policy), keywords
- SAMPLE data labelled, with dates generated relative to today (one stale, one expiring in 18 days) so it never goes stale
- JSON backup/restore (validated + sanitised, round-trip tested incl. history/provenance/assignment), printable dossier

## Download
Re-release under the QuestDesk name is pending (v0.3.0) — download links will be added with that release. Installers are unsigned (free-only): Windows SmartScreen "More info → Run anyway", Android install-anyway.

## Stack & architecture
React 19 + TypeScript + Vite (`src/App.tsx`, pure logic `src/lib.ts`, Vitest) · SheetJS `xlsx` for Excel import/export, dynamically imported so it stays out of the main bundle · Capacitor 7 Android (`com.adventurer.answervault`) · Tauri 2 / Rust Windows (`questdesk_lib`) · GitHub Actions APK + NSIS/MSI · local-first, no login.
Companion service `server/`: Python FastAPI (`/answers` incl. `PUT` edit + `/history`, `/questions` with dedupe + assignee/deadline, `/match`, `/gaps`, `/stale`, `/overdue`, `/stats` with unknown coverage as `null`, approve gate) with the same matching + default-review rules as the app + PostgreSQL `schema.sql` / SQLite fallback + Docker Compose (api + postgres:16). Run: `cd server && docker compose up --build`, docs http://localhost:8000/docs

Matching audit: 28 realistic SIG/CAIQ-style questions are pinned in `src/lib.test.ts` (9 must match the right answer, 19 must stay gaps — ISO/SOC 2/SSO/pentest/background-checks etc. must not borrow a nearby answer; "Are backups encrypted?" is an ambiguous gap, not a coin flip). The Python companion mirrors the same rules with its own audit test. Advance-pass tests add: sample purge/coverage, default-review staleness, a real generated `.xlsx` fixture imported and an exported `.xlsx` re-parsed (formula/`javascript:` neutralised), starter sets, overdue, version history, backup round-trip + hostile restore.

Honest limits: keyword matching, not semantic AI — confidence and matched terms are shown precisely so a human can judge; review is required before sending. Evidence links are recorded, not fetched/verified. Starter sets are paraphrases, not the official CAIQ/NIST questionnaires.
