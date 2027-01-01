import { useEffect, useMemo, useRef, useState } from 'react'
import {
  sample, evaluate, parseImport, decisionBriefHtml, decisionBriefMd, toCSV, evidenceIcs,
  makeBackup, upsertRows, ensureUniqueIds, signOff, signOffDrift, isValidDate,
  safeUrl, DATA_CLASSES, DEFAULT_POLICY, type Assessment, type Policy, type Tri, type VerdictStatus,
} from './lib'

const load = <T,>(k: string, fb: () => T): T => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) as T : fb() } catch { return fb() } }
const LANES: VerdictStatus[] = ['APPROVE', 'APPROVE WITH CONDITIONS', 'INSUFFICIENT EVIDENCE', 'BLOCK']
const laneClass = (s: VerdictStatus) => s === 'APPROVE' ? 'ok' : s === 'BLOCK' ? 'block' : s === 'INSUFFICIENT EVIDENCE' ? 'insuff' : 'cond'
const blank = (): Assessment => ({ id: `vg-${Date.now().toString(36)}`, vendor: '', product: '', dataClasses: [], training: 'unknown', retentionDays: null, subprocessors: null, evidenceExpiry: '', dpa: 'unknown', region: '', exitPlan: 'unknown', humanReview: 'unknown', criticality: 'medium', evidenceUrl: '' })

