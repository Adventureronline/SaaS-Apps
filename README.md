# SaaS Apps — Adventurer's 200-app campaign

200 ranked SaaS ideas, built **one at a time, easy → difficult** (Tier A first),
each as a **downloadable app for Windows PC + Android mobile** — not a website.
The next app starts only after Adventurer has downloaded, used, and confirmed
the previous one. Every app gets its own visual identity, real functionality on
real input, tests, and a GitHub Release with installers.

## App ledger

| # | ID | App | Tier | Status |
|---|----|-----|------|--------|
| 001 | O37 | [RenewWatch](apps/001-renewwatch/) — Certificate & Secret Expiration Monitor | A | Built, awaiting Adventurer confirmation |
| 002 | N152 | API Deprecation Tracker | A | Queued |
| 003 | N132 | Security Exception Register | A | Queued |

Full order: Tier A (ranks 1–34) easy→difficult inside the tier, then B, C, D.

## How downloads work

Each app lives in `apps/NNN-name/`. Installers are built by GitHub Actions
(`.github/workflows/build-renewwatch.yml`) on manual dispatch or a release tag
(`renewwatch-v*`): an installable Android APK and a Windows installer (NSIS/MSI
via Tauri), attached to a GitHub Release. The web build is never the product —
it exists only as the shared UI inside the Android/Windows shells.

## Rules of the campaign

- Local-first, no login for easy apps; free resources only.
- Real unseen input end to end; sample data only as explicit opt-in.
- No secret values stored, ever — metadata and dates only.
- Different design per app, animations/transitions, reduced-motion respected.
- Honest limits labelled in each app README; nothing faked.
