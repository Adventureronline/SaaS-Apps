# ModelDocket — AI Model Inventory & Governance Register

App #004 of the SaaS 200 campaign (idea N137, Tier A). A downloadable,
local-first register that answers: **which AI models is this company actually
using, who approved them, and are any risky or forgotten?**

RenewWatch = certificates expiring. VersionDusk = APIs dying.
WaiverLedger = human permissions expiring. **ModelDocket = AI models nobody
is governing.**

![ModelDocket specimen cabinet with labelled samples](docs/screenshots/modeldocket-desktop.png)
![ModelDocket on mobile](docs/screenshots/modeldocket-mobile.png)

## Download & install

**Direct downloads (v0.3.0, no sign-in needed):**

- **Android:** [app-debug.apk](https://github.com/Adventureronline/SaaS-Apps/releases/download/modeldocket-v0.3.0/app-debug.apk)
- **Windows:** [ModelDocket_0.3.0_x64-setup.exe](https://github.com/Adventureronline/SaaS-Apps/releases/download/modeldocket-v0.3.0/ModelDocket_0.3.0_x64-setup.exe)
  (or the [MSI](https://github.com/Adventureronline/SaaS-Apps/releases/download/modeldocket-v0.3.0/ModelDocket_0.3.0_x64_en-US.msi))

Release page: https://github.com/Adventureronline/SaaS-Apps/releases/tag/modeldocket-v0.3.0
Installers are unsigned (free-only campaign): Windows SmartScreen →
*More info → Run anyway*; Android → allow "install unknown apps".

## How it works (the whole job)

1. **Catalogue** each AI model you use — live Hugging Face lookup, live
   OpenRouter provider catalogue with pricing, a manual card, bulk ID paste,
   or CSV/JSON import with dry-run preview.
2. **Name an owner**, what it is for, who approved it, and a review date.
3. **Work the Review tab** — governance warnings, worst first.

New here? Load the **labelled samples**: 8 cards with real model names,
Hugging Face IDs, licences and upstream dates (checked 2026-12-26) but
invented owners/purposes/approvals and review dates relative to today, so
the demo never goes stale. They are banner-labelled SAMPLE and clear in one
click; sample cards carry no download counts rather than stale ones.

## Features

- **Specimen cabinet:** every model a catalogue card — provider, pinned
  version, owner, purpose, data sensitivity (5-notch gauge), autonomy,
  approval wax seal (approved/conditional/proposed/rejected/retired),
  licence, deployment, review date with exact countdown, upstream date,
  history log. Register summary strip: catalogued / need review / overdue /
  unowned.
- **Live Hugging Face lookup (real input):** paste a model ID or a
  huggingface.co / hf.co URL and get its real public licence (including the
  named licence behind `license: other`, e.g. FLUX.1-dev's non-commercial
  licence), downloads (trailing 30 days, as the Hub API counts them —
  automated pulls included — plus all-time), likes, last-modified, task and
  gated status from `huggingface.co/api/models/{id}` — no key, no token.
  Bulk mode: paste a list of IDs/URLs (max 25 per run, stated), preview,
  catalogue; duplicates already in the cabinet are skipped and counted.
  Unknown/private models return an honest error; nothing is invented.
- **Live OpenRouter catalogue & pricing (v0.3.0):** fetch
  `openrouter.ai/api/v1/models` (no key), search provider models, and
  register one with prompt/completion pricing per 1M tokens, context length
  and expiration/EOL date where published — always with source + checked-at.
  OpenRouter publishes no licence, so those cards start licence **unknown**
  (flagged, never a pass) until you verify provider terms. A failed fetch
  shows pricing as unknown, never zero.
- **Live re-check diff:** "Re-check live" on a card re-fetches Hugging Face
  or OpenRouter and shows what changed since the last check (licence, gated,
  downloads, likes, pricing, EOL date) on the card and in its history;
  unknown new values never overwrite known facts, and a failed check keeps
  the old values labelled stale.
- **Deprecation/EOL tracking:** a deprecation date field (prefilled from
  OpenRouter expiration) with warnings 90 days out and after it passes.
- **Governance lint:** no owner, no purpose, unapproved model touching
  confidential/personal/sensitive data, approved with no approver or with an
  unverified imported approval, missing/invalid/overdue review date,
  licence by distinct class — **permissive / copyleft** (GPL/MPL/CC-BY-SA:
  commercial use generally allowed with share-alike duties, *not*
  non-commercial) **/ non-commercial / proprietary** (incl. Llama/Gemma
  provider terms) **/ restrictive** (OpenRAIL, no-derivatives) **/ unknown**
  (never passes) — deprecation approaching/past, upstream changed since
  last check, high-risk use
  (hiring/candidate screening, credit, health, biometrics…) without
  documented human oversight, unpinned version, stale upstream, duplicates,
  unknown deployment. Review agenda ordered by severity.
- **Risk tier badge:** use-case × data sensitivity × autonomy heuristic —
  labelled as such, **not a compliance score or legal advice**.
- **Import/export:** CSV/JSON import with dry-run preview (imported approvals
  recorded as *not verified* until you tick verification on the card;
  re-importing the same file dedupes by HF/OpenRouter ID or name+provider),
  CSV export and JSON backup containing **real entries only** (SAMPLE cards
  excluded; first real entry auto-clears samples, and samples never count
  in register totals), formula-injection neutralized, pasted API keys/tokens
  redacted, unsafe (`javascript:`/`data:`) links dropped, backup restore
  round-trips (old bare-array backups still restore), printable dossier +
  full inventory (samples labelled).
- **Review alerts** 30/14/7/1 days before review dates (Android local
  notifications, web fallback while open), opt-in labelled samples, no login.
  Approving a card requires your name set in the Vault — an approval always
  has a named approver.

## Live proof

`docs/live-hf-proof.txt` (reproduce: `node scripts/hf-proof.mjs`), checked
2026-12-26: **17/17 real models** returned live public metadata, including
popular (`Qwen/Qwen3-8B` apache-2.0, 4,575,613 downloads/30d;
`deepseek-ai/DeepSeek-R1` mit, 2,408,056; `openai/whisper-large-v3`
apache-2.0, 2,973,995; `sentence-transformers/all-MiniLM-L6-v2` apache-2.0,
135,492,131/30d and 4,474,653,248 all-time; legacy single-segment `gpt2`
mit, 26,549,700), gated-but-public (`meta-llama/Llama-3.1-8B-Instruct`
llama3.1, gated=manual, 3,319,167; `google/gemma-3-4b-it` gemma;
`black-forest-labs/FLUX.1-dev` flux-1-dev-non-commercial-license, 235,614),
restrictive (`stabilityai/stable-diffusion-xl-base-1.0` openrail++,
4,985,420) and a case-variant ID. Two unknown IDs returned HTTP 401 and are
shown honestly in-app. CORS reflects the app origin, so lookup works inside
the downloaded Windows/Android app. Download counts move daily — the proof
file is a dated snapshot, and the app always fetches live.

## Honest limits

- Public Hugging Face + OpenRouter metadata only; ModelDocket cannot see a
  company's private deployments, and OpenRouter pricing/licence coverage is
  only what that catalogue publishes (no licence at all — verify provider
  terms yourself).
- A licence name from the Hub is a pointer, not legal advice: read the
  actual terms, especially for restrictive/community licences. Unrecognised
  licence names are flagged unknown, never assumed permissive.
- Lint and risk tiers are review prompts, not verdicts. A clean lint means
  "no configured rules triggered", not "acceptable risk".
- No identity verification: approval is a record with a named approver, not
  an e-signature.
- Data lives on-device; move PC ↔ phone via JSON backup/restore.
- The companion API and Postgres schema below are optional stack pieces:
  the app does not call them.

## Develop

```bash
npm install
npm test        # vitest — 35 tests
npm run build   # tsc + vite
node scripts/hf-proof.mjs
cd server && pip install -r requirements-dev.txt && python -m pytest -q  # 17 tests, HF/OpenRouter mocked
```

## Stack

React + TypeScript + Vite · Capacitor (Android) · Tauri/Rust (Windows) ·
**Python + FastAPI companion API:** `server/` (Hugging Face + OpenRouter
metadata/pricing proxies with the same licence classes, governance-lint and
re-check-diff endpoints mirroring the app's rules and severities, Dockerfile
with non-root user + healthcheck;
`server/tests/` pytest). Run API: `cd server && pip install -r
requirements.txt && uvicorn app.main:app --reload` or
`docker build -t modeldocket-api server` ·
**PostgreSQL:** `db/schema.postgres.sql` — reference schema mirroring the
register fields, pgvector-ready for semantic model search; nothing connects
to it yet.