export default function App() {
  const [rows, setRows] = useState<Assessment[]>(() => ensureUniqueIds(load('vendorgate.rows', sample)))
  const [isSample, setIsSample] = useState(() => load('vendorgate.sample', () => true))
  const [policy, setPolicy] = useState<Policy>(() => load('vendorgate.policy', () => DEFAULT_POLICY))
  const [tab, setTab] = useState<'gate' | 'add' | 'compare' | 'policy'>('gate')
  const [form, setForm] = useState<Assessment>(blank)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [signBy, setSignBy] = useState<Record<string, string>>({})
  const [msg, setMsg] = useState('')
  const [cmp, setCmp] = useState<[string, string]>(['', ''])
  const fileRef = useRef<HTMLInputElement>(null)
  useEffect(() => { localStorage.setItem('vendorgate.rows', JSON.stringify(rows)) }, [rows])
  useEffect(() => { localStorage.setItem('vendorgate.sample', JSON.stringify(isSample)) }, [isSample])
  useEffect(() => { localStorage.setItem('vendorgate.policy', JSON.stringify(policy)) }, [policy])
  const verdicts = useMemo(() => new Map(rows.map(a => [a.id, evaluate(a, policy)])), [rows, policy])
  const counts = useMemo(() => LANES.map(l => rows.filter(a => verdicts.get(a.id)!.status === l).length), [rows, verdicts])

  const download = (name: string, text: string, type: string) => {
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); URL.revokeObjectURL(a.href)
  }
  const onFile = async (f: File) => {
    try {
      const got = parseImport(await f.text())
      if (!got.rows.length) { setMsg(`No valid rows in that file (${got.skipped} skipped). Nothing changed.`); return }
      if (got.backup) {
        // Backup restore replaces everything, incl. policy + sample flag.
        setRows(ensureUniqueIds(got.rows)); if (got.policy) setPolicy(got.policy)
        setIsSample(got.isSample === true); setEditingId(null); setTab('gate')
        setMsg(`Backup restored: ${got.rows.length} vendor(s)${got.skipped ? `, ${got.skipped} bad row(s) skipped` : ''}${got.isSample ? ' (sample data)' : ''}.`)
        return
      }
      // First real import purges the sample; re-import upserts by vendor+product.
      const { rows: next, added, updated } = upsertRows(isSample ? [] : rows, got.rows)
      setRows(next); setIsSample(false); setTab('gate')
      setMsg(`Imported: ${added} added, ${updated} updated in place (no duplicates)${got.skipped ? `, ${got.skipped} bad row(s) skipped — never guessed` : ''}.${isSample ? ' Sample data replaced.' : ''}`)
    } catch (e) { setMsg('Import failed: ' + (e as Error).message) }
  }
  const saveForm = () => {
    if (!form.vendor.trim()) { setMsg('Vendor name is required.'); return }
    if (editingId) {
      // Edit / re-assess in place: same row, same id, sign-off snapshot kept
      // (drift warning fires if the verdict moved). Editing a sample vendor
      // makes it real, so the rest of the sample is purged.
      const updated = { ...form, id: editingId }
      setRows(isSample ? [updated] : rows.map(x => x.id === editingId ? updated : x))
      setIsSample(false); setEditingId(null); setForm(blank()); setTab('gate')
      setMsg(`${updated.vendor} re-assessed in place — now ${evaluate(updated, policy).status}.${isSample ? ' Sample data replaced.' : ''}`)
      return
    }
    const { rows: next, added, updated } = upsertRows(isSample ? [] : rows, [form])
    setRows(next); setIsSample(false); setForm(blank()); setTab('gate')
    setMsg(updated ? `${form.vendor} already at the gate — updated in place, not duplicated.` : `${form.vendor} sent to the gate.`)
    void added
  }
  const startEdit = (a: Assessment) => {
    setForm({ ...a, dataClasses: [...a.dataClasses] }); setEditingId(a.id); setTab('add')
    setMsg(`Editing ${a.vendor} — save to re-assess in place.${a.signOff ? ' Its sign-off snapshot stays frozen; drift will warn if the verdict changes.' : ''}`)
  }
  const cancelEdit = () => { setEditingId(null); setForm(blank()); setTab('gate'); setMsg('Edit cancelled — nothing changed.') }
  const doSignOff = (a: Assessment) => {
    try {
      const signed = signOff(a, signBy[a.id] || '', policy)
      setRows(isSample ? [signed] : rows.map(x => x.id === a.id ? signed : x))
      setIsSample(false)
      setMsg(`${a.vendor} signed off by ${signed.signOff!.assessedBy} as ${signed.signOff!.verdict} (${signed.signOff!.date}).${isSample ? ' Sample data replaced.' : ''}`)
    } catch (e) { setMsg((e as Error).message) }
  }
  const tri = (label: string, key: 'training' | 'dpa' | 'exitPlan' | 'humanReview') => (
    <label>{label}<select value={form[key]} onChange={e => setForm({ ...form, [key]: e.target.value as Tri })}>
      <option value="unknown">Unknown</option><option value="yes">Yes</option><option value="no">No</option></select></label>)
  const cmpRows = cmp.map(id => rows.find(a => a.id === id)).filter(Boolean) as Assessment[]
  const fields: [string, (a: Assessment) => string][] = [
    ['Verdict', a => verdicts.get(a.id)!.status], ['Product', a => a.product || '—'],
    ['Data sent', a => a.dataClasses.join(', ') || 'not recorded'], ['Trains on data', a => a.training],
    ['Retention', a => a.retentionDays === null ? 'unknown' : a.retentionDays + 'd'],
    ['Subprocessors', a => a.subprocessors ?? 'unknown'], ['Evidence expiry', a => a.evidenceExpiry || 'not recorded'],
    ['DPA', a => a.dpa], ['Region', a => a.region || 'unknown'], ['Exit plan', a => a.exitPlan],
    ['Human review', a => a.humanReview], ['Criticality', a => a.criticality],
    ['Sign-off', a => a.signOff ? `${a.signOff.assessedBy}, ${a.signOff.date} — ${a.signOff.verdict}${signOffDrift(a, policy) ? ' ⚠ drift' : ''}` : 'not signed off'],
    ['Reasons', a => verdicts.get(a.id)!.reasons.filter(r => r.level !== 'pass').map(r => r.text).join(' ') || 'All checks pass.'],
  ]
  const formUnknownClasses = form.dataClasses.filter(c => !DATA_CLASSES.includes(c))

  return <div className="app">
    <div className="barrier" aria-hidden />
    <header>
      <div className="gate-icon" aria-hidden>⛩</div>
      <div><h1>VENDORGATE</h1><p>Before you sign an AI vendor, gate it: will it train on your data, how long does it keep it, is the evidence current, can you exit?</p></div>
    </header>
    {isSample && rows.length > 0 && <p className="sample-note">Showing SAMPLE vendors (relative dates) — import or add a real vendor and the sample is replaced. Exports label sample data as SAMPLE.</p>}
    <nav className="tabs" role="tablist">
      {(['gate', 'add', 'compare', 'policy'] as const).map(t =>
        <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
          {t === 'gate' ? 'Gate lanes' : t === 'add' ? (editingId ? 'Edit vendor' : 'Add / Import') : t === 'compare' ? 'Compare' : 'Policy & Export'}</button>)}
    </nav>
    {msg && <p className="msg" role="status">{msg}</p>}

    {tab === 'gate' && (rows.length === 0
      ? <section className="empty"><h2>No vendors at the gate yet</h2>
          <p>This is an empty checkpoint, not a finding. Add a vendor or import assessments (CSV/JSON) to get verdicts.</p>
          <button onClick={() => setTab('add')}>Add / import a vendor</button></section>
      : <section className="lanes">
          {LANES.map((lane, i) => <div key={lane} className={`lane ${laneClass(lane)}`}>
            <h2>{lane} <span className="count">{counts[i]}</span></h2>
            {rows.filter(a => verdicts.get(a.id)!.status === lane).map(a => {
              const v = verdicts.get(a.id)!; const link = safeUrl(a.evidenceUrl); const drift = signOffDrift(a, policy)
              return <article key={a.id} className="card">
                <div className={`stamp ${laneClass(lane)}`}>{lane}</div>
                <h3>{a.vendor}</h3>
                <p className="sub">{a.product || '—'} · {a.criticality} criticality · data: {a.dataClasses.join(', ') || 'not recorded'}</p>
                <ul>{v.reasons.map((r, j) => <li key={j} className={r.level}>{r.text}</li>)}</ul>
                {link && <p><a href={link} target="_blank" rel="noopener noreferrer">Evidence</a></p>}
                {a.signOff
                  ? <p className="signoff">✍ Signed off by {a.signOff.assessedBy} on {a.signOff.date} — verdict then: <strong>{a.signOff.verdict}</strong></p>
                  : <p className="signoff">Not signed off yet.</p>}
                {drift && <p className="drift" role="alert">⚠ {drift}</p>}
                <div className="row">
                  <input aria-label={`Assessed by for ${a.vendor}`} placeholder="Assessed by" value={signBy[a.id] || ''}
                    onChange={e => setSignBy({ ...signBy, [a.id]: e.target.value })} />
                  <button className="ghost" onClick={() => doSignOff(a)}>{a.signOff ? 'Re-sign' : 'Sign off'}</button>
                </div>
                <div className="row">
                  <button className="ghost" onClick={() => startEdit(a)}>Edit / re-assess</button>
                  <button className="ghost" onClick={() => { setRows(rows.filter(x => x.id !== a.id)); setMsg(`${a.vendor} removed from the gate.`) }}>Remove</button>
                </div>
              </article>
            })}
            {counts[i] === 0 && <p className="lane-empty">Lane clear — no vendors here.</p>}
          </div>)}
        </section>)}

    {tab === 'add' && <section className="panel">
      <h2>Import assessments / restore backup</h2>
      <p>CSV or JSON. Columns: vendor, product, data_classes (personal;financial;health;source-code;internal;public), training, retention_days, subprocessors, evidence_expiry, dpa, region, exit_plan, human_review, criticality, evidence_url. Aliases accepted; bad rows skipped and counted, never guessed. An unrecognised data class or invalid evidence date keeps the row flagged UNKNOWN — never passed. Re-importing the same vendor + product updates it in place (no duplicates). A VendorGate backup JSON restores rows, policy and sign-offs. Unknown answers never pass the gate.</p>
      <input ref={fileRef} type="file" accept=".csv,.json,text/csv,application/json" hidden
        onChange={e => { const f = e.target.files?.[0]; if (f) onFile(f); e.target.value = '' }} />
      <button onClick={() => fileRef.current?.click()}>Choose CSV / JSON file</button>
      <h2>{editingId ? `Edit / re-assess: ${form.vendor || 'vendor'}` : 'Add one vendor'}</h2>
      <div className="form">
        <label>Vendor *<input value={form.vendor} onChange={e => setForm({ ...form, vendor: e.target.value })} placeholder="Acme AI" /></label>
        <label>Product / model<input value={form.product} onChange={e => setForm({ ...form, product: e.target.value })} /></label>
        <fieldset><legend>Data classes sent</legend>
          {DATA_CLASSES.map(c => <label key={c} className="check"><input type="checkbox" checked={form.dataClasses.includes(c)}
            onChange={e => setForm({ ...form, dataClasses: e.target.checked ? [...form.dataClasses, c] : form.dataClasses.filter(x => x !== c) })} />{c}</label>)}
          {formUnknownClasses.map(c => <label key={c} className="check unknown-class"><input type="checkbox" checked
            onChange={() => setForm({ ...form, dataClasses: form.dataClasses.filter(x => x !== c) })} />{c} (unrecognised — unknown)</label>)}
        </fieldset>
        {tri('Trains on your data?', 'training')}
        <label>Retention days (blank = unknown)<input type="number" min="0" value={form.retentionDays ?? ''}
          onChange={e => setForm({ ...form, retentionDays: e.target.value === '' ? null : Math.max(0, Number(e.target.value)) })} /></label>
        <label>Subprocessors (blank = unknown)<input value={form.subprocessors ?? ''}
          onChange={e => setForm({ ...form, subprocessors: e.target.value.trim() ? e.target.value : null })} placeholder="Cloud host (EU), none…" /></label>
        <label>SOC 2 / ISO evidence expiry<input type="date" value={isValidDate(form.evidenceExpiry) ? form.evidenceExpiry : ''}
          onChange={e => setForm({ ...form, evidenceExpiry: e.target.value })} />
          {form.evidenceExpiry && !isValidDate(form.evidenceExpiry) &&
            <span className="drift">Recorded value “{form.evidenceExpiry}” is not a valid date — treated as UNKNOWN, never current. Pick the real expiry to fix it.</span>}</label>
        {tri('DPA signed?', 'dpa')}
        <label>Data region<input value={form.region} onChange={e => setForm({ ...form, region: e.target.value })} placeholder="EU" /></label>
        {tri('Exit / export plan?', 'exitPlan')}
        {tri('Human review?', 'humanReview')}
        <label>Criticality<select value={form.criticality} onChange={e => setForm({ ...form, criticality: e.target.value as Assessment['criticality'] })}>
          <option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select></label>
        <label>Evidence URL (https)<input value={form.evidenceUrl} onChange={e => setForm({ ...form, evidenceUrl: e.target.value })} placeholder="https://…" /></label>
      </div>
      <p className="preview">Gate preview: <strong>{evaluate(form, policy).status}</strong> — {evaluate(form, policy).reasons.filter(r => r.level !== 'pass').map(r => r.text).join(' ') || 'all checks pass.'}</p>
      <div className="row">
        <button onClick={saveForm}>{editingId ? 'Save re-assessment' : 'Send to gate'}</button>
        {editingId && <button className="ghost" onClick={cancelEdit}>Cancel edit</button>}
      </div>
    </section>}

    {tab === 'compare' && <section className="panel">
      <h2>Compare vendors side-by-side</h2>
      {rows.length < 2 ? <p>Add at least two vendors to compare them.</p> : <>
        <div className="form">
          {[0, 1].map(i => <label key={i}>Vendor {i + 1}<select value={cmp[i]} onChange={e => { const n: [string, string] = [...cmp]; n[i] = e.target.value; setCmp(n) }}>
            <option value="">Choose…</option>{rows.map(a => <option key={a.id} value={a.id}>{a.vendor}</option>)}</select></label>)}
        </div>
        {cmpRows.length === 2 && <div className="table-wrap"><table>
          <thead><tr><th>Check</th>{cmpRows.map(a => <th key={a.id}>{a.vendor}</th>)}</tr></thead>
          <tbody>{fields.map(([label, get]) => <tr key={label}><th>{label}</th>{cmpRows.map(a => <td key={a.id}>{get(a)}</td>)}</tr>)}</tbody>
        </table></div>}
      </>}
    </section>}

    {tab === 'policy' && <section className="panel">
      <h2>Gate policy</h2>
      <div className="form">
        <label>Max retention (days)<input type="number" min="0" value={policy.maxRetentionDays}
          onChange={e => setPolicy({ ...policy, maxRetentionDays: Math.max(0, Number(e.target.value) || 0) })} /></label>
        <label>Evidence expiry warning (days)<input type="number" min="0" value={policy.evidenceWarnDays}
          onChange={e => setPolicy({ ...policy, evidenceWarnDays: Math.max(0, Number(e.target.value) || 0) })} /></label>
      </div>
      <p>Fixed rules: training on sensitive data (personal/financial/health) blocks; no DPA with sensitive data blocks; expired evidence blocks at high criticality; unknown training/retention/DPA/evidence never passes; an invalid evidence date is unknown, never current.</p>
      <h2>Export decision brief / backup</h2>
      <div className="row">
        <button onClick={() => download('vendorgate-brief.html', decisionBriefHtml(rows, policy, undefined, isSample), 'text/html')}>Brief (HTML)</button>
        <button onClick={() => download('vendorgate-brief.md', decisionBriefMd(rows, policy, undefined, isSample), 'text/markdown')}>Brief (Markdown)</button>
        <button onClick={() => download('vendorgate-assessments.csv', toCSV(rows, policy, undefined, isSample), 'text/csv')}>Assessments (CSV)</button>
        <button onClick={() => download('vendorgate-evidence-expiry.ics', evidenceIcs(rows, undefined, isSample), 'text/calendar')}>Evidence expiries (.ics)</button>
        <button onClick={() => download('vendorgate-backup.json', makeBackup(rows, policy, isSample), 'application/json')}>Backup (JSON)</button>
        <button className="ghost" onClick={() => { setRows([]); setIsSample(false); setEditingId(null); setMsg('Gate cleared.') }}>Clear all</button>
      </div>
      <p>Exports escape all vendor text, keep only http/https evidence links, include sign-off snapshots (with drift warnings), and label sample data as SAMPLE. Restore a backup from Add / Import — it replaces rows, policy and sign-offs.</p>
    </section>}
    <footer>VendorGate v0.2.0 · local-first, no login, zero LLM calls · Backend: Python FastAPI + PostgreSQL in server/</footer>
  </div>
}
