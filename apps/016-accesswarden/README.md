# AccessWarden — SaaS Access & Permission Auditor (App #16, O44)

**Who has access to what SaaS — admins, leavers, dormant accounts, risky grants?**

Import the users CSV from each app's admin console (Slack, GitHub, Google Workspace…).
AccessWarden flags, in fix order: leavers who still have access, admins without MFA,
dormant 90d+ accounts, external users, admin sprawl (>3 active admins per app), and no-MFA users.
Deactivated/suspended accounts and pending invites are reported once, at low severity.
Then run an access review: approve/revoke every grant and export the checklist CSV.

**v0.3.0 advance pass:** a missing column is *unknown*, never a false finding — an
export with no MFA column produces zero "No MFA" findings and MFA-unknown is counted
separately (same for role/status/external/last-login). HR leaver-list import
(BambooHR/Workday/generic aliases) cross-matches grants by email (primary) or exact
full name (lower confidence, labelled); a leaver gets one primary finding (no
duplicate MFA/dormant/external) and is excluded from admin sprawl. GitLab, Atlassian,
Salesforce and Zoom exports are recognised. Accepted-risk exceptions with expiry
suppress a grant's findings into a separate list until expiry, then they reappear.
Review due date + completion %, edit-in-place, provenance (source + imported-at) on
every grant, first real import/add auto-clears SAMPLE (sample never mixes into real
counts or unlabelled exports), re-import dedupes by app+person keeping decisions,
exceptions and known evidence, and the JSON backup (grants + leavers + due date)
restores round-trip. Exports guard spreadsheet formulas and unsafe links.

Example: Rahul left months ago but is still in Slack; an agency dev is GitHub
Organization Owner with no MFA and hasn't logged in for ~115 days. Both surface as
HIGH on the checkpoint, next to Slack's admin sprawl (4 workspace admins).

Honest limit: import-based audit, no live SaaS API connection in v1. Revocation happens
in each SaaS admin console — AccessWarden produces the evidence and the decision list.

## How to import — 3 steps

1. **Export** — in each app's admin console, export the users/members list as CSV.
2. **Import** — People tab → name the app → pick the CSV. Real admin-console
   exports are recognised as-is (verified by fixture tests in `src/lib.test.ts`):
   Slack member list (`username,email,status,has-2fa,fullname…` — status carries
   the role, guests become external, bots are skipped), Slack analytics
   (`email_address,account_type,last_active_date`, one row per day), Google
   Workspace download (`First Name,Last Name,Email Address,Status,Last sign-in,
   2-Step Verification enrollment`, incl. Suspended / "Never signed in"), GitHub
   org membership report (`login,name,role,2fa_enabled,outside_collaborator` — login
   identity, no email needed), Microsoft 365 / Entra (`User principal name,Display
   name,Account enabled,MFA status`), Okta (`login,email,firstName,lastName,status` —
   DEPROVISIONED/SUSPENDED/STAGED), AWS IAM credential report
   (`user,password_last_used,mfa_active`, `no_information` = never), plus generic
   `email,name,role,mfa,last_login,status`. Quoted commas, CRLF, BOM, tab and
   semicolon delimiters are handled; ISO, DD/MM/YYYY, US MM/DD/YYYY (when unambiguous),
   month-name and epoch dates are normalised, invalid/future dates are flagged. Exports with no last-login column (Slack member list, GitHub) report
   dormancy as *unknown* instead of false-flagging everyone as never logged in.
   Also recognised: GitLab (`Username,Name,Email,Access level` — Owner/Maintainer are
   admins, Guest is a role not proof of external), Atlassian (groups/product access,
   last seen), Salesforce (`Username,Profile,Active,Last Login Date` — System
   Administrator, inactive = deactivated), Zoom (`Role,User Type,Last Login Time`).
   Suspended/deactivated accounts are reported once, at low severity — they cannot
   sign in. Re-importing a fresher export **merges** by app + identity — no
   duplicates, and your approve/revoke decisions are kept.
3. **Review** — fix HIGH findings first (severity filter chips on the Checkpoint),
   search/filter people, then approve/revoke on the Review tab and export the
   checklist CSV.

## Sample data

First run loads clearly-labelled **SAMPLE** data: 14 fictional grants across Slack,
GitHub, Google Workspace, Notion, AWS and Stripe (`northwind.example`), covering a
leaver, external admins, dormant accounts, admin sprawl and clean users. Last-login
dates are generated relative to today, so the demo never goes stale. Use
**Clear sample & start blank** (Checkpoint banner or Data tab) to remove it and run a
real audit; a blank start persists across restarts. Your first real import, HR leaver
list or manual add auto-clears SAMPLE, and sample is never counted in real totals.

## Download
- Android APK + Windows installer: https://github.com/Adventureronline/SaaS-Apps/releases/tag/accesswarden-v0.3.0
- Unsigned free build: Windows SmartScreen "More info → Run anyway", Android "install anyway".

## Stack & architecture
React 19 + TypeScript + Vite (`src/App.tsx`, pure logic `src/lib.ts`, Vitest) ·
Capacitor 7 Android (`com.adventurer.accesswarden`) · Tauri 2 / Rust Windows ·
GitHub Actions APK + NSIS/MSI · local-first on-device storage, JSON backup, no account.

Companion backend in `server/`: Python FastAPI v0.3.0 (`/grants` upsert by
app+identity keeping review/exception, tri-state admin/mfa/external where null =
unknown, `/leavers` HR cross-match, `/grants/{id}/review`, `/findings` with
suppressed + unknown counts, `/health`), PostgreSQL schema (`server/schema.sql`,
nullable tri-states, leavers table, migrations) with SQLite fallback, Docker +
docker-compose (api + postgres). Findings rules mirror the app exactly (unknown
never flagged, leaver primary-only, exception suppression, sample separate).

Run backend: `cd server && docker compose up --build` → http://localhost:8000/docs

## Develop
`npm test` (Vitest, 47 tests: sample offsets, real Slack/GitHub/Google/Microsoft
365/Okta/AWS/GitLab/Atlassian/Salesforce/Zoom export fixtures, missing-MFA-column
unknown, HR leaver cross-match incl. name-match confidence, exception expiry,
review due/%, edit-in-place merge, backup round-trip, sample purge, CSV
quoting/dedupe/merge, date edges, formula/unsafe-link guard) · `npm run build` ·
`npm run dev` · `cd server && python -m pytest tests -q` (7 tests, needs
`requirements-dev.txt`)
