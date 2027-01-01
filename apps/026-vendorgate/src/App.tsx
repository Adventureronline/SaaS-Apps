import { useEffect, useMemo, useRef, useState } from 'react'
import { sample, evaluate, parseImport, decisionBriefHtml, decisionBriefMd, toCSV, safeUrl, DATA_CLASSES, DEFAULT_POLICY, type Assessment, type Policy, type Tri, type VerdictStatus } from './lib'

const load = <T,>(k: string, fb: () => T): T => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) as T : fb() } catch { return fb() } }
const LANES: VerdictStatus[] = ['APPROVE', 'APPROVE WITH CONDITIONS', 'INSUFFICIENT EVIDENCE', 'BLOCK']
const laneClass = (s: VerdictStatus) => s === 'APPROVE' ? 'ok' : s === 'BLOCK' ? 'block' : s === 'INSUFFICIENT EVIDENCE' ? 'insuff' : 'cond'
const blank = (): Assessment => ({ id: `vg-${Date.now().toString(36)}`, vendor: '', product: '', dataClasses: [], training: 'unknown', retentionDays: null, subprocessors: null, evidenceExpiry: '', dpa: 'unknown', region: '', exitPlan: 'unknown', humanReview: 'unknown', criticality: 'medium', evidenceUrl: '' })

