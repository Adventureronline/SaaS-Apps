import { useEffect, useMemo, useState } from 'react'
import {
  applyLeavers,
  auditFindings,
  auditSummary,
  daysSince,
  exceptionState,
  filterGrants,
  findingsCsv,
  isAdminRole,
  makeBackup,
  mergeGrants,
  mergeLeavers,
  parseCsv,
  parseLeaversCsv,
  removeLeaver,
  reviewCsv,
  reviewProgress,
  sampleGrants,
  sanitizeBackup,
  todayIso,
  updateGrant,
  type Grant,
  type Leaver,
  type TriState,
} from './lib'

const KEY = 'accesswarden-v2'
const OLD_KEY = 'accesswarden-v1'
const TABS = ['Checkpoint', 'People', 'Review', 'Data'] as const

type State = { grants: Grant[]; leavers: Leaver[]; reviewDueDate: string }

function load(): State {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw !== null) return sanitizeBackup(JSON.parse(raw)) ?? { grants: sampleGrants(), leavers: [], reviewDueDate: '' }
    const old = localStorage.getItem(OLD_KEY)
    if (old !== null) {
      const migrated = sanitizeBackup(JSON.parse(old))
      if (migrated) return migrated
    }
    return { grants: sampleGrants(), leavers: [], reviewDueDate: '' } // first run: labelled SAMPLE
  } catch {
    return { grants: sampleGrants(), leavers: [], reviewDueDate: '' }
  }
}

const lastSeen = (g: Grant) => {
  if (!g.lastLogin) return g.lastLoginKnown === false ? 'unknown (export has no last-login column)' : 'never logged in'
  const d = daysSince(g.lastLogin)
  return d === 0 ? `today (${g.lastLogin})` : `${d}d ago (${g.lastLogin})`
}
const triText = (v: TriState, yes: string, no: string) => (v === null ? 'unknown' : v ? yes : no)
const triVal = (v: TriState) => (v === null ? 'unknown' : v ? 'yes' : 'no')
const parseTri = (v: string): TriState => (v === 'yes' ? true : v === 'no' ? false : null)

