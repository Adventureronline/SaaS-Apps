import { useEffect, useMemo, useState } from 'react'
import { evaluate, parseImport, parseTs, downstreamImpact, incidentBrief, incidentCSV, sampleRuns, fmtLag, mergeRuns, deletePipeline, deleteRun, updatePipelineConfig, exportBackup, fetchGitHubRuns, type Run, type PipelineHealth, type RunStatus } from './lib'

const load = <T,>(k: string, f: () => T): T => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) as T : f() } catch { return f() } }
const STATUS_CLASS: Record<string, string> = { FRESH: 'fresh', 'AT RISK': 'risk', STALE: 'stale', FAILED: 'failed', 'NEVER RAN': 'never', RUNNING: 'running', UNKNOWN: 'unknown' }
interface Provenance { source: string; checkedAt: string; repo: string }
function download(name: string, text: string, type: string) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); URL.revokeObjectURL(a.href)
}
const fmtTs = (ts: string | null) => { const t = ts ? parseTs(ts) : null; return t === null ? (ts || 'none recorded') : new Date(t).toLocaleString() }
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
  const [prov, setProv] = useState<Provenance | null>(() => load('freshpipe.provenance', () => null))
  const [text, setText] = useState('')
  const [msg, setMsg] = useState('')
  const [ghRepo, setGhRepo] = useState('')
  const [ghBusy, setGhBusy] = useState(false)
  const [ghError, setGhError] = useState('')
  const [editing, setEditing] = useState<string | null>(null)
  const [edit, setEdit] = useState({ owner: '', sla: '', interval: '' })
  const [form, setForm] = useState({ pipeline: '', owner: '', interval: '60', sla: '240', status: 'success' as RunStatus, rows: '', downstream: '' })
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 60000); return () => clearInterval(t) }, [])
  useEffect(() => { localStorage.setItem('freshpipe.runs', JSON.stringify(runs)); localStorage.setItem('freshpipe.sample', JSON.stringify(isSample)); localStorage.setItem('freshpipe.provenance', JSON.stringify(prov)) }, [runs, isSample, prov])
  const health = useMemo(() => evaluate(runs, now), [runs, now])
  const counts = useMemo(() => { const c: Record<string, number> = {}; for (const h of health) c[h.status] = (c[h.status] ?? 0) + 1; return c }, [health])
  const impact = downstreamImpact(health)
  const exportOpts = { sample: isSample, source: prov?.source, checkedAt: prov?.checkedAt }
  const tag = isSample ? 'SAMPLE-' : ''
  function doImport(src: string) {
    try {
      const got = parseImport(src)
      if (!got.runs.length) { setMsg(`No usable rows found (${got.skipped} skipped). Need at least a pipeline name per row.`); return }
      if (got.format === 'backup') { // restore replaces everything, round-trip of exportBackup
        setRuns(got.runs); setIsSample(got.sample === true); setProv(null); setText('')
        setMsg(`Backup restored: ${got.runs.length} run(s)${got.sample ? ' (SAMPLE backup)' : ''}.`); return
      }
      const merged = mergeRuns(isSample ? [] : runs, got.runs) // sample purged on first real import; re-import dedupes
      setRuns(merged.runs); setIsSample(false); setText('')
      setMsg(`Imported ${got.runs.length} run(s) (${got.format}): ${merged.added} new, ${merged.updated} updated (deduped)${got.skipped ? `, skipped ${got.skipped} bad row(s)` : ''}.${isSample ? ' Sample data replaced.' : ''}`)
    } catch (e) { setMsg(`Import failed: ${e instanceof Error ? e.message : String(e)}`) }
  }
  async function doGitHub() {
    setGhBusy(true); setGhError('')
    const r = await fetchGitHubRuns(ghRepo)
    setGhBusy(false)
    if (r.sourceUrl && r.repo) setProv({ source: r.sourceUrl, checkedAt: r.checkedAt, repo: r.repo })
    if (!r.ok) { setGhError(r.error ?? 'GitHub fetch failed — freshness UNKNOWN.'); return } // existing data + sample kept, never zero/fresh
    const merged = mergeRuns(isSample ? [] : runs, r.runs) // sample purged on first successful live fetch
    setRuns(merged.runs); setIsSample(false)
    setMsg(`GitHub Actions ${r.repo}: ${r.runs.length} run(s) fetched (${merged.added} new, ${merged.updated} updated). Pipelines read UNKNOWN until you set an SLA (Edit on the card) — FreshPipe never guesses one.${isSample ? ' Sample data replaced.' : ''}`)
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
    const merged = mergeRuns(isSample ? [] : runs, [r])
    setRuns(merged.runs); setIsSample(false); setMsg(`Recorded ${r.status} run for ${r.pipeline} just now.`)
  }
  function saveEdit(pipeline: string) {
    try {
      setRuns(updatePipelineConfig(runs, pipeline, { owner: edit.owner,
        slaMin: edit.sla.trim() === '' ? null : Number(edit.sla),
        intervalMin: edit.interval.trim() === '' ? null : Number(edit.interval) }))
      setEditing(null); setMsg(`Updated ${pipeline}: owner/SLA/interval saved.`)
    } catch (e) { setMsg(e instanceof Error ? e.message : String(e)) }
  }
  return <div className="wrap">
    <header>
      <div className="logo" aria-hidden>≈</div>
      <div><h1>FreshPipe</h1><p>Is the data actually fresh — or did the pipeline silently stall?</p></div>
      <div className="head-actions">
        <button onClick={() => download(`freshpipe-${tag}incident-brief.md`, incidentBrief(health, now, exportOpts), 'text/markdown')}>Incident brief (.md)</button>
        <button onClick={() => download(`freshpipe-${tag}incident.csv`, incidentCSV(health, exportOpts), 'text/csv')}>Export CSV</button>
        <button onClick={() => download(`freshpipe-${tag}backup.json`, exportBackup(runs, { sample: isSample, nowMs: now }), 'application/json')}>Backup runs (.json)</button>
      </div>
    </header>
    {isSample && <div className="sample-banner">SAMPLE data (relative timestamps) — import your run history or fetch GitHub Actions to replace it. Nothing here is a finding about your pipelines, and exports are labelled SAMPLE.</div>}
    {prov && prov.source.startsWith('https://api.github.com/repos/') && <div className="prov">Live source: <a href={prov.source} target="_blank" rel="noreferrer">{prov.source}</a> · repo {prov.repo} · checked at {new Date(prov.checkedAt).toLocaleString()}</div>}
    {ghError && <div className="unknown-banner" role="alert">UNKNOWN — {ghError}</div>}
    <section className="chips" aria-label="Summary">
      {['FRESH', 'AT RISK', 'STALE', 'FAILED', 'NEVER RAN', 'RUNNING', 'UNKNOWN'].map(s =>
        <span key={s} className={`chip ${STATUS_CLASS[s]}`}>{s} <b>{counts[s] ?? 0}</b></span>)}
      <span className="asof">as of {new Date(now).toLocaleTimeString()}</span>
    </section>
    {impact.length > 0 && <section className="impact"><h2>Downstream impact</h2>
      {impact.map(i => <p key={i.pipeline}><b>{i.pipeline}</b> ({i.status}) feeds: {i.consumers.length ? i.consumers.join(', ') : 'no consumers recorded'}</p>)}
    </section>}
    <main className="cards">
      {health.length === 0 && <div className="empty"><h2>No pipelines yet</h2><p>Import run history, fetch GitHub Actions, or add a run manually below. An empty list means “not checked yet” — not “all fresh”.</p></div>}
      {health.map(h => {
        const pct = h.lagMin !== null && h.slaMin ? Math.min(100, (h.lagMin / h.slaMin) * 100) : 0
        return <article key={h.pipeline} className={`card ${STATUS_CLASS[h.status]}`}>
          <div className="card-head"><h2>{h.pipeline}{isSample ? ' (SAMPLE)' : ''}</h2><span className={`badge ${STATUS_CLASS[h.status]}`}>{h.status}</span></div>
          <p className="meta">{h.owner ? `owner ${h.owner} · ` : ''}every {h.intervalMin ? fmtLag(h.intervalMin) : 'unknown'} · SLA {h.slaMin ? fmtLag(h.slaMin) : 'not set'}</p>
          <div className="gauge" role="img" aria-label={`Freshness lag ${fmtLag(h.lagMin)} of SLA ${h.slaMin ? fmtLag(h.slaMin) : 'unknown'}`}>
            <div className={`flow ${STATUS_CLASS[h.status]}`} style={{ width: `${pct}%` }} />
            <span className="tick" style={{ left: '75%' }} />
          </div>
          <p className="lag">Lag <b>{fmtLag(h.lagMin)}</b>{h.missedRuns !== null && h.missedRuns > 0 ? <> · ~<b>{h.missedRuns}</b> missed run(s)</> : null}
            {h.running ? ' · run in progress' : ''}</p>
          <p className="meta">Last success: {fmtTs(h.lastSuccessTs)} · latest rows: {h.latestRows ?? 'unknown'} (prior median {h.medianPriorRows ?? 'unknown'})</p>
          {(h.silentFailure || h.volumeAnomaly || h.clockSkew) && <p className="warn">
            {h.silentFailure ? '⚠ Silent failure: latest success wrote 0 rows. ' : ''}
            {h.volumeAnomaly ? `⚠ Volume anomaly (${h.volumeAnomaly}). ` : ''}
            {h.clockSkew ? '⚠ Future-dated run(s) — clock skew.' : ''}</p>}
          <Sparkline h={h} />
          <ul className="reasons">{h.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>
          {h.downstream.length > 0 && <p className="meta">Feeds: {h.downstream.join(', ')}</p>}
          <div className="row card-actions">
            <button onClick={() => { setEditing(editing === h.pipeline ? null : h.pipeline); setEdit({ owner: h.owner, sla: h.slaMin ? String(h.slaMin) : '', interval: h.intervalMin ? String(h.intervalMin) : '' }) }}>Edit SLA / owner</button>
            <button onClick={() => { if (window.confirm(`Delete pipeline ${h.pipeline} and its ${h.runs.length} run(s)?`)) { setRuns(deletePipeline(runs, h.pipeline)); setMsg(`Deleted pipeline ${h.pipeline}.`) } }}>Delete pipeline</button>
          </div>
          {editing === h.pipeline && <div className="form editform">
            <label>Owner<input value={edit.owner} onChange={e => setEdit({ ...edit, owner: e.target.value })} placeholder="team" /></label>
            <label>Freshness SLA (min, blank = unknown)<input type="number" min="1" value={edit.sla} onChange={e => setEdit({ ...edit, sla: e.target.value })} /></label>
            <label>Interval (min, blank = unknown)<input type="number" min="1" value={edit.interval} onChange={e => setEdit({ ...edit, interval: e.target.value })} /></label>
            <button className="primary" onClick={() => saveEdit(h.pipeline)}>Save</button>
          </div>}
          <details className="runlist"><summary>Runs ({h.runs.length})</summary>
            {[...h.runs].reverse().slice(0, 20).map(r => <p key={r.id} className="meta runrow">
              <span>{fmtTs(r.ts)} · {r.status} · rows {r.rows ?? 'unknown'}{r.source && r.source.startsWith('https://github.com/') ? <> · <a href={r.source} target="_blank" rel="noreferrer">run</a></> : null}</span>
              <button aria-label={`Delete run ${r.ts} ${r.status}`} onClick={() => { setRuns(deleteRun(runs, r.id)); setMsg(`Deleted one ${r.status} run from ${h.pipeline}.`) }}>Delete</button>
            </p>)}
          </details>
        </article>
      })}
    </main>
    <section className="panel"><h2>GitHub Actions — live fetch (no key)</h2>
      <p>Enter a public repository as <code>owner/repo</code>. FreshPipe fetches the latest 50 workflow runs from <code>api.github.com</code> with no key or login; each workflow becomes a pipeline. If GitHub refuses (rate limit / private / offline) the result is <b>UNKNOWN</b> — existing data is kept and nothing is counted fresh. Set each pipeline's SLA with “Edit SLA / owner”.</p>
      <div className="row">
        <input className="repo-input" value={ghRepo} onChange={e => setGhRepo(e.target.value)} placeholder="owner/repo" aria-label="GitHub owner/repo"
          onKeyDown={e => { if (e.key === 'Enter' && !ghBusy) doGitHub() }} />
        <button className="primary" disabled={ghBusy} onClick={doGitHub}>{ghBusy ? 'Fetching…' : 'Fetch workflow runs'}</button>
      </div>
    </section>
    <section className="panel"><h2>Import run history</h2>
      <p>CSV or JSON. Columns: <code>pipeline, owner, interval_minutes, sla_minutes, timestamp, status, rows_written, downstream</code> — Airflow/dbt-ish aliases accepted (<code>dag_id, execution_date, state</code>…). Native files work too: dbt <code>run_results.json</code>, Airflow <code>{'{"dag_runs":[…]}'}</code>, GitHub Actions runs JSON, and a FreshPipe backup (restore replaces all runs). Epoch timestamps (seconds/ms) are parsed. Re-importing the same runs dedupes instead of double-counting. Bad rows are skipped and counted, never guessed; a row with no timestamp reads UNKNOWN, never fresh.</p>
      <textarea value={text} onChange={e => setText(e.target.value)} rows={5} placeholder={'pipeline,owner,interval_minutes,sla_minutes,timestamp,status,rows_written,downstream\norders_etl,data-eng,60,180,2027-01-01T11:30:00Z,success,12040,revenue_dashboard'} />
      <div className="row">
        <button className="primary" onClick={() => doImport(text)}>Import pasted data</button>
        <label className="file">Import file / restore backup<input type="file" accept=".csv,.json,.txt" hidden onChange={e => { const f = e.target.files?.[0]; if (f) f.text().then(doImport) }} /></label>
        <button onClick={() => { setRuns(sampleRuns(Date.now())); setIsSample(true); setProv(null); setGhError(''); setMsg('Sample data restored.') }}>Restore sample</button>
        <button onClick={() => { setRuns([]); setIsSample(false); setProv(null); setMsg('Cleared. No pipelines checked yet.') }}>Clear all</button>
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
    <footer>FreshPipe v0.2.0 · local-first, no login, zero LLM calls · Backend: Python FastAPI + PostgreSQL in server/</footer>
  </div>
}
