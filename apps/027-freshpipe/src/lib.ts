// FreshPipe core engine — pure functions, injectable "now", zero LLM calls.
// Honesty rules: missing/unparseable timestamp = UNKNOWN (never fresh);
// future timestamp = clock-skew flag, excluded from lag (never negative lag);
// no success ever = NEVER RAN (but a run in progress = RUNNING, unknown-status
// only = UNKNOWN); latest run failed = FAILED (lag still shown). Failed live
// fetch = UNKNOWN, never fresh/zero. v0.2.0: GitHub Actions live fetch, native
// dbt run_results.json + Airflow dag_runs import, dedupe/upsert, edit/delete,
// raw-run backup export/restore, sample labelled in exports.
export type RunStatus = 'success' | 'failed' | 'running' | 'unknown'
export interface Run { id: string; pipeline: string; owner: string; intervalMin: number | null; slaMin: number | null; ts: string; status: RunStatus; rows: number | null; downstream: string[]; sample?: boolean; source?: string }
export type Health = 'FRESH' | 'AT RISK' | 'STALE' | 'FAILED' | 'NEVER RAN' | 'RUNNING' | 'UNKNOWN'
export interface PipelineHealth {
  pipeline: string; owner: string; intervalMin: number | null; slaMin: number | null
  status: Health; lagMin: number | null; missedRuns: number | null
  lastSuccessTs: string | null; lastRunTs: string | null; lastRunStatus: RunStatus | null
  latestRows: number | null; medianPriorRows: number | null
  silentFailure: boolean; volumeAnomaly: 'low' | 'high' | null; clockSkew: boolean; running: boolean
  downstream: string[]; runs: Run[]; reasons: string[]
}
export const parseTs = (ts: string | number | null | undefined): number | null => {
  if (ts == null || ts === '') return null
  // Epoch timestamps: pure numbers are seconds (>=1e9) or milliseconds (>=1e12).
  if (typeof ts === 'number' || /^-?\d+(\.\d+)?$/.test(String(ts).trim())) {
    const n = Number(ts); if (!Number.isFinite(n) || n <= 0) return null
    if (n >= 1e12) return n
    if (n >= 1e9) return n * 1000
    return null // too small to be a plausible epoch — unknown, never guessed
  }
  const t = Date.parse(String(ts)); return Number.isFinite(t) ? t : null
}
const median = (xs: number[]): number | null => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2 }
const SEVERITY: Record<Health, number> = { FAILED: 0, STALE: 1, 'NEVER RAN': 2, RUNNING: 3, UNKNOWN: 4, 'AT RISK': 5, FRESH: 6 }