export default function App() {
  const [state, setState] = useState<State>(load)
  const { grants, leavers, reviewDueDate } = state
  const [tab, setTab] = useState<(typeof TABS)[number]>('Checkpoint')
  const [app, setApp] = useState('Slack')
  const [msg, setMsg] = useState('')
  const [query, setQuery] = useState('')
  const [appFilter, setAppFilter] = useState('All apps')
  const [severity, setSeverity] = useState<'all' | 'high' | 'medium' | 'low'>('all')
  const [pendingOnly, setPendingOnly] = useState(false)
  const [form, setForm] = useState({ email: '', name: '', role: 'member', mfa: 'unknown', external: 'unknown', employment: 'unknown', lastLogin: '' })
  const [editing, setEditing] = useState<string | null>(null)
  const [edit, setEdit] = useState({ app: '', email: '', name: '', role: '', mfa: 'unknown', external: 'unknown', employment: 'unknown', lastLogin: '', exceptionReason: '', exceptionUntil: '' })

  useEffect(() => {
    try { localStorage.setItem(KEY, JSON.stringify(state)) } catch { /* storage full/blocked: keep working in-memory */ }
  }, [state])

  const setGrants = (g: Grant[] | ((p: Grant[]) => Grant[])) =>
    setState((s) => ({ ...s, grants: typeof g === 'function' ? (g as (p: Grant[]) => Grant[])(s.grants) : g }))

  const { active: f, suppressed } = useMemo(() => auditFindings(grants), [grants])
  const summary = useMemo(() => auditSummary(grants), [grants])
  const hasSample = summary.sampleGrants > 0
  const hasReal = summary.realGrants > 0
  // Counts never mix SAMPLE into real totals; sample-only view is labelled.
  const counts = hasReal ? summary.realFindings : summary.sampleFindings
  const unknown = hasReal ? summary.unknown : summary.unknownSample
  const scoped = hasReal ? grants.filter((g) => !g.sample) : grants
  const progress = reviewProgress(scoped, reviewDueDate)
  const apps = useMemo(() => [...new Set(grants.map((g) => g.app))].sort(), [grants])
  const visibleFindings = f.filter((x) => (severity === 'all' || x.severity === severity) && (!hasReal || !x.sample))
  const visibleGrants = filterGrants(grants, query, appFilter)
  const reviewList = visibleGrants.filter((g) => !pendingOnly || g.review === 'pending')

  const dl = (name: string, text: string) => {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }))
    const a = document.createElement('a')
    a.href = url
    a.download = name
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  const decide = (id: string, review: string) =>
    setGrants((prev) => prev.map((g) => (g.id === id ? { ...g, review } : g)))

  const importCsv = async (file: File) => {
    try {
      const incoming = parseCsv(await file.text(), app.trim() || 'Imported', { source: file.name })
      if (!incoming.length) {
        setMsg('No grants found in that CSV — check it has an email/login column (email, Email Address, login, username…) and at least one data row.')
        return
      }
      const merged = mergeGrants(grants, incoming)
      const matched = applyLeavers(merged.grants, leavers)
      setGrants(matched.grants)
      setMsg(
        `Imported ${file.name} (${incoming[0].source}, ${incoming[0].importedAt}): ${merged.added} new, ${merged.updated} updated (duplicates merged by app+person, review decisions kept)` +
          (merged.sampleCleared ? `; SAMPLE data auto-cleared (${merged.sampleCleared} fictional grants removed)` : '') +
          (matched.matchedGrants ? `; ${matched.matchedGrants} grant(s) match HR leavers` : '') + '.',
      )
    } catch {
      setMsg('Could not read that file. Export a fresh users CSV and try again.')
    }
  }

  const importLeavers = async (file: File) => {
    try {
      const incoming = parseLeaversCsv(await file.text(), { source: file.name })
      if (!incoming.length) {
        setMsg('No leavers found — the HR CSV needs an email (Work Email / Email - Work) or name (Worker / Legal Name) column; a termination-date column is recognised when present.')
        return
      }
      const wasSampleOnly = hasSample && !hasReal
      const mergedLeavers = mergeLeavers(leavers, incoming).leavers
      // A real HR list is real data: SAMPLE grants auto-clear before matching.
      const base = wasSampleOnly ? [] : grants
      const matched = applyLeavers(base, mergedLeavers)
      setState((s) => ({ ...s, grants: matched.grants, leavers: mergedLeavers }))
      setMsg(
        `HR leaver list ${file.name} (${incoming[0].source}, ${incoming[0].importedAt}): ${incoming.length} leaver(s); ` +
          `${matched.matchedGrants} grant(s) still have access, ${matched.unmatchedLeavers.length} leaver(s) have no grants (clean), ` +
          `${matched.upcomingLeavers.length} upcoming (future termination, not flagged yet)` +
          (wasSampleOnly ? '; SAMPLE grants auto-cleared — now import each app’s users CSV' : '') + '.',
      )
    } catch {
      setMsg('Could not read that HR file. Export a fresh leaver CSV and try again.')
    }
  }

  const addGrant = () => {
    const email = form.email.trim().toLowerCase()
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { setMsg('Enter a valid email for the new grant.'); return }
    const grant: Grant = {
      id: `manual-${Date.now()}`,
      app: app.trim() || 'Imported',
      email,
      name: form.name.trim(),
      role: form.role.trim(),
      admin: form.role.trim() ? isAdminRole(form.role) : null,
      mfa: parseTri(form.mfa),
      external: parseTri(form.external),
      employment: form.employment,
      lastLogin: form.lastLogin,
      lastLoginKnown: form.lastLogin !== '',
      review: 'pending',
      source: 'Manual entry',
      importedAt: todayIso(),
    }
    const merged = mergeGrants(grants, [grant])
    setGrants(applyLeavers(merged.grants, leavers).grants)
    setForm({ ...form, email: '', name: '' })
    setMsg(
      (merged.added ? `Added ${email} to ${grant.app}.` : `Updated the existing ${grant.app} grant for ${email} (no duplicate created).`) +
        (merged.sampleCleared ? ' SAMPLE data auto-cleared.' : ''),
    )
  }

  const startEdit = (g: Grant) => {
    setEditing(g.id)
    setEdit({
      app: g.app, email: g.email, name: g.name, role: g.role,
      mfa: triVal(g.mfa), external: triVal(g.external), employment: g.employment,
      lastLogin: /^\d{4}-\d{2}-\d{2}$/.test(g.lastLogin) ? g.lastLogin : '',
      exceptionReason: g.exceptionReason || '', exceptionUntil: g.exceptionUntil || '',
    })
  }

  const saveEdit = (g: Grant) => {
    const email = edit.email.trim().toLowerCase()
    if (!edit.app.trim() || !email || /\s/.test(email)) { setMsg('Edit needs an app and a valid email/login.'); return }
    if (edit.exceptionUntil && !/^\d{4}-\d{2}-\d{2}$/.test(edit.exceptionUntil)) { setMsg('Exception expiry must be a date — an unreadable expiry never suppresses findings.'); return }
    let base = grants
    let note = ''
    if (g.sample) {
      if (!window.confirm('Editing a SAMPLE grant makes it real data and clears the other SAMPLE grants. Continue?')) return
      base = grants.filter((x) => !x.sample || x.id === g.id)
      note = ' SAMPLE data cleared; this grant is now real.'
    }
    const { grants: next, ok, mergedInto } = updateGrant(base, g.id, {
      app: edit.app.trim(), email, name: edit.name.trim(), role: edit.role.trim(),
      mfa: parseTri(edit.mfa), external: parseTri(edit.external), employment: edit.employment,
      lastLogin: edit.lastLogin, lastLoginKnown: edit.lastLogin !== '' ? true : g.lastLoginKnown,
      exceptionReason: edit.exceptionReason.trim(), exceptionUntil: edit.exceptionUntil,
      ...(g.sample ? { sample: false, source: 'Manual entry (edited from SAMPLE)', importedAt: todayIso() } : {}),
    })
    if (!ok) { setMsg('That grant no longer exists.'); return }
    setGrants(applyLeavers(next, leavers).grants)
    setEditing(null)
    setMsg(`Saved ${email} in ${edit.app.trim()}${mergedInto ? ' (merged into the existing grant for that app+person — no duplicate)' : ''}.${note}`)
  }

  const clearSample = () => {
    setGrants((prev) => prev.filter((g) => !g.sample))
    setMsg('SAMPLE data cleared. Import your own users CSV to start a real audit.')
  }
  const startBlank = () => {
    if ((grants.length || leavers.length) && !window.confirm(`Delete all ${grants.length} grants, ${leavers.length} leavers and review decisions on this device? Export a JSON backup first if unsure.`)) return
    setState({ grants: [], leavers: [], reviewDueDate: '' })
    setMsg('Started blank. Follow the 3 import steps below.')
    setTab('People')
  }

  const onboarding = (
    <section className="card onboard" aria-label="How to import your access data">
      <h2>How to import — 3 steps</h2>
      <ol className="steps">
        <li><b>1 · Export</b><span>In each app (Slack, GitHub, GitLab, Atlassian, Salesforce, Zoom, Google Workspace, AWS…), open the admin console and export the users/members list as CSV. Optionally export HR leavers (BambooHR/Workday) too.</span></li>
        <li><b>2 · Import</b><span>On the People tab, name the app and pick the CSV. Known export shapes are recognised; missing columns read as unknown, never as a failure. Re-importing merges duplicates instead of doubling them, and the first real import auto-clears SAMPLE data.</span></li>
        <li><b>3 · Review</b><span>Fix HIGH findings first, set a review due date, approve/revoke every grant on the Review tab and export the checklist CSV for your records.</span></li>
      </ol>
      <div className="row">
        <button className="on" onClick={() => setTab('People')}>Go to import</button>
        {grants.length === 0 && <button onClick={() => { setState({ grants: sampleGrants(), leavers: [], reviewDueDate: '' }); setMsg('SAMPLE data loaded — explore freely, then clear it.') }}>Load SAMPLE data</button>}
      </div>
    </section>
  )

  const grantRow = (g: Grant, actions: React.ReactNode) => {
    const exc = exceptionState(g)
    return (
      <div key={g.id} className="grant">
        <div className="grant-main">
          <b>{g.name || g.email}</b>
          {g.sample && <span className="badge sample">SAMPLE</span>}
          {g.admin === true && <span className="badge admin">ADMIN</span>}
          {g.admin === null && <span className="badge unknown">ADMIN UNKNOWN</span>}
          {g.employment === 'leaver' && <span className="badge danger">LEAVER{g.leaverMatch === 'name' ? ' (name match)' : ''}</span>}
          {g.employment === 'deactivated' && <span className="badge">DEACTIVATED</span>}
          {g.employment === 'invited' && <span className="badge ext">INVITED</span>}
          {g.employment === 'revoked' && <span className="badge">REVOKED</span>}
          {g.employment === 'unknown' && <span className="badge unknown">STATUS UNKNOWN</span>}
          {g.external === true && <span className="badge ext">EXTERNAL</span>}
          {exc === 'active' && <span className="badge exception">ACCEPTED RISK → {g.exceptionUntil}</span>}
          {exc === 'expired' && <span className="badge danger">EXCEPTION EXPIRED {g.exceptionUntil}</span>}
          {exc === 'invalid' && <span className="badge danger">EXCEPTION DATE INVALID — not suppressing</span>}
          <span className="grant-sub">
            {g.email} · {g.app} · {g.role || 'role unknown'} · MFA {triText(g.mfa, '✓ on', '✗ off')} · external {triText(g.external, 'yes', 'no')} · last login {lastSeen(g)}
            {g.terminationDate ? ` · left ${g.terminationDate}` : ''}
            {g.source ? ` · source: ${g.source}${g.importedAt ? ` · imported ${g.importedAt}` : ''}` : ''}
          </span>
        </div>
        <div className="grant-actions">{actions}</div>
        {editing === g.id && (
          <div className="row editform" aria-label={`Edit ${g.email} in ${g.app}`}>
            <label>App <input value={edit.app} onChange={(e) => setEdit({ ...edit, app: e.target.value })} /></label>
            <label>Email/login <input value={edit.email} onChange={(e) => setEdit({ ...edit, email: e.target.value })} /></label>
            <label>Name <input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></label>
            <label>Role <input value={edit.role} onChange={(e) => setEdit({ ...edit, role: e.target.value })} placeholder="blank = unknown" /></label>
            <label>MFA <select value={edit.mfa} onChange={(e) => setEdit({ ...edit, mfa: e.target.value })}><option value="unknown">unknown</option><option value="yes">on</option><option value="no">off</option></select></label>
            <label>External <select value={edit.external} onChange={(e) => setEdit({ ...edit, external: e.target.value })}><option value="unknown">unknown</option><option value="yes">yes</option><option value="no">no</option></select></label>
            <label>Status <select value={edit.employment} onChange={(e) => setEdit({ ...edit, employment: e.target.value })}>
              <option value="unknown">unknown</option><option value="active">active</option><option value="leaver">leaver</option>
              <option value="deactivated">deactivated</option><option value="invited">invited</option><option value="revoked">revoked</option>
            </select></label>
            <label>Last login <input type="date" value={edit.lastLogin} onChange={(e) => setEdit({ ...edit, lastLogin: e.target.value })} /></label>
            <label>Accepted-risk reason <input value={edit.exceptionReason} onChange={(e) => setEdit({ ...edit, exceptionReason: e.target.value })} placeholder="e.g. break-glass account" /></label>
            <label>Exception expires <input type="date" value={edit.exceptionUntil} onChange={(e) => setEdit({ ...edit, exceptionUntil: e.target.value })} /></label>
            <button className="on" onClick={() => saveEdit(g)}>Save</button>
            <button onClick={() => setEditing(null)}>Cancel</button>
            <span className="muted">An unexpired exception suppresses this grant’s findings (listed separately); they reappear after expiry.</span>
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="wrap">
      <header>
        <div className="logo" aria-hidden="true">🛂</div>
        <div>
          <h1>ACCESSWARDEN</h1>
          <p>Who has access to what — admins, leavers, dormant, risky.</p>
        </div>
        <nav aria-label="AccessWarden sections">
          {TABS.map((t) => (
            <button key={t} className={tab === t ? 'on' : ''} aria-pressed={tab === t} onClick={() => setTab(t)}>{t}</button>
          ))}
        </nav>
      </header>
      <div className="strip" aria-hidden="true" />
      <p className="note">
        <b>Honest limit:</b> import-based audit — no live SaaS API connection. Export the users CSV from each
        app admin console and import it here; revocation still happens in that console. A missing column
        (e.g. no MFA column) reads as <b>unknown</b>, never as a false finding.
      </p>
      {hasSample && (
        <p className="samplebar" role="status">
          <span><b>SAMPLE data</b> — {summary.sampleGrants} fictional grants (northwind.example) so you can see findings and reviews working. Sample is never counted in real totals or unlabelled exports, and your first real import/add auto-clears it.</span>
          <button onClick={clearSample}>Clear sample &amp; start blank</button>
        </p>
      )}
      {msg && <p className="msg" role="status" aria-live="polite">{msg}</p>}

      {tab === 'Checkpoint' && (
        <>
          <section className="grid" aria-label="Audit summary">
            <div className="card big"><b>{hasReal ? summary.realGrants : summary.sampleGrants}</b><span>{hasReal ? 'real' : 'SAMPLE'} access grants · {hasReal ? summary.appsReal : apps.length} apps</span></div>
            <div className="card big red"><b>{counts.high}</b><span>high findings{hasReal ? '' : ' (SAMPLE)'}</span></div>
            <div className="card big"><b>{hasReal ? summary.adminsReal : scoped.filter((g) => g.admin === true).length}</b><span>admins (leavers/deactivated excluded)</span></div>
            <div className="card big"><b>{progress.pct === null ? '—' : `${progress.pct}%`}</b><span>review complete ({progress.reviewed}/{progress.total}){progress.dueDate ? ` · due ${progress.dueDate} (${progress.status})` : ' · no due date set'}</span></div>
          </section>
          {grants.length > 0 && (
            <p className="note" role="status">
              <b>Unknowns (counted separately, never pass/fail):</b> MFA unknown {unknown.mfa} · last-login unknown {unknown.lastLogin} ·
              status unknown {unknown.employment} · external unknown {unknown.external} · admin unknown {unknown.admin}
              {unknown.exceptionInvalid ? ` · invalid exception dates ${unknown.exceptionInvalid}` : ''} — {unknown.grantsWithUnknown} grant(s) have at least one unknown. Re-export with those columns to resolve them.
            </p>
          )}
          {grants.length === 0 ? onboarding : (
            <>
              <div className="row sevbar" role="group" aria-label="Filter findings by severity">
                <h2>Findings — fix in this order</h2>
                {(['all', 'high', 'medium', 'low'] as const).map((s) => (
                  <button
                    key={s}
                    className={'chip ' + s + (severity === s ? ' on' : '')}
                    aria-pressed={severity === s}
                    onClick={() => setSeverity(s)}
                  >
                    {s === 'all' ? `All ${counts.total}` : `${s[0].toUpperCase() + s.slice(1)} ${counts[s]}`}
                  </button>
                ))}
              </div>
              {counts.total === 0 && <p className="clean">✅ No findings{unknown.grantsWithUnknown ? ` — but ${unknown.grantsWithUnknown} grant(s) still have unknown fields above, so this is not a clean bill yet` : '. Clean checkpoint.'}</p>}
              {counts.total > 0 && visibleFindings.length === 0 && <p>No {severity} findings.</p>}
              {visibleFindings.map((x) => (
                <div key={x.id} className={'finding ' + x.severity}>
                  <b>{x.severity.toUpperCase()} · {x.kind}{x.sample ? ' · SAMPLE' : ''}</b>
                  <span>{x.detail}</span>
                </div>
              ))}
              {suppressed.length > 0 && (
                <>
                  <h2>Suppressed — accepted risk ({suppressed.length})</h2>
                  <p className="muted">These findings are hidden from the counts above until their exception expires, then they reappear automatically.</p>
                  {suppressed.map((x) => (
                    <div key={x.id} className={'finding ' + x.severity}>
                      <b>SUPPRESSED · {x.kind}{x.sample ? ' · SAMPLE' : ''}</b>
                      <span>{x.detail}</span>
                    </div>
                  ))}
                </>
              )}
            </>
          )}
        </>
      )}

      {tab === 'People' && (
        <>
          {grants.length === 0 && onboarding}
          <section className="card">
            <h2>Import users CSV (per app)</h2>
            <p className="muted">Real exports recognised as-is: Slack (member list + analytics), Google Workspace, GitHub, Microsoft 365/Entra, Okta, AWS IAM, <b>GitLab</b> (access level), <b>Atlassian</b> (groups/product access, last seen), <b>Salesforce</b> (Profile, Last Login Date, Active), <b>Zoom</b> (Role, User Type, Last Login Time) — plus generic email/name/role/mfa/last_login/status. A column the export does not have (often MFA) is <b>unknown</b>, not “off”. Duplicates merge by app+person and keep review decisions and exceptions; source file + import date are kept as provenance.</p>
            <div className="row">
              <label htmlFor="import-app">App name</label>
              <input id="import-app" value={app} onChange={(e) => setApp(e.target.value)} list="known-apps" />
              <datalist id="known-apps">
                {['Slack', 'GitHub', 'GitLab', 'Atlassian', 'Salesforce', 'Zoom', 'Google Workspace', 'Notion', 'AWS', 'Stripe', ...apps].filter((v, i, a) => a.indexOf(v) === i).map((a) => <option key={a} value={a} />)}
              </datalist>
              <label htmlFor="import-file">Users CSV file</label>
              <input
                id="import-file"
                type="file"
                accept=".csv,text/csv"
                onChange={async (e) => {
                  const file = e.target.files?.[0]
                  e.target.value = ''
                  if (file) await importCsv(file)
                }}
              />
            </div>
            <h3>Import HR leaver list</h3>
            <p className="muted">BambooHR (Work Email, Termination Date), Workday (Worker, Email - Work, Termination Date) or generic email/name/termination_date. Leavers are cross-matched to grants by email (primary) or exact full name (lower confidence, labelled). A leaver gets one primary finding — no duplicate MFA/dormant/external pile-up — and does not count toward admin sprawl.</p>
            <div className="row">
              <label htmlFor="leaver-file">HR leaver CSV file</label>
              <input
                id="leaver-file"
                type="file"
                accept=".csv,text/csv"
                onChange={async (e) => {
                  const file = e.target.files?.[0]
                  e.target.value = ''
                  if (file) await importLeavers(file)
                }}
              />
              <span className="muted" role="status">{leavers.length} leaver(s) on file</span>
            </div>
            {leavers.length > 0 && (
              <div>
                {leavers.map((l) => (
                  <div key={l.id} className="grant">
                    <div className="grant-main">
                      <b>{l.name || l.email}</b>
                      <span className="badge danger">LEAVER</span>
                      <span className="grant-sub">{l.email || 'no email — name match only'} · left {l.terminationDate || 'date unknown'}{l.source ? ` · source: ${l.source}${l.importedAt ? ` · imported ${l.importedAt}` : ''}` : ''}</span>
                    </div>
                    <div className="grant-actions">
                      <button aria-label={`Remove leaver ${l.name || l.email}`} onClick={() => {
                        const r = removeLeaver(grants, leavers, l.id)
                        setState((s) => ({ ...s, grants: r.grants, leavers: r.leavers }))
                        setMsg(`Removed leaver ${l.name || l.email}; grants it had flagged are back to status unknown (not assumed active).`)
                      }}>Remove</button>
                    </div>
                  </div>
                ))}
              </div>
            )}
            <h3>Add one grant</h3>
            <div className="row">
              <label className="sr" htmlFor="f-email">Email</label>
              <input id="f-email" type="email" placeholder="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
              <label className="sr" htmlFor="f-name">Name</label>
              <input id="f-name" placeholder="name (optional)" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              <label className="sr" htmlFor="f-role">Role</label>
              <input id="f-role" placeholder="role (blank = unknown)" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} />
              <label htmlFor="f-last">Last login (blank = unknown)</label>
              <input id="f-last" type="date" value={form.lastLogin} onChange={(e) => setForm({ ...form, lastLogin: e.target.value })} />
              <label>MFA <select value={form.mfa} onChange={(e) => setForm({ ...form, mfa: e.target.value })}><option value="unknown">unknown</option><option value="yes">on</option><option value="no">off</option></select></label>
              <label>External <select value={form.external} onChange={(e) => setForm({ ...form, external: e.target.value })}><option value="unknown">unknown</option><option value="yes">yes</option><option value="no">no</option></select></label>
              <label className="sr" htmlFor="f-emp">Employment</label>
              <select id="f-emp" value={form.employment} onChange={(e) => setForm({ ...form, employment: e.target.value })}>
                <option value="unknown">status unknown</option>
                <option value="active">active</option>
                <option value="leaver">leaver</option>
                <option value="deactivated">deactivated</option>
                <option value="invited">invited</option>
                <option value="revoked">revoked</option>
              </select>
              <button className="on" onClick={addGrant}>Add grant</button>
            </div>
          </section>

          <div className="row toolbar">
            <label htmlFor="search">Search people</label>
            <input id="search" type="search" placeholder="name, email, role…" value={query} onChange={(e) => setQuery(e.target.value)} />
            <label htmlFor="app-filter">App</label>
            <select id="app-filter" value={appFilter} onChange={(e) => setAppFilter(e.target.value)}>
              <option>All apps</option>
              {apps.map((a) => <option key={a}>{a}</option>)}
            </select>
            <span className="muted" role="status">{visibleGrants.length} of {grants.length} grants</span>
          </div>

          {apps.filter((a) => visibleGrants.some((g) => g.app === a)).map((a) => (
            <section key={a} aria-label={`${a} grants`}>
              <h2>{a} — {visibleGrants.filter((g) => g.app === a).length} of {grants.filter((g) => g.app === a).length} people, {grants.filter((g) => g.app === a && g.admin === true && !['leaver', 'deactivated', 'invited', 'revoked'].includes(g.employment)).length} admins</h2>
              {visibleGrants.filter((g) => g.app === a).map((g) =>
                grantRow(g, (
                  <>
                    <button aria-label={`Edit ${g.email} in ${g.app}`} onClick={() => (editing === g.id ? setEditing(null) : startEdit(g))}>Edit</button>
                    <button aria-label={`Remove ${g.email} from ${g.app}`} onClick={() => setGrants((prev) => prev.filter((x) => x.id !== g.id))}>Remove</button>
                  </>
                )),
              )}
            </section>
          ))}
          {grants.length > 0 && visibleGrants.length === 0 && <p>No grants match that search/filter.</p>}
        </>
      )}

      {tab === 'Review' && (
        <>
          <h2>Access review — approve or revoke each grant</h2>
          {grants.length === 0 ? onboarding : (
            <>
              <div className="row">
                <label htmlFor="review-due">Review due date</label>
                <input id="review-due" type="date" value={reviewDueDate} onChange={(e) => setState((s) => ({ ...s, reviewDueDate: e.target.value }))} />
                <span className="muted" role="status">
                  {progress.pct === null ? 'No grants to review.' : `${progress.pct}% complete (${progress.reviewed}/${progress.total}${hasReal ? ' real' : ' SAMPLE'})`}
                  {progress.dueDate ? ` · due ${progress.dueDate} — ${progress.status}${progress.daysLeft !== null && progress.status !== 'complete' ? ` (${Math.abs(progress.daysLeft)}d ${progress.daysLeft < 0 ? 'overdue' : 'left'})` : ''}` : ' · set a due date to track the deadline'}
                </span>
              </div>
              <div className="progress" role="progressbar" aria-valuenow={progress.reviewed} aria-valuemin={0} aria-valuemax={progress.total} aria-label="Review progress">
                <div style={{ width: `${progress.pct ?? 0}%` }} />
              </div>
              <p className="muted">Decisions save on this device automatically and survive re-imports. Revoked grants count as reviewed.</p>
              <div className="row toolbar">
                <label htmlFor="review-search">Search</label>
                <input id="review-search" type="search" placeholder="name, email, app…" value={query} onChange={(e) => setQuery(e.target.value)} />
                <label><input type="checkbox" checked={pendingOnly} onChange={(e) => setPendingOnly(e.target.checked)} /> Pending only</label>
                <button onClick={() => setGrants((prev) => prev.map((g) => ({ ...g, review: 'pending' })))}>Reset all decisions</button>
              </div>
              {reviewList.map((g) =>
                grantRow(g, (
                  <>
                    <span className={'badge review-' + g.review}>{g.review}</span>
                    <button className={g.review === 'approved' ? 'on' : ''} aria-label={`Approve ${g.email} in ${g.app}`} aria-pressed={g.review === 'approved'} onClick={() => decide(g.id, 'approved')}>Approve</button>
                    <button className={'danger' + (g.review === 'revoke' ? ' on' : '')} aria-label={`Revoke ${g.email} in ${g.app}`} aria-pressed={g.review === 'revoke'} onClick={() => decide(g.id, 'revoke')}>Revoke</button>
                  </>
                )),
              )}
              {reviewList.length === 0 && <p>Nothing left to review here. 🎉</p>}
              <p><button className="on" onClick={() => dl('access-review.csv', reviewCsv(grants))}>Export review checklist CSV</button></p>
            </>
          )}
        </>
      )}

      {tab === 'Data' && (
        <section className="card">
          <h2>Data</h2>
          <div className="row">
            <button onClick={() => dl('accesswarden-backup.json', JSON.stringify(makeBackup(state), null, 2))}>JSON backup (grants + leavers + due date)</button>
            <button onClick={() => dl('access-review.csv', reviewCsv(grants))}>Review CSV</button>
            <button onClick={() => dl('access-findings.csv', findingsCsv(grants))}>Findings CSV (incl. suppressed)</button>
            <button onClick={() => window.print()}>Print audit report</button>
            <button onClick={() => { if (hasReal && !window.confirm('Replace your current real data with SAMPLE data? Export a JSON backup first if unsure.')) return; setState({ grants: sampleGrants(), leavers: [], reviewDueDate: '' }); setMsg('SAMPLE data restored (dates relative to today).') }}>Restore SAMPLE data</button>
            {hasSample && <button onClick={clearSample}>Clear SAMPLE data</button>}
            <button className="danger" onClick={startBlank}>Start blank (delete all data)</button>
          </div>
          <p>
            <label htmlFor="restore-file">Restore backup </label>
            <input
              id="restore-file"
              type="file"
              accept=".json,application/json"
              onChange={async (e) => {
                const file = e.target.files?.[0]
                e.target.value = ''
                if (!file) return
                try {
                  const restored = sanitizeBackup(JSON.parse(await file.text()))
                  if (!restored) { setMsg('That file is not an AccessWarden backup (expected backup JSON with grants, or a legacy grants list).'); return }
                  if (grants.length && !window.confirm(`Replace current ${grants.length} grants with ${restored.grants.length} grants + ${restored.leavers.length} leavers from backup?`)) return
                  setState({ ...restored, grants: applyLeavers(restored.grants, restored.leavers).grants })
                  setMsg(`Restored ${restored.grants.length} grants, ${restored.leavers.length} leavers${restored.reviewDueDate ? `, review due ${restored.reviewDueDate}` : ''} from backup.`)
                } catch {
                  setMsg('Could not read that backup file.')
                }
              }}
            />
          </p>
          <p className="muted">Local-first, no login — grants, leavers, exceptions and review decisions stay on this device. Exports label SAMPLE rows and guard spreadsheet formulas/unsafe links; unknowns export as “unknown”, never false. Backend: Python FastAPI + PostgreSQL in server/.</p>
        </section>
      )}

      <footer>AccessWarden v0.3.0 · local-first · import-based audit, decisions exported — revocation happens in each SaaS admin console.</footer>
    </div>
  )
}
