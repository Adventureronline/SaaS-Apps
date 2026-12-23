# RenewWatch design brief

Source: Gemini Helium design consultation (Google AI Studio, model
`gemini-helium`, Thinking Extra High), received 2026-12-23 and applied after
usability verification — adopted where it fit, adjusted where noted.

## Adopted

- **Aesthetic:** "Tactile Maintenance Log" — Braun hardware / aviation
  inspection binder / mechanical chronograph. Flat elevation, zero drop
  shadows, sharp 2px corners, 1px drafting hairlines, technical-paper
  surfaces. Explicitly not a dark cyber dashboard or soft-shadow SaaS template.
- **Palette:** canvas `#F2EFE9`, sheet `#FAF9F5`, rail `#E6E2D8`, hairline
  `#C8C2B4`, ink `#1B1C1A`, muted `#5D5E58`. Urgency matte inks: expired
  `#B8291E/#F7E3E1`, ≤7d `#C94A00/#FBEAE0`, ≤30d `#8A5C00/#F8F0DA`,
  ≤90d `#1D5B56/#E1ECEA`, healthy `#4E5A50`, live-probe cobalt `#0F4C81`.
  High-chroma alarm reserved for expired/≤7d (alert fatigue).
- **Typography:** Archivo character for display/UI with uppercase tracked
  stamp labels; IBM Plex Mono tabular numerals for dates/days/data. Shipped
  as font stacks with system fallbacks (offline-first; bundling webfonts is a
  later slice so the app never depends on a font CDN).
- **Layout:** desktop ≥900px left index rail (220px) + master ledger + right
  inspector drawer (380px); mobile edge-to-edge ledger, sticky top bar,
  bottom tab bar with 3px carbon active bar, inspector as full-height sheet.
- **Signature element:** Escapement Horizon Gauge — flat 90-day notched tick
  ruler (0d—7d—30d—90d) with needle mapped to days remaining, 220ms
  mechanical detent snap `cubic-bezier(0.22,1,0.36,1)`, no overshoot,
  disabled under `prefers-reduced-motion`. Page transitions: 160ms microfiche
  snap, 8px shift in tab order, chrome locked.
- **Empty state:** blank calibration sheet, drafting corner crosshairs,
  "NO RECORDS LOGGED" stamp, Log First Item / Run Live Domain Probe /
  Import CSV actions (+ opt-in samples).
- **Screens:** Horizon triage, Inventory ledger, Detail & Renewal inspector
  (metadata-only guarded fields with secret-paste detection), Live Probe
  diagnostic ticket, Data & Vault (CSV dry-run import, backup/restore,
  thresholds, zero-telemetry statement).
- **Avoided:** alarm-color flooding, generic Value/Notes fields inviting
  secret storage, vague urgency math — always exact ISO date (UTC) + exact
  days remaining.

## Changed / verified against reality

- Live Probe ships only what was verified working client-side on 2026-12-23:
  RDAP domain expiry (IANA bootstrap) + Cert Spotter CT-log certificate
  expiry, both CORS-open. crt.sh returned 502 and direct client TLS
  handshakes are impossible from a webview, so presented-certificate proof is
  documented as a serverless next slice instead of being faked.
- Bottom bar is 4 tabs + Log action (brief said 5-tab; Log is an action, not
  a screen, so it is styled as one).