export function evaluate(runs: Run[], nowMs: number): PipelineHealth[] {
  const groups = new Map<string, Run[]>()
  for (const r of runs) { const k = r.pipeline.trim(); if (!k) continue; groups.set(k, [...(groups.get(k) ?? []), r]) }
  const out: PipelineHealth[] = []
  for (const [pipeline, rs] of groups) {
    const reasons: string[] = []
    const dated = rs.map(r => ({ r, t: parseTs(r.ts) })).filter((x): x is { r: Run; t: number } => x.t !== null)
    const future = dated.filter(x => x.t > nowMs)
    const clockSkew = future.length > 0
    if (clockSkew) reasons.push(`${future.length} run(s) timestamped in the future — clock skew; excluded from lag, never counted fresh`)
    const past = dated.filter(x => x.t <= nowMs).sort((a, b) => a.t - b.t)
    const successes = past.filter(x => x.r.status === 'success')
    const lastSuccess = successes.length ? successes[successes.length - 1] : null
    const lastRun = past.length ? past[past.length - 1] : null
    // Config (SLA/owner/interval) from the LATEST-timestamp row that carries
    // it — never array order (imports are not guaranteed sorted).
    const cfg = [...dated].sort((a, b) => b.t - a.t).map(x => x.r).concat(rs.filter(r => parseTs(r.ts) === null))
    const intervalMin = cfg.find(r => r.intervalMin && r.intervalMin > 0)?.intervalMin ?? null
    const slaMin = cfg.find(r => r.slaMin && r.slaMin > 0)?.slaMin ?? null
    const owner = cfg.find(r => r.owner)?.owner ?? ''
    const downstream = [...new Set(rs.flatMap(r => r.downstream))].filter(Boolean)
    const lagMin = lastSuccess ? Math.max(0, (nowMs - lastSuccess.t) / 60000) : null
    const missedRuns = lagMin !== null && intervalMin ? Math.floor(lagMin / intervalMin) : null
    const latestRows = lastSuccess ? lastSuccess.r.rows : null
    const priorRows = successes.slice(0, -1).map(x => x.r.rows).filter((x): x is number => x !== null)
    const medianPriorRows = median(priorRows)
    const silentFailure = latestRows === 0 && medianPriorRows !== null && medianPriorRows > 0
    if (silentFailure) reasons.push(`latest success wrote 0 rows while history median is ${medianPriorRows} — silent failure suspected`)
    let volumeAnomaly: 'low' | 'high' | null = null
    if (latestRows !== null && latestRows > 0 && medianPriorRows !== null && medianPriorRows > 0 && priorRows.length >= 2) {
      if (latestRows < 0.5 * medianPriorRows) volumeAnomaly = 'low'
      else if (latestRows > 2 * medianPriorRows) volumeAnomaly = 'high'
      if (volumeAnomaly) reasons.push(`latest volume ${latestRows} rows vs prior median ${medianPriorRows} (${volumeAnomaly === 'low' ? '<50%' : '>200%'})`)
    }
    const running = lastRun?.r.status === 'running'
    let status: Health
    if (!past.length) {
      status = 'UNKNOWN'
      reasons.push(dated.length ? 'only future-dated runs — cannot judge freshness' : 'no parseable run timestamp — freshness unknown, not fresh')
    } else if (!lastSuccess && running) {
      status = 'RUNNING'
      reasons.push('a run is in progress and none has succeeded yet — freshness unknown until it finishes, not "never ran" and not fresh')
    } else if (!lastSuccess && !past.some(x => x.r.status === 'failed')) {
      status = 'UNKNOWN'
      reasons.push('runs recorded but none with a known success/failure status — freshness unknown, never counted fresh')
    } else if (!lastSuccess) {
      status = 'NEVER RAN'
      reasons.push(lastRun?.r.status === 'failed' ? 'no successful run ever; latest run failed' : 'no successful run ever recorded')
    } else if (lastRun && lastRun.r.status === 'failed' && lastRun.t >= lastSuccess.t) {
      status = 'FAILED'
      reasons.push(`latest run failed; last success ${fmtLag(lagMin)} ago`)
    } else if (!slaMin) {
      status = 'UNKNOWN'
      reasons.push('no freshness SLA configured — lag shown, freshness not judged')
    } else if (lagMin !== null && lagMin > slaMin) {
      status = 'STALE'; reasons.push(`lag ${fmtLag(lagMin)} exceeds SLA ${fmtLag(slaMin)}`)
    } else if (lagMin !== null && lagMin > 0.75 * slaMin) {
      status = 'AT RISK'; reasons.push(`lag ${fmtLag(lagMin)} is past 75% of SLA ${fmtLag(slaMin)}`)
    } else {
      status = 'FRESH'; reasons.push(`lag ${fmtLag(lagMin)} within SLA ${fmtLag(slaMin)}`)
    }
    if (running && lastSuccess) reasons.push('a newer run is currently in progress')
    if (missedRuns !== null && missedRuns >= 1 && status !== 'FRESH') reasons.push(`~${missedRuns} scheduled run(s) missed at ${intervalMin}m interval`)
    out.push({
      pipeline, owner, intervalMin, slaMin, status, lagMin, missedRuns,
      lastSuccessTs: lastSuccess?.r.ts ?? null, lastRunTs: lastRun?.r.ts ?? null, lastRunStatus: lastRun?.r.status ?? null,
      latestRows, medianPriorRows, silentFailure, volumeAnomaly, clockSkew, running,
      downstream, runs: [...past.map(x => x.r), ...rs.filter(r => parseTs(r.ts) === null)], reasons,
    })
  }
  return out.sort((a, b) => SEVERITY[a.status] - SEVERITY[b.status] || (b.lagMin ?? -1) - (a.lagMin ?? -1) || a.pipeline.localeCompare(b.pipeline))
}
export function downstreamImpact(health: PipelineHealth[]): { pipeline: string; status: Health; consumers: string[] }[] {
  return health.filter(h => h.status === 'STALE' || h.status === 'FAILED').map(h => ({ pipeline: h.pipeline, status: h.status, consumers: h.downstream }))
}
export function fmtLag(min: number | null): string {
  if (min === null || !Number.isFinite(min)) return 'unknown'
  const m = Math.round(min)
  if (m < 60) return `${m}m`
  if (m < 1440) return `${Math.floor(m / 60)}h ${m % 60}m`
  return `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h`
}
// ---------- import ----------
const ALIASES: Record<string, string[]> = {
  pipeline: ['pipeline', 'pipeline_name', 'name', 'dag_id', 'dag', 'workflow', 'workflow_name', 'job', 'job_name', 'unique_id', 'model', 'task'],
  owner: ['owner', 'team', 'maintainer', 'owner_team'],
  intervalMin: ['intervalmin', 'interval_minutes', 'schedule_interval_minutes', 'expected_interval_minutes', 'interval', 'schedule_minutes', 'cadence_minutes', 'interval_min'],
  slaMin: ['slamin', 'sla_minutes', 'freshness_sla_minutes', 'freshness_sla', 'sla', 'freshness_minutes', 'max_lag_minutes', 'sla_min'],
  ts: ['timestamp', 'run_timestamp', 'finished_at', 'completed_at', 'ended_at', 'execution_date', 'logical_date', 'run_at', 'started_at', 'run_started_at', 'generated_at', 'ts', 'time', 'date', 'end_time'],
  status: ['status', 'state', 'result', 'outcome'],
  rows: ['rows_written', 'rowswritten', 'rows', 'row_count', 'records', 'records_written', 'rows_affected', 'num_rows'],
  downstream: ['downstream', 'consumers', 'downstream_consumers', 'dependents', 'downstream_tables'],
}
const normKey = (k: string) => k.trim().toLowerCase().replace(/[\s-]+/g, '_')
function pick(obj: Record<string, unknown>, field: string): unknown {
  const map = new Map(Object.entries(obj).map(([k, v]) => [normKey(k), v]))
  for (const a of ALIASES[field]) if (map.has(a) && map.get(a) !== '' && map.get(a) != null) return map.get(a)
  return undefined
}
export function parseMinutes(v: unknown): number | null {
  if (v == null || v === '') return null
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? v : null
  const m = String(v).trim().toLowerCase().match(/^([\d.]+)\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days)?$/)
  if (!m) return null
  const n = parseFloat(m[1]); if (!Number.isFinite(n) || n <= 0) return null
  const u = m[2] ?? 'm'
  return u.startsWith('h') ? n * 60 : u.startsWith('d') ? n * 1440 : n
}
function parseRows(v: unknown): number | null {
  if (v == null || v === '') return null
  const n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, '').trim())
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null
}
export function mapStatus(v: unknown): RunStatus {
  const s = String(v ?? '').trim().toLowerCase()
  if (['success', 'succeeded', 'passed', 'pass', 'ok', 'complete', 'completed', 'finished'].includes(s)) return 'success'
  if (['failed', 'failure', 'error', 'errored', 'upstream_failed', 'fail', 'timed_out', 'startup_failure', 'action_required'].includes(s)) return 'failed'
  if (['running', 'in_progress', 'queued', 'started', 'waiting', 'pending', 'requested'].includes(s)) return 'running'
  // cancelled / skipped / warn / neutral / stale / unknown stay 'unknown' — never success or failure.
  return 'unknown'
}
let seq = 0
function toRun(obj: Record<string, unknown>): Run | null {
  const pipeline = String(pick(obj, 'pipeline') ?? '').trim()
  if (!pipeline) return null // bad row: skipped + counted, never guessed
  const ds = pick(obj, 'downstream')
  return {
    id: `r${Date.now()}-${seq++}`, pipeline,
    owner: String(pick(obj, 'owner') ?? '').trim(),
    intervalMin: parseMinutes(pick(obj, 'intervalMin')),
    slaMin: parseMinutes(pick(obj, 'slaMin')),
    ts: String(pick(obj, 'ts') ?? '').trim(), // missing/unparseable kept -> UNKNOWN downstream
    status: mapStatus(pick(obj, 'status')),
    rows: parseRows(pick(obj, 'rows')),
    downstream: Array.isArray(ds) ? ds.map(String).map(s => s.trim()).filter(Boolean) : String(ds ?? '').split(/[;|]/).map(s => s.trim()).filter(Boolean),
  }
}
export function parseCSV(text: string): Record<string, string>[] {
  const rows: string[][] = []; let row: string[] = [], cell = '', q = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++ } else q = false } else cell += c }
    else if (c === '"') q = true
    else if (c === ',') { row.push(cell); cell = '' }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = '' }
    else if (c !== '\r') cell += c
  }
  if (cell || row.length) { row.push(cell); rows.push(row) }
  const [head, ...body] = rows.filter(r => r.some(c => c.trim()))
  if (!head) return []
  return body.map(r => Object.fromEntries(head.map((h, i) => [h.trim(), (r[i] ?? '').trim()])))
}
export interface ImportResult { runs: Run[]; skipped: number; format: string; sample?: boolean }
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const safeSource = (v: unknown): string | undefined => { const u = String(v ?? '').trim(); return /^https:\/\//i.test(u) ? u : undefined }

// dbt run_results.json: {metadata:{generated_at}, results:[{unique_id,status,
// timing:[{name,started_at,completed_at}],execution_time,adapter_response:{rows_affected}}]}
// Timestamp = latest timing completed_at, else started_at+execution_time,
// else generated_at. Never the raw nested timing object (that read UNKNOWN).
function dbtRun(r: Record<string, unknown>, generatedAt: unknown): Run | null {
  const pipeline = String(r.unique_id ?? '').trim(); if (!pipeline) return null
  let ts = ''
  const timing = Array.isArray(r.timing) ? r.timing.filter(isObj) : []
  const completed = timing.map(t => parseTs(String(t.completed_at ?? ''))).filter((x): x is number => x !== null)
  const started = timing.map(t => parseTs(String(t.started_at ?? ''))).filter((x): x is number => x !== null)
  const exec = typeof r.execution_time === 'number' && Number.isFinite(r.execution_time) && r.execution_time >= 0 ? r.execution_time : null
  if (completed.length) ts = new Date(Math.max(...completed)).toISOString()
  else if (started.length && exec !== null) ts = new Date(Math.min(...started) + exec * 1000).toISOString()
  else if (started.length) ts = new Date(Math.min(...started)).toISOString()
  else ts = String(r.generated_at ?? generatedAt ?? '').trim()
  const adapter = isObj(r.adapter_response) ? r.adapter_response : {}
  return { id: `r${Date.now()}-${seq++}`, pipeline, owner: String(r.owner ?? '').trim(),
    intervalMin: parseMinutes(r.interval_minutes), slaMin: parseMinutes(r.sla_minutes),
    ts, status: mapStatus(r.status), rows: parseRows(adapter.rows_affected ?? r.rows_affected), downstream: [] }
}
// Airflow REST dag_runs: {dag_runs:[{dag_id,execution_date,start_date,end_date,state}]}
// Timestamp = end_date (completion) else start_date else execution_date.
function airflowRun(r: Record<string, unknown>): Run | null {
  const pipeline = String(r.dag_id ?? '').trim(); if (!pipeline) return null
  const ts = String(r.end_date ?? r.start_date ?? r.execution_date ?? r.logical_date ?? '').trim()
  return { id: `r${Date.now()}-${seq++}`, pipeline, owner: String(r.owner ?? '').trim(),
    intervalMin: parseMinutes(r.interval_minutes), slaMin: parseMinutes(r.sla_minutes),
    ts, status: mapStatus(r.state ?? r.status), rows: parseRows(r.rows_written), downstream: [] }
}
// Own raw-run backup (exportBackup): whitelist fields only — any extra keys in
// the file (tokens etc.) are dropped, never stored or re-exported.
function backupRun(r: Record<string, unknown>): Run | null {
  const pipeline = String(r.pipeline ?? '').trim(); if (!pipeline) return null
  return { id: String(r.id ?? '').trim() || `r${Date.now()}-${seq++}`, pipeline,
    owner: String(r.owner ?? '').trim(),
    intervalMin: parseMinutes(r.intervalMin ?? r.interval_min), slaMin: parseMinutes(r.slaMin ?? r.sla_min),
    ts: String(r.ts ?? '').trim(), status: mapStatus(r.status), rows: parseRows(r.rows ?? r.rows_written),
    downstream: Array.isArray(r.downstream) ? r.downstream.map(String).map(x => x.trim()).filter(Boolean) : [],
    ...(r.sample === true ? { sample: true } : {}), ...(safeSource(r.source) ? { source: safeSource(r.source) } : {}) }
}
export function parseImport(text: string): ImportResult {
  const t = text.trim(); if (!t) return { runs: [], skipped: 0, format: 'empty' }
  if (!(t.startsWith('[') || t.startsWith('{'))) {
    const runs: Run[] = []; let skipped = 0
    for (const o of parseCSV(t)) { const r = toRun(o); if (r) runs.push(r); else skipped++ }
    return { runs, skipped, format: 'csv' }
  }
  const d: unknown = JSON.parse(t)
  const collect = (objs: unknown[], fn: (o: Record<string, unknown>) => Run | null, format: string, extra: Partial<ImportResult> = {}): ImportResult => {
    const runs: Run[] = []; let skipped = 0
    for (const o of objs) { const r = isObj(o) ? fn(o) : null; if (r) runs.push(r); else skipped++ }
    return { runs, skipped, format, ...extra }
  }
  if (Array.isArray(d)) return collect(d, toRun, 'json')
  if (!isObj(d)) throw new Error('JSON must be an array of runs (or {runs:[...]})')
  if (d.kind === 'freshpipe-backup' && Array.isArray(d.runs))
    return collect(d.runs, backupRun, 'backup', { sample: d.sample === true })
  if (Array.isArray(d.dag_runs)) return collect(d.dag_runs, airflowRun, 'airflow')
  if (Array.isArray(d.workflow_runs)) {
    const runs = mapGitHubRuns(d); return { runs, skipped: d.workflow_runs.length - runs.length, format: 'github-actions' }
  }
  if (Array.isArray(d.results) && d.results.some(r => isObj(r) && ('unique_id' in r || 'timing' in r || 'execution_time' in r))) {
    const gen = (isObj(d.metadata) ? d.metadata.generated_at : undefined) ?? d.generated_at
    return collect(d.results, r => dbtRun(r, gen), 'dbt')
  }
  const objs = d.runs ?? d.results ?? d.data
  if (!Array.isArray(objs)) throw new Error('JSON must be an array of runs (or {runs:[...]}, dbt run_results, or Airflow {dag_runs:[...]})')
  return collect(objs, toRun, 'json')
}
// ---------- export ----------
const guard = (v: unknown) => { const s = String(v ?? ''); return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s }
const csvCell = (v: unknown) => `"${guard(v).replace(/"/g, '""')}"`
export interface ExportOpts { sample?: boolean; source?: string; checkedAt?: string }
export function incidentCSV(health: PipelineHealth[], opts: ExportOpts = {}): string {
  const head = ['pipeline', 'owner', 'status', 'lag', 'sla_minutes', 'missed_runs', 'last_success', 'latest_rows', 'median_prior_rows', 'silent_failure', 'volume_anomaly', 'clock_skew', 'downstream_consumers', 'reasons', 'sample', 'source', 'checked_at']
  const lines = health.map(h => [`${h.pipeline}${opts.sample ? ' (SAMPLE)' : ''}`, h.owner, h.status, fmtLag(h.lagMin), h.slaMin ?? '', h.missedRuns ?? '', h.lastSuccessTs ?? '', h.latestRows ?? '', h.medianPriorRows ?? '', h.silentFailure, h.volumeAnomaly ?? '', h.clockSkew, h.downstream.join('; '), h.reasons.join(' | '), opts.sample ? 'SAMPLE' : '', opts.source ?? '', opts.checkedAt ?? ''].map(csvCell).join(','))
  return [head.join(','), ...lines].join('\n')
}
export function incidentBrief(health: PipelineHealth[], nowMs: number, opts: ExportOpts = {}): string {
  const bad = health.filter(h => h.status !== 'FRESH' && h.status !== 'RUNNING')
  const lines = [`# FreshPipe incident brief${opts.sample ? ' — SAMPLE DATA (not a finding about real pipelines)' : ''} — ${new Date(nowMs).toISOString()}`, '',
    `${health.length} pipeline(s) checked, ${bad.length} need attention.`, '']
  if (opts.source) lines.push(`Source: ${opts.source}${opts.checkedAt ? ` (checked at ${opts.checkedAt})` : ''}`, '')
  for (const h of health) {
    lines.push(`## ${h.pipeline}${opts.sample ? ' (SAMPLE)' : ''} — ${h.status}${h.owner ? ` (owner: ${h.owner})` : ''}`)
    lines.push(`- Lag: ${fmtLag(h.lagMin)}${h.slaMin ? ` vs SLA ${fmtLag(h.slaMin)}` : ''}${h.missedRuns ? `, ~${h.missedRuns} missed run(s)` : ''}`)
    lines.push(`- Last success: ${h.lastSuccessTs ?? 'none recorded'}; latest rows: ${h.latestRows ?? 'unknown'} (prior median ${h.medianPriorRows ?? 'unknown'})`)
    if (h.downstream.length) lines.push(`- Downstream consumers: ${h.downstream.join(', ')}`)
    for (const r of h.reasons) lines.push(`- ${r}`)
    lines.push('')
  }
  return lines.join('\n')
}
// ---------- dedupe / edit / delete (pure; UI persists) ----------
const runKey = (r: Run) => `${r.pipeline.trim()}\u0000${parseTs(r.ts) ?? r.ts.trim()}\u0000${r.status}`
/** Re-import upserts on pipeline+timestamp+status instead of double-counting.
 *  Empty incoming config never erases known config (e.g. a GitHub refetch with
 *  no SLA keeps the SLA the user edited in). */
export function mergeRuns(existing: Run[], incoming: Run[]): { runs: Run[]; added: number; updated: number } {
  const byKey = new Map(existing.map(r => [runKey(r), r]))
  const order = existing.map(r => runKey(r))
  let added = 0, updated = 0
  for (const inc of incoming) {
    const k = runKey(inc); const prev = byKey.get(k)
    if (!prev) { byKey.set(k, inc); order.push(k); added++ }
    else {
      byKey.set(k, { ...prev, ...inc, id: prev.id,
        owner: inc.owner || prev.owner,
        intervalMin: inc.intervalMin ?? prev.intervalMin,
        slaMin: inc.slaMin ?? prev.slaMin,
        rows: inc.rows ?? prev.rows,
        downstream: inc.downstream.length ? inc.downstream : prev.downstream,
        sample: inc.sample ?? prev.sample, source: inc.source ?? prev.source })
      updated++
    }
  }
  return { runs: order.map(k => byKey.get(k)!), added, updated }
}
export const deletePipeline = (runs: Run[], pipeline: string): Run[] => runs.filter(r => r.pipeline !== pipeline)
export const deleteRun = (runs: Run[], id: string): Run[] => runs.filter(r => r.id !== id)
/** Edit a pipeline's SLA/owner/interval in place (applied to all its runs so
 *  the latest-timestamp config rule reads the edited values). */
export function updatePipelineConfig(runs: Run[], pipeline: string,
  cfg: { owner?: string; slaMin?: number | null; intervalMin?: number | null }): Run[] {
  if (cfg.slaMin != null && !(cfg.slaMin > 0)) throw new Error('SLA must be a positive number of minutes (or blank for unknown)')
  if (cfg.intervalMin != null && !(cfg.intervalMin > 0)) throw new Error('Interval must be a positive number of minutes (or blank for unknown)')
  return runs.map(r => r.pipeline !== pipeline ? r : { ...r,
    ...(cfg.owner !== undefined ? { owner: cfg.owner.trim() } : {}),
    ...(cfg.slaMin !== undefined ? { slaMin: cfg.slaMin } : {}),
    ...(cfg.intervalMin !== undefined ? { intervalMin: cfg.intervalMin } : {}) })
}
// ---------- raw-run backup export/restore (round-trips via parseImport) ----------
export function exportBackup(runs: Run[], opts: { sample?: boolean; nowMs?: number } = {}): string {
  // Whitelist only: no extra runtime fields (secrets etc.) can leak into a backup.
  const clean = runs.map(r => ({ id: r.id, pipeline: r.pipeline, owner: r.owner, intervalMin: r.intervalMin,
    slaMin: r.slaMin, ts: r.ts, status: r.status, rows: r.rows, downstream: [...r.downstream],
    ...(r.sample ? { sample: true } : {}), ...(safeSource(r.source) ? { source: safeSource(r.source) } : {}) }))
  return JSON.stringify({ app: 'FreshPipe', kind: 'freshpipe-backup', version: '0.2.0',
    exported_at: new Date(opts.nowMs ?? Date.now()).toISOString(),
    sample: opts.sample === true || runs.some(r => r.sample), runs: clean }, null, 2)
}
// ---------- GitHub Actions live fetch (no key, public repos) ----------
export interface GitHubRepo { owner: string; repo: string; url: string }
/** Strict owner/repo validation — anything URL-like or injectable is rejected,
 *  so the fetch URL is always exactly api.github.com/repos/{owner}/{repo}/... */
export function validateGitHubRepo(input: string): GitHubRepo | null {
  const t = String(input ?? '').trim()
  const m = t.match(/^([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)\/([A-Za-z0-9._-]{1,100})$/)
  if (!m) return null
  const [, owner, repo] = m
  if (repo === '.' || repo === '..' || repo.endsWith('.git') || repo.includes('..')) return null
  return { owner, repo, url: `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runs?per_page=50` }
}
export function mapGitHubRuns(payload: unknown, ownerHint = ''): Run[] {
  if (!isObj(payload) || !Array.isArray(payload.workflow_runs)) return []
  const runs: Run[] = []
  for (const w of payload.workflow_runs) {
    if (!isObj(w)) continue
    const pipeline = String(w.name ?? '').trim() || (w.workflow_id != null ? `workflow ${w.workflow_id}` : '')
    if (!pipeline) continue
    const statusRaw = String(w.status ?? '').toLowerCase()
    const conclusion = String(w.conclusion ?? '').toLowerCase()
    const status: RunStatus = statusRaw !== 'completed' && statusRaw !== '' ? mapStatus(statusRaw)
      : conclusion === 'success' ? 'success' : mapStatus(conclusion) // failure/timed_out->failed, cancelled/skipped->unknown
    // Completed runs are fresh as of completion (updated_at); in-progress as of start.
    const ts = String((statusRaw === 'completed' ? w.updated_at : (w.run_started_at ?? w.created_at)) ?? w.created_at ?? w.updated_at ?? '').trim()
    const repoOwner = isObj(w.repository) && isObj(w.repository.owner) ? String(w.repository.owner.login ?? '') : ''
    const html = safeSource(w.html_url)
    runs.push({ id: `gh-${w.id ?? `${pipeline}-${ts}`}`, pipeline, owner: ownerHint || repoOwner,
      intervalMin: null, slaMin: null, // never guessed — UNKNOWN until the user sets an SLA
      ts, status, rows: null, downstream: [],
      ...(html && html.startsWith('https://github.com/') ? { source: html } : {}) })
  }
  return runs
}
export interface GitHubFetchResult { ok: boolean; runs: Run[]; sourceUrl: string | null; checkedAt: string; repo: string | null; error: string | null }
type FetchFn = (url: string, init?: { headers?: Record<string, string> }) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>
/** Failure (403/404/network/bad shape/zero runs) = UNKNOWN with a clear
 *  message and provenance — never fresh, never zero pipelines, sample kept. */
export async function fetchGitHubRuns(input: string, fetchFn: FetchFn = fetch as unknown as FetchFn, nowMs: number = Date.now()): Promise<GitHubFetchResult> {
  const checkedAt = new Date(nowMs).toISOString()
  const v = validateGitHubRepo(input)
  if (!v) return { ok: false, runs: [], sourceUrl: null, checkedAt, repo: null,
    error: 'Enter a repository as owner/repo (letters, numbers, - _ . only) — URLs and other characters are not accepted. Freshness stays UNKNOWN.' }
  const fail = (error: string): GitHubFetchResult => ({ ok: false, runs: [], sourceUrl: v.url, checkedAt, repo: `${v.owner}/${v.repo}`, error })
  let res: Awaited<ReturnType<FetchFn>>
  try { res = await fetchFn(v.url, { headers: { Accept: 'application/vnd.github+json' } }) }
  catch { return fail(`Could not reach GitHub for ${v.owner}/${v.repo} (network/CORS) — freshness UNKNOWN, existing data kept, nothing counted fresh.`) }
  if (res.status === 403 || res.status === 429) return fail(`GitHub refused the unauthenticated request for ${v.owner}/${v.repo} (HTTP ${res.status}, likely rate limit) — freshness UNKNOWN, existing data kept. Try again later or import run history.`)
  if (res.status === 404) return fail(`GitHub returned 404 for ${v.owner}/${v.repo} — repo not found or private (no key is used) — freshness UNKNOWN, existing data kept.`)
  if (!res.ok) return fail(`GitHub request for ${v.owner}/${v.repo} failed (HTTP ${res.status}) — freshness UNKNOWN, existing data kept.`)
  let payload: unknown
  try { payload = await res.json() } catch { return fail(`GitHub response for ${v.owner}/${v.repo} was not readable JSON — freshness UNKNOWN, existing data kept.`) }
  if (!isObj(payload) || !Array.isArray(payload.workflow_runs))
    return fail(`GitHub response for ${v.owner}/${v.repo} had no workflow_runs list — freshness UNKNOWN, existing data kept.`)
  const runs = mapGitHubRuns(payload, v.owner)
  if (!runs.length) return fail(`GitHub returned no workflow runs for ${v.owner}/${v.repo} — that is UNKNOWN (not checked/fresh), existing data kept.`)
  return { ok: true, runs, sourceUrl: v.url, checkedAt, repo: `${v.owner}/${v.repo}`, error: null }
}
// ---------- sample (relative timestamps, labelled SAMPLE in UI) ----------
export function sampleRuns(nowMs: number): Run[] {
  const iso = (minAgo: number) => new Date(nowMs - minAgo * 60000).toISOString()
  const mk = (pipeline: string, owner: string, intervalMin: number, slaMin: number, downstream: string[], hist: [number, RunStatus, number | null][]): Run[] =>
    hist.map(([ago, status, rows], i) => ({ id: `sample-${pipeline}-${i}`, pipeline, owner, intervalMin, slaMin, ts: iso(ago), status, rows, downstream, sample: true }))
  return [
    ...mk('orders_etl', 'data-eng', 60, 180, ['revenue_dashboard', 'churn_model'], [[300, 'success', 11800], [240, 'success', 12100], [180, 'success', 11950], [120, 'success', 12200], [35, 'success', 12040]]),
    ...mk('billing_sync', 'finance-data', 360, 720, ['invoices_report'], [[1500, 'success', 4200], [1140, 'success', 4350], [780, 'success', 4100], [590, 'success', 4280]]),
    ...mk('clickstream_ingest', 'growth', 15, 60, ['funnel_dashboard', 'ads_attribution', 'session_replay'], [[400, 'success', 980000], [385, 'success', 1010000], [370, 'success', 990000], [210, 'success', 0]]),
    ...mk('inventory_snapshot', 'ops-data', 1440, 2880, ['stock_alerts'], [[4320, 'success', 56000], [2880, 'success', 55800], [120, 'failed', null]]),
    ...mk('legacy_crm_export', 'unknown', 1440, 2880, ['crm_warehouse'], [[10080, 'failed', null], [8640, 'failed', null]]),
  ]
}
