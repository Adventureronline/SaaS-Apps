import { useEffect, useMemo, useState } from 'react'
import { evaluate, parseImport, downstreamImpact, incidentBrief, incidentCSV, sampleRuns, fmtLag, type Run, type PipelineHealth, type RunStatus } from './lib'

const load = <T,>(k: string, f: () => T): T => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) as T : f() } catch { return f() } }
const STATUS_CLASS: Record<string, string> = { FRESH: 'fresh', 'AT RISK': 'risk', STALE: 'stale', FAILED: 'failed', 'NEVER RAN': 'never', UNKNOWN: 'unknown' }
function download(name: string, text: string, type: string) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); URL.revokeObjectURL(a.href)
}
function Sparkline({ h }: { h: PipelineHealth }) {
  const recent = h.runs.slice(-14)
  const max = Math.max(1, ...recent.map(r => r.rows ?? 0))
  return <div className="spark" title="Recent runs (bar = rows written)">
    {recent.map(r => <span key={r.id} className={`bar ${r.status}`} style={{ height: `${r.rows === null ? 18 : Math.max(8, (r.rows / max) * 100)}%` }} title={`${r.ts || 'no timestamp'} · ${r.status} · ${r.rows ?? 'rows unknown'}`} />)}
  </div>
}
export default function App() {
  const [now, setNow] = useState(Date.now())
  const [isSample, setIsSample] = useState(() => load('freshpipe.sample', () => true))
  const [runs, setRuns] = useState<Run[]>(() => load('freshpipe.runs', () => sampleRuns(Date.now())))
  const [text, setText] = useState('')
  const [msg, setMsg] = useState('')
  const [form, setForm] = useState({ pipeline: '', owner: '', interval: '60', sla: '240', status: 'success' as RunStatus, rows: '', downstream: '' })
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 60000); return () => clearInterval(t) }, [])
  useEffect(() => { localStorage.setItem('freshpipe.runs', JSON.stringify(runs)); localStorage.setItem('freshpipe.sample', JSON.stringify(isSample)) }, [runs, isSample])
  const health = useMemo(() => evaluate(runs, now), [runs, now])
  const counts = useMemo(() => { const c: Record<string, number> = {}; for (const h of health) c[h.status] = (c[h.status] ?? 0) + 1; return c }, [health])
  const impact = downstreamImpact(health)
  function doImport(src: string) {
    try {
      const { runs: got, skipped } = parseImport(src)
      if (!got.length) { setMsg(`No usable rows found (${skipped} skipped). Need at least a pipeline name per row.`); return }
      setRuns(isSample ? got : [...runs, ...got]); setIsSample(false); setText('')
      setMsg(`Imported ${got.length} run(s)${skipped ? `, skipped ${skipped} bad row(s)` : ''}.${isSample ? ' Sample data replaced.' : ''}`)
    } catch (e) { setMsg(`Import failed: ${e instanceof Error ? e.message : String(e)}`) }
  }
  function addRun() {
    if (!form.pipeline.trim()) { setMsg('Pipeline name is required.'); return }
    const r: Run = {
      id: `m${Date.now()}`, pipeline: form.pipeline.trim(), owner: form.owner.trim(),
      intervalMin: Number(form.interval) > 0 ? Number(form.interval) : null,
      slaMin: Number(form.sla) > 0 ? Number(form.sla) : null,
      ts: new Date().toISOString(), status: form.status,
      rows: form.rows === '' ? null : Math.max(0, Number(form.rows)),
      downstream: form.downstream.split(/[;,]/).map(s => s.trim()).filter(Boolean),
    }
    setRuns(isSample ? [r] : [...runs, r]); setIsSample(false); setMsg(`Recorded ${r.status} run for ${r.pipeline} just now.`)
  }
  return <div className="wrap">
    <header>
      <div className="logo" aria-hidden>≈</div>
      <div><h1>FreshPipe</h1><p>Is the data actually fresh — or did the pipeline silently stall?</p></div>
      <div className="head-actions">
        <button onClick={() => download('freshpipe-incident-brief.md', incidentBrief(health, now), 'text/markdown')}>Incident brief (.md)</button>
        <button onClick={() => download('freshpipe-incident.csv', incidentCSV(health), 'text/csv')}>Export CSV</button>
      </div>
    </header>
    {isSample && <div className="sample-banner">SAMPLE data (relative timestamps) — import your run history to replace it. Nothing here is a finding about your pipelines.</div>}
    <section className="chips" aria-label="Summary">
      {['FRESH', 'AT RISK', 'STALE', 'FAILED', 'NEVER RAN', 'UNKNOWN'].map(s =>
        <span key={s} className={`chip ${STATUS_CLASS[s]}`}>{s} <b>{counts[s] ?? 0}</b></span>)}
      <span className="asof">as of {new Date(now).toLocaleTimeString()}</span>
    </section>
    {impact.length > 0 && <section className="impact"><h2>Downstream impact</h2>
      {impact.map(i => <p key={i.pipeline}><b>{i.pipeline}</b> ({i.status}) feeds: {i.consumers.length ? i.consumers.join(', ') : 'no consumers recorded'}</p>)}
    </section>}
    <main className="cards">
      {health.length === 0 && <div className="empty"><h2>No pipelines yet</h2><p>Import run history below or add a run manually. An empty list means “not checked yet” — not “all fresh”.</p></div>}
      {health.map(h => {
        const pct = h.lagMin !== null && h.slaMin ? Math.min(100, (h.lagMin / h.slaMin) * 100) : 0
        return <article key={h.pipeline} className={`card ${STATUS_CLASS[h.status]}`}>
          <div className="card-head"><h2>{h.pipeline}</h2><span className={`badge ${STATUS_CLASS[h.status]}`}>{h.status}</span></div>
          <p className="meta">{h.owner ? `owner ${h.owner} · ` : ''}every {h.intervalMin ? fmtLag(h.intervalMin) : 'unknown'} · SLA {h.slaMin ? fmtLag(h.slaMin) : 'not set'}</p>
          <div className="gauge" role="img" aria-label={`Freshness lag ${fmtLag(h.lagMin)} of SLA ${h.slaMin ? fmtLag(h.slaMin) : 'unknown'}`}>
            <div className={`flow ${STATUS_CLASS[h.status]}`} style={{ width: `${pct}%` }} />
            <span className="tick" style={{ left: '75%' }} />
          </div>
          <p className="lag">Lag <b>{fmtLag(h.lagMin)}</b>{h.missedRuns !== null && h.missedRuns > 0 ? <> · ~<b>{h.missedRuns}</b> missed run(s)</> : null}
            {h.running ? ' · run in progress' : ''}</p>
          <p className="meta">Last success: {h.lastSuccessTs ? new Date(h.lastSuccessTs).toLocaleString() : 'none recorded'} · latest rows: {h.latestRows ?? 'unknown'} (prior median {h.medianPriorRows ?? 'unknown'})</p>
          {(h.silentFailure || h.volumeAnomaly || h.clockSkew) && <p className="warn">
            {h.silentFailure ? '⚠ Silent failure: latest success wrote 0 rows. ' : ''}
            {h.volumeAnomaly ? `⚠ Volume anomaly (${h.volumeAnomaly}). ` : ''}
            {h.clockSkew ? '⚠ Future-dated run(s) — clock skew.' : ''}</p>}
          <Sparkline h={h} />
          <ul className="reasons">{h.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>
          {h.downstream.length > 0 && <p className="meta">Feeds: {h.downstream.join(', ')}</p>}
        </article>
      })}
    </main>
    <section className="panel"><h2>Import run history</h2>
      <p>CSV or JSON. Columns: <code>pipeline, owner, interval_minutes, sla_minutes, timestamp, status, rows_written, downstream</code> — Airflow/dbt-ish aliases accepted (<code>dag_id, execution_date, state</code>…). Bad rows are skipped and counted, never guessed. A row with no timestamp is kept and reads UNKNOWN, never fresh.</p>
      <textarea value={text} onChange={e => setText(e.target.value)} rows={5} placeholder={'pipeline,owner,interval_minutes,sla_minutes,timestamp,status,rows_written,downstream\norders_etl,data-eng,60,180,2027-01-01T11:30:00Z,success,12040,revenue_dashboard'} />
      <div className="row">
        <button className="primary" onClick={() => doImport(text)}>Import pasted data</button>
        <label className="file">Import file<input type="file" accept=".csv,.json,.txt" hidden onChange={e => { const f = e.target.files?.[0]; if (f) f.text().then(doImport) }} /></label>
        <button onClick={() => { setRuns(sampleRuns(Date.now())); setIsSample(true); setMsg('Sample data restored.') }}>Restore sample</button>
        <button onClick={() => { setRuns([]); setIsSample(false); setMsg('Cleared. No pipelines checked yet.') }}>Clear all</button>
      </div>
      {msg && <p className="msg" role="status">{msg}</p>}
    </section>
    <section className="panel"><h2>Record a run manually</h2>
      <div className="form">
        <label>Pipeline<input value={form.pipeline} onChange={e => setForm({ ...form, pipeline: e.target.value })} placeholder="orders_etl" /></label>
        <label>Owner<input value={form.owner} onChange={e => setForm({ ...form, owner: e.target.value })} placeholder="data-eng" /></label>
        <label>Interval (min)<input type="number" min="1" value={form.interval} onChange={e => setForm({ ...form, interval: e.target.value })} /></label>
        <label>Freshness SLA (min)<input type="number" min="1" value={form.sla} onChange={e => setForm({ ...form, sla: e.target.value })} /></label>
        <label>Status<select value={form.status} onChange={e => setForm({ ...form, status: e.target.value as RunStatus })}>
          <option value="success">success</option><option value="failed">failed</option><option value="running">running</option></select></label>
        <label>Rows written<input type="number" min="0" value={form.rows} onChange={e => setForm({ ...form, rows: e.target.value })} placeholder="unknown if blank" /></label>
        <label>Downstream (comma-sep)<input value={form.downstream} onChange={e => setForm({ ...form, downstream: e.target.value })} placeholder="dashboard, model" /></label>
        <button className="primary" onClick={addRun}>Record run (now)</button>
      </div>
    </section>
    <footer>FreshPipe v0.1.0 · local-first, no login, zero LLM calls · Backend: Python FastAPI + PostgreSQL in server/</footer>
  </div>
}