export default function App() {
  const [rows, setRows] = useState<Assessment[]>(() => load('vendorgate.rows', sample))
  const [isSample, setIsSample] = useState(() => load('vendorgate.sample', () => true))
  const [policy, setPolicy] = useState<Policy>(() => load('vendorgate.policy', () => DEFAULT_POLICY))
  const [tab, setTab] = useState<'gate' | 'add' | 'compare' | 'policy'>('gate')
  const [form, setForm] = useState<Assessment>(blank)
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
      const { rows: got, skipped } = parseImport(await f.text())
      if (!got.length) { setMsg(`No valid rows in that file (${skipped} skipped). Nothing changed.`); return }
      setRows(isSample ? got : [...rows, ...got]); setIsSample(false); setTab('gate')
      setMsg(`Imported ${got.length} vendor(s)${skipped ? `, ${skipped} bad row(s) skipped — never guessed` : ''}.${isSample ? ' Sample data replaced.' : ''}`)
    } catch (e) { setMsg('Import failed: ' + (e as Error).message) }
  }
  const addForm = () => {
    if (!form.vendor.trim()) { setMsg('Vendor name is required.'); return }
    setRows(isSample ? [form] : [...rows, form]); setIsSample(false); setForm(blank()); setTab('gate'); setMsg(`${form.vendor} sent to the gate.`)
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
    ['Reasons', a => verdicts.get(a.id)!.reasons.filter(r => r.level !== 'pass').map(r => r.text).join(' ') || 'All checks pass.'],
  ]

  return <div className="app">
    <div className="barrier" aria-hidden />
    <header>
      <div className="gate-icon" aria-hidden>⛩</div>
      <div><h1>VENDORGATE</h1><p>Before you sign an AI vendor, gate it: will it train on your data, how long does it keep it, is the evidence current, can you exit?</p></div>
    </header>
    {isSample && rows.length > 0 && <p className="sample-note">Showing SAMPLE vendors (relative dates) — import or add a real vendor and the sample is replaced.</p>}
    <nav className="tabs" role="tablist">
      {(['gate', 'add', 'compare', 'policy'] as const).map(t =>
        <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
          {t === 'gate' ? 'Gate lanes' : t === 'add' ? 'Add / Import' : t === 'compare' ? 'Compare' : 'Policy & Export'}</button>)}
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
              const v = verdicts.get(a.id)!; const link = safeUrl(a.evidenceUrl)
              return <article key={a.id} className="card">
                <div className={`stamp ${laneClass(lane)}`}>{lane}</div>
                <h3>{a.vendor}</h3>
                <p className="sub">{a.product || '—'} · {a.criticality} criticality · data: {a.dataClasses.join(', ') || 'not recorded'}</p>
                <ul>{v.reasons.map((r, j) => <li key={j} className={r.level}>{r.text}</li>)}</ul>
                {link && <p><a href={link} target="_blank" rel="noopener noreferrer">Evidence</a></p>}
                <button className="ghost" onClick={() => { setRows(rows.filter(x => x.id !== a.id)); setMsg(`${a.vendor} removed from the gate.`) }}>Remove</button>
              </article>
            })}
            {counts[i] === 0 && <p className="lane-empty">Lane clear — no vendors here.</p>}
          </div>)}
        </section>)}

    {tab === 'add' && <section className="panel">
      <h2>Import assessments</h2>
      <p>CSV or JSON. Columns: vendor, product, data_classes (personal;financial;health;source-code;internal;public), training, retention_days, subprocessors, evidence_expiry, dpa, region, exit_plan, human_review, criticality, evidence_url. Aliases accepted; bad rows skipped and counted, never guessed. Unknown answers never pass the gate.</p>
      <input ref={fileRef} type="file" accept=".csv,.json,text/csv,application/json" hidden
        onChange={e => { const f = e.target.files?.[0]; if (f) onFile(f); e.target.value = '' }} />
      <button onClick={() => fileRef.current?.click()}>Choose CSV / JSON file</button>
      <h2>Add one vendor</h2>
      <div className="form">
        <label>Vendor *<input value={form.vendor} onChange={e => setForm({ ...form, vendor: e.target.value })} placeholder="Acme AI" /></label>
        <label>Product / model<input value={form.product} onChange={e => setForm({ ...form, product: e.target.value })} /></label>
        <fieldset><legend>Data classes sent</legend>
          {DATA_CLASSES.map(c => <label key={c} className="check"><input type="checkbox" checked={form.dataClasses.includes(c)}
            onChange={e => setForm({ ...form, dataClasses: e.target.checked ? [...form.dataClasses, c] : form.dataClasses.filter(x => x !== c) })} />{c}</label>)}
        </fieldset>
        {tri('Trains on your data?', 'training')}
        <label>Retention days (blank = unknown)<input type="number" min="0" value={form.retentionDays ?? ''}
          onChange={e => setForm({ ...form, retentionDays: e.target.value === '' ? null : Math.max(0, Number(e.target.value)) })} /></label>
        <label>Subprocessors (blank = unknown)<input value={form.subprocessors ?? ''}
          onChange={e => setForm({ ...form, subprocessors: e.target.value.trim() ? e.target.value : null })} placeholder="Cloud host (EU), none…" /></label>
        <label>SOC 2 / ISO evidence expiry<input type="date" value={form.evidenceExpiry} onChange={e => setForm({ ...form, evidenceExpiry: e.target.value })} /></label>
        {tri('DPA signed?', 'dpa')}
        <label>Data region<input value={form.region} onChange={e => setForm({ ...form, region: e.target.value })} placeholder="EU" /></label>
        {tri('Exit / export plan?', 'exitPlan')}
        {tri('Human review?', 'humanReview')}
        <label>Criticality<select value={form.criticality} onChange={e => setForm({ ...form, criticality: e.target.value as Assessment['criticality'] })}>
          <option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select></label>
        <label>Evidence URL (https)<input value={form.evidenceUrl} onChange={e => setForm({ ...form, evidenceUrl: e.target.value })} placeholder="https://…" /></label>
      </div>
      <p className="preview">Gate preview: <strong>{evaluate(form, policy).status}</strong> — {evaluate(form, policy).reasons.filter(r => r.level !== 'pass').map(r => r.text).join(' ') || 'all checks pass.'}</p>
      <button onClick={addForm}>Send to gate</button>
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
      <p>Fixed rules: training on sensitive data (personal/financial/health) blocks; no DPA with sensitive data blocks; expired evidence blocks at high criticality; unknown training/retention/DPA/evidence never passes.</p>
      <h2>Export decision brief</h2>
      <div className="row">
        <button onClick={() => download('vendorgate-brief.html', decisionBriefHtml(rows, policy), 'text/html')}>Brief (HTML)</button>
        <button onClick={() => download('vendorgate-brief.md', decisionBriefMd(rows, policy), 'text/markdown')}>Brief (Markdown)</button>
        <button onClick={() => download('vendorgate-assessments.csv', toCSV(rows, policy), 'text/csv')}>Assessments (CSV)</button>
        <button className="ghost" onClick={() => { setRows([]); setIsSample(false); setMsg('Gate cleared.') }}>Clear all</button>
      </div>
      <p>Exports escape all vendor text and keep only http/https evidence links.</p>
    </section>}
    <footer>VendorGate v0.1.0 · local-first, no login, zero LLM calls · Backend: Python FastAPI + PostgreSQL in server/</footer>
  </div>
}
