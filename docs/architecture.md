# Architecture decisions

- **One monorepo** (`SaaS-Apps`), one folder per app, shared conventions.
- **Shared stack per app:** React + TypeScript + Vite UI, Capacitor shell for
  Android, Tauri shell for Windows. One codebase, two downloadable apps.
- **Installers via GitHub Actions** (the build machine has Node only — no
  Java/Rust/Android SDK). Workflow regenerates the Android project and icons
  in CI so binary files (gradle wrapper jar, PNG/ICO icons) never need to be
  committed through the snapshot push, which only carries UTF-8 text.
- **Local-first:** easy apps store data on-device (localStorage abstraction),
  no account, no server, zero telemetry. Cloud sync/billing only when an app
  genuinely needs it, added as a later slice.
- **Live data without a backend** where public APIs allow it (RDAP, CT logs),
  with honest labelling of what each source proves.
- **Confirmation gate:** build → tests → push → release installers → Adventurer
  downloads/uses/confirms → next app.
