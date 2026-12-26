import { useEffect, useMemo, useState } from 'react'
import {
  daysSince,
  filterGrants,
  findings,
  isAdminRole,
  mergeGrants,
  parseCsv,
  reviewCsv,
  sampleGrants,
  sanitizeGrants,
  type Grant,
} from './lib'

const KEY = 'accesswarden-v1'
const TABS = ['Checkpoint', 'People', 'Review', 'Data'] as const

function load(): Grant[] {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw === null) return sampleGrants() // first run: labelled SAMPLE data
    return sanitizeGrants(JSON.parse(raw)) ?? sampleGrants() // [] stays []: blank start persists
  } catch {
    return sampleGrants()
  }
}

const lastSeen = (g: Grant) => {
  if (!g.lastLogin) return g.lastLoginKnown === false ? 'unknown (export has no last-login column)' : 'never logged in'
  const d = daysSince(g.lastLogin)
  return d === 0 ? `today (${g.lastLogin})` : `${d}d ago (${g.lastLogin})`
}

export default function App() {
  const [grants, setGrants] = useState<Grant[]>(load)
  const [tab, setTab] = useState<(typeof TABS)[number]>('Checkpoint')
  const [app, setApp] = useState('Slack')
  const [msg, setMsg] = useState('')
  const [query, setQuery] = useState('')
  const [appFilter, setAppFilter] = useState('All apps')
  const [severity, setSeverity] = useState<'all' | 'high' | 'medium' | 'low'>('all')
  const [pendingOnly, setPendingOnly] = useState(false)
  const [form, setForm] = useState({ email: '', name: '', role: 'member', mfa: false, external: false, employment: 'active', lastLogin: '' })

  useEffect(() => {
    try { localStorage.setItem(KEY, JSON.stringify(grants)) } catch { /* storage full/blocked: keep working in-memory */ }
  }, [grants])

  const f = useMemo(() => findings(grants), [grants])
  const counts = useMemo(
    () => ({
      high: f.filter((x) => x.severity === 'high').length,
      medium: f.filter((x) => x.severity === 'medium').length,
      low: f.filter((x) => x.severity === 'low').length,
    }),
    [f],
  )
  const apps = useMemo(() => [...new Set(grants.map((g) => g.app))].sort(), [grants])
  const hasSample = grants.some((g) => g.sample)
  const reviewed = grants.filter((g) => g.review !== 'pending').length
  const visibleFindings = f.filter((x) => severity === 'all' || x.severity === severity)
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
      const incoming = parseCsv(await file.text(), app.trim() || 'Imported')
      if (!incoming.length) {
        setMsg('No grants found in that CSV — check it has an email/login column (email, Email Address, login, user…) and at least one data row.')
        return
      }
      const { grants: merged, added, updated } = mergeGrants(grants, incoming)
      setGrants(merged)
      setMsg(`Imported ${file.name}: ${added} new grant${added === 1 ? '' : 's'}, ${updated} updated (duplicates merged, review decisions kept).`)
    } catch {
      setMsg('Could not read that file. Export a fresh users CSV and try again.')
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
      role: form.role.trim() || 'member',
      admin: isAdminRole(form.role),
      mfa: form.mfa,
      external: form.external,
      employment: form.employment,
      lastLogin: form.lastLogin,
      lastLoginKnown: form.lastLogin !== '',
      review: 'pending',
    }
    const { grants: merged, added } = mergeGrants(grants, [grant])
    setGrants(merged)
    setForm({ ...form, email: '', name: '' })
    setMsg(added ? `Added ${email} to ${grant.app}.` : `Updated the existing ${grant.app} grant for ${email} (no duplicate created).`)
  }

  const clearSample = () => {
    setGrants((prev) => prev.filter((g) => !g.sample))
    setMsg('SAMPLE data cleared. Import your own users CSV to start a real audit.')
  }
  const startBlank = () => {
    if (grants.length && !window.confirm(`Delete all ${grants.length} grants and review decisions on this device? Export a JSON backup first if unsure.`)) return
    setGrants([])
    setMsg('Started blank. Follow the 3 import steps below.')
    setTab('People')
  }

  const onboarding = (
    <section className="card onboard" aria-label="How to import your access data">
      <h2>How to import — 3 steps</h2>
      <ol className="steps">
        <li><b>1 · Export</b><span>In each app (Slack, GitHub, Google Workspace, AWS…), open the admin console and export the users/members list as CSV.</span></li>
        <li><b>2 · Import</b><span>On the People tab, name the app and pick the CSV. Columns like email, name, role, mfa, last_login, status are recognised automatically; re-importing merges duplicates instead of doubling them.</span></li>
        <li><b>3 · Review</b><span>Fix HIGH findings first, then approve/revoke every grant on the Review tab and export the checklist CSV for your records.</span></li>
      </ol>
      <div className="row">
        <button className="on" onClick={() => setTab('People')}>Go to import</button>
        {grants.length === 0 && <button onClick={() => { setGrants(sampleGrants()); setMsg('SAMPLE data loaded — explore freely, then clear it.') }}>Load SAMPLE data</button>}
      </div>
    </section>
  )

  const grantRow = (g: Grant, actions: React.ReactNode) => (
    <div key={g.id} className="grant">
      <div className="grant-main">
        <b>{g.name || g.email}</b>
        {g.sample && <span className="badge sample">SAMPLE</span>}
        {g.admin && <span className="badge admin">ADMIN</span>}
        {g.employment === 'leaver' && <span className="badge danger">LEAVER</span>}
        {g.employment === 'deactivated' && <span className="badge">DEACTIVATED</span>}
        {g.employment === 'invited' && <span className="badge ext">INVITED</span>}
        {g.external && <span className="badge ext">EXTERNAL</span>}
        <span className="grant-sub">
          {g.email} · {g.app} · {g.role} · MFA {g.mfa ? '✓ on' : '✗ off'} · last login {lastSeen(g)}
        </span>
      </div>
      <div className="grant-actions">{actions}</div>
    </div>
  )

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
        <b>Honest limit:</b> import-based audit — no live SaaS API connection in v1. Export the users CSV from each
        app admin console and import it here; revocation still happens in that console.
      </p>
      {hasSample && (
        <p className="samplebar" role="status">
          <span><b>SAMPLE data</b> — 14 fictional grants (northwind.example) so you can see findings and reviews working. Dates are relative to today.</span>
          <button onClick={clearSample}>Clear sample &amp; start blank</button>
        </p>
      )}
      {msg && <p className="msg" role="status" aria-live="polite">{msg}</p>}

      {tab === 'Checkpoint' && (
        <>
          <section className="grid" aria-label="Audit summary">
            <div className="card big"><b>{grants.length}</b><span>access grants · {apps.length} apps</span></div>
            <div className="card big red"><b>{counts.high}</b><span>high findings</span></div>
            <div className="card big"><b>{grants.filter((g) => g.admin).length}</b><span>admins total</span></div>
            <div className="card big"><b>{reviewed}/{grants.length}</b><span>reviewed</span></div>
          </section>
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
                    {s === 'all' ? `All ${f.length}` : `${s[0].toUpperCase() + s.slice(1)} ${counts[s]}`}
                  </button>
                ))}
              </div>
              {f.length === 0 && <p className="clean">✅ No findings. Clean checkpoint.</p>}
              {f.length > 0 && visibleFindings.length === 0 && <p>No {severity} findings.</p>}
              {visibleFindings.map((x) => (
                <div key={x.id} className={'finding ' + x.severity}>
                  <b>{x.severity.toUpperCase()} · {x.kind}</b>
                  <span>{x.detail}</span>
                </div>
              ))}
            </>
          )}
        </>
      )}

      {tab === 'People' && (
        <>
          {grants.length === 0 && onboarding}
          <section className="card">
            <h2>Import users CSV (per app)</h2>
            <p className="muted">Real exports work as-is: Slack member list (status = role, has-2fa), Google Workspace download (Email Address, Last sign-in, 2-Step Verification), GitHub org membership report (login, role, 2fa_enabled), Microsoft 365 (User principal name, Account enabled, MFA status), Okta (email, status), AWS IAM credential report (user, mfa_active, password_last_used) — plus generic email/name/role/mfa/last_login/status. Quoted commas handled; duplicates merge and keep review decisions; exports without a last-login column report dormancy as unknown, not “never”.</p>
            <div className="row">
              <label htmlFor="import-app">App name</label>
              <input id="import-app" value={app} onChange={(e) => setApp(e.target.value)} list="known-apps" />
              <datalist id="known-apps">
                {['Slack', 'GitHub', 'Google Workspace', 'Notion', 'AWS', 'Stripe', ...apps].filter((v, i, a) => a.indexOf(v) === i).map((a) => <option key={a} value={a} />)}
              </datalist>
              <label htmlFor="import-file">Users CSV file</label>
              <input
                id="import-file"
                type="file"
                accept=".csv,text/csv"
                onChange={async (e) => {
                  const file = e.target.files?.[0]
                  e.target.value = '' // allow re-importing the same file
                  if (file) await importCsv(file)
                }}
              />
            </div>
            <h3>Add one grant</h3>
            <div className="row">
              <label className="sr" htmlFor="f-email">Email</label>
              <input id="f-email" type="email" placeholder="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
              <label className="sr" htmlFor="f-name">Name</label>
              <input id="f-name" placeholder="name (optional)" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              <label className="sr" htmlFor="f-role">Role</label>
              <input id="f-role" placeholder="role (admin/member)" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} />
              <label htmlFor="f-last">Last login (blank = unknown)</label>
              <input id="f-last" type="date" value={form.lastLogin} onChange={(e) => setForm({ ...form, lastLogin: e.target.value })} />
              <label><input type="checkbox" checked={form.mfa} onChange={(e) => setForm({ ...form, mfa: e.target.checked })} /> MFA</label>
              <label><input type="checkbox" checked={form.external} onChange={(e) => setForm({ ...form, external: e.target.checked })} /> External</label>
              <label className="sr" htmlFor="f-emp">Employment</label>
              <select id="f-emp" value={form.employment} onChange={(e) => setForm({ ...form, employment: e.target.value })}>
                <option value="active">active</option>
                <option value="leaver">leaver</option>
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
              <h2>{a} — {visibleGrants.filter((g) => g.app === a).length} of {grants.filter((g) => g.app === a).length} people, {grants.filter((g) => g.app === a && g.admin).length} admins</h2>
              {visibleGrants.filter((g) => g.app === a).map((g) =>
                grantRow(g, (
                  <button aria-label={`Remove ${g.email} from ${g.app}`} onClick={() => setGrants((prev) => prev.filter((x) => x.id !== g.id))}>Remove</button>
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
              <div className="progress" role="progressbar" aria-valuenow={reviewed} aria-valuemin={0} aria-valuemax={grants.length} aria-label="Review progress">
                <div style={{ width: `${grants.length ? (reviewed / grants.length) * 100 : 0}%` }} />
              </div>
              <p className="muted">{reviewed} of {grants.length} reviewed. Decisions save on this device automatically and survive re-imports.</p>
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
            <button onClick={() => dl('accesswarden-backup.json', JSON.stringify(grants, null, 2))}>JSON backup</button>
            <button onClick={() => dl('access-review.csv', reviewCsv(grants))}>Review CSV</button>
            <button onClick={() => window.print()}>Print audit report</button>
            <button onClick={() => { if (grants.some((g) => !g.sample) && !window.confirm('Replace your current grants with SAMPLE data? Export a JSON backup first if unsure.')) return; setGrants(sampleGrants()); setMsg('SAMPLE data restored (dates relative to today).') }}>Restore SAMPLE data</button>
            {hasSample && <button onClick={clearSample}>Clear SAMPLE data</button>}
            <button className="danger" onClick={startBlank}>Start blank (delete all grants)</button>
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
                  const restored = sanitizeGrants(JSON.parse(await file.text()))
                  if (!restored) { setMsg('That file is not an AccessWarden backup (expected a JSON list of grants).'); return }
                  if (grants.length && !window.confirm(`Replace current ${grants.length} grants with ${restored.length} from backup?`)) return
                  setGrants(restored)
                  setMsg(`Restored ${restored.length} grants from backup.`)
                } catch {
                  setMsg('Could not read that backup file.')
                }
              }}
            />
          </p>
          <p className="muted">Local-first, no login — grants and review decisions stay on this device. Backend: Python FastAPI + PostgreSQL in server/.</p>
        </section>
      )}

      <footer>AccessWarden v0.2.0 · local-first · import-based audit, decisions exported — revocation happens in each SaaS admin console.</footer>
    </div>
  )
}
