# ModelDocket — AI Model Inventory & Governance Register

App #004 of the SaaS 200 campaign (idea N137, Tier A). A downloadable,
local-first register that answers: **which AI models is this company actually
using, who approved them, and are any risky or forgotten?**

RenewWatch = certificates expiring. VersionDusk = APIs dying.
WaiverLedger = human permissions expiring. **ModelDocket = AI models nobody
is governing.**

## Download & install

**Direct downloads (v0.1.0, no sign-in needed):**

- **Android:** [app-debug.apk](https://github.com/Adventureronline/SaaS-Apps/releases/download/modeldocket-v0.1.0/app-debug.apk)
- **Windows:** [ModelDocket_0.1.0_x64-setup.exe](https://github.com/Adventureronline/SaaS-Apps/releases/download/modeldocket-v0.1.0/ModelDocket_0.1.0_x64-setup.exe)
  (or the [MSI](https://github.com/Adventureronline/SaaS-Apps/releases/download/modeldocket-v0.1.0/ModelDocket_0.1.0_x64_en-US.msi))

Release page: https://github.com/Adventureronline/SaaS-Apps/releases/tag/modeldocket-v0.1.0
Installers are unsigned (free-only campaign): Windows SmartScreen →
*More info → Run anyway*; Android → allow "install unknown apps".

## Features

- **Specimen cabinet:** every model a catalogue card — provider, pinned
  version, owner, purpose, data sensitivity (4-notch gauge), autonomy,
  approval seal (approved/conditional/proposed/retired), licence, deployment,
  review date with exact countdown, history log.
- **Live Hugging Face lookup (real input):** paste a model ID, get its real
  public licence, downloads, likes, last-modified and task from
  `huggingface.co/api/models/{id}` — no key, no token — and pre-fill the card.
  Bulk mode: paste a list of IDs/URLs, preview, catalogue. Gated/missing
  models return an honest error; nothing is invented.
- **Governance lint:** no owner, unapproved model touching confidential+
  data, overdue review, unknown/restrictive licence (e.g. non-commercial),
  high-risk use (hiring/credit/health/biometrics) without documented human
  oversight, unpinned version, stale upstream, duplicates. Review agenda
  ordered by severity.
- **Risk tier badge:** use-case × data sensitivity × autonomy heuristic —
  labelled as such, **not a compliance score or legal advice**.
- **Import/export:** CSV/JSON import with dry-run preview (imported approvals
  recorded as not verified), CSV export (formula-injection neutralized), JSON
  backup/restore, printable model dossier + full inventory.
- **Review alerts** 30/14/7/1 days before review dates (Android local
  notifications, web fallback), opt-in labelled samples, no login.

## Live proof

`docs/live-hf-proof.txt` (reproduce: `node scripts/hf-proof.mjs`), checked
2026-12-24: `sentence-transformers/all-MiniLM-L6-v2` licence apache-2.0,
137,589,996 downloads; `openai-community/gpt2` mit, 27,135,813 downloads;
`facebook/bart-large-cnn` mit. CORS reflects the app origin, so lookup works
inside the downloaded Windows/Android app. Unknown model → HTTP 401, shown
honestly in-app.

## Honest limits

- Public Hugging Face metadata only; ModelDocket cannot see a company's
  private deployments or API-provider models — register those manually.
- Lint and risk tiers are review prompts, not verdicts. A clean lint means
  "no configured rules triggered", not "acceptable risk".
- No identity verification: approval is a record, not an e-signature.
- Data lives on-device; move PC ↔ phone via JSON backup/restore.

## Develop

```bash
npm install
npm test        # vitest
npm run build   # tsc + vite
node scripts/hf-proof.mjs
```

## Stack
React + TypeScript + Vite · Capacitor (Android) · Tauri/Rust (Windows) ·
**Python + FastAPI companion API:** `server/` (Hugging Face metadata proxy,
governance-lint endpoint, Dockerfile; `server/tests/` pytest, HF mocked) ·
**PostgreSQL:** `db/schema.postgres.sql`, pgvector-ready for semantic model
search. Run API: `cd server && pip install -r requirements.txt &&
uvicorn app.main:app --reload` or `docker build -t modeldocket-api server`.
