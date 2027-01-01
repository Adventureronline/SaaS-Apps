// FreshPipe core engine — pure functions, injectable "now", zero LLM calls.
// Honesty rules: missing/unparseable timestamp = UNKNOWN (never fresh);
// future timestamp = clock-skew flag, excluded from lag (never negative lag);
// no success ever = NEVER RAN; latest run failed = FAILED (lag still shown).
export type RunStatus = 'success' | 'failed' | 'running' | 'unknown'
export interface Run { id: string; pipeline: string; owner: string; intervalMin: number | null; slaMin: number | null; ts: string; status: RunStatus; rows: number | null; downstream: string[] }
export type Health = 'FRESH' | 'AT RISK' | 'STALE' | 'FAILED' | 'NEVER RAN' | 'UNKNOWN'
export interface PipelineHealth {
  pipeline: string; owner: string; intervalMin: number | null; slaMin: number | null
  status: Health; lagMin: number | null; missedRuns: number | null
  lastSuccessTs: string | null; lastRunTs: string | null; lastRunStatus: RunStatus | null
  latestRows: number | null; medianPriorRows: number | null
  silentFailure: boolean; volumeAnomaly: 'low' | 'high' | null; clockSkew: boolean; running: boolean
  downstream: string[]; runs: Run[]; reasons: string[]
}
export const parseTs = (ts: string): number | null => { if (!ts) return null; const t = Date.parse(ts); return Number.isFinite(t) ? t : null }
const median = (xs: number[]): number | null => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2 }
const SEVERITY: Record<Health, number> = { FAILED: 0, STALE: 1, 'NEVER RAN': 2, UNKNOWN: 3, 'AT RISK': 4, FRESH: 5 }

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
    // Config from the most recent row that carries it (import rows repeat pipeline config).
    const cfg = [...rs].reverse()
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
  intervalMin: ['interval_minutes', 'schedule_interval_minutes', 'expected_interval_minutes', 'interval', 'schedule_minutes', 'cadence_minutes', 'interval_min'],
  slaMin: ['sla_minutes', 'freshness_sla_minutes', 'freshness_sla', 'sla', 'freshness_minutes', 'max_lag_minutes', 'sla_min'],
  ts: ['timestamp', 'run_timestamp', 'finished_at', 'completed_at', 'ended_at', 'execution_date', 'logical_date', 'run_at', 'started_at', 'run_started_at', 'generated_at', 'ts', 'time', 'date', 'end_time'],
  status: ['status', 'state', 'result', 'outcome'],
  rows: ['rows_written', 'rows', 'row_count', 'records', 'records_written', 'rows_affected', 'num_rows'],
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
  if (['failed', 'failure', 'error', 'errored', 'upstream_failed', 'fail'].includes(s)) return 'failed'
  if (['running', 'in_progress', 'queued', 'started'].includes(s)) return 'running'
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
export function parseImport(text: string): { runs: Run[]; skipped: number } {
  const t = text.trim(); if (!t) return { runs: [], skipped: 0 }
  let objs: Record<string, unknown>[]
  if (t.startsWith('[') || t.startsWith('{')) {
    const d = JSON.parse(t)
    objs = Array.isArray(d) ? d : (d.runs ?? d.results ?? d.data ?? [])
    if (!Array.isArray(objs)) throw new Error('JSON must be an array of runs (or {runs:[...]})')
  } else objs = parseCSV(t)
  const runs: Run[] = []; let skipped = 0
  for (const o of objs) { const r = o && typeof o === 'object' ? toRun(o) : null; if (r) runs.push(r); else skipped++ }
  return { runs, skipped }
}
// ---------- export ----------
const guard = (v: unknown) => { const s = String(v ?? ''); return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s }
const csvCell = (v: unknown) => `"${guard(v).replace(/"/g, '""')}"`
export function incidentCSV(health: PipelineHealth[]): string {
  const head = ['pipeline', 'owner', 'status', 'lag', 'sla_minutes', 'missed_runs', 'last_success', 'latest_rows', 'median_prior_rows', 'silent_failure', 'volume_anomaly', 'clock_skew', 'downstream_consumers', 'reasons']
  const lines = health.map(h => [h.pipeline, h.owner, h.status, fmtLag(h.lagMin), h.slaMin ?? '', h.missedRuns ?? '', h.lastSuccessTs ?? '', h.latestRows ?? '', h.medianPriorRows ?? '', h.silentFailure, h.volumeAnomaly ?? '', h.clockSkew, h.downstream.join('; '), h.reasons.join(' | ')].map(csvCell).join(','))
  return [head.join(','), ...lines].join('\n')
}
export function incidentBrief(health: PipelineHealth[], nowMs: number): string {
  const bad = health.filter(h => h.status !== 'FRESH')
  const lines = [`# FreshPipe incident brief — ${new Date(nowMs).toISOString()}`, '',
    `${health.length} pipeline(s) checked, ${bad.length} need attention.`, '']
  for (const h of health) {
    lines.push(`## ${h.pipeline} — ${h.status}${h.owner ? ` (owner: ${h.owner})` : ''}`)
    lines.push(`- Lag: ${fmtLag(h.lagMin)}${h.slaMin ? ` vs SLA ${fmtLag(h.slaMin)}` : ''}${h.missedRuns ? `, ~${h.missedRuns} missed run(s)` : ''}`)
    lines.push(`- Last success: ${h.lastSuccessTs ?? 'none recorded'}; latest rows: ${h.latestRows ?? 'unknown'} (prior median ${h.medianPriorRows ?? 'unknown'})`)
    if (h.downstream.length) lines.push(`- Downstream consumers: ${h.downstream.join(', ')}`)
    for (const r of h.reasons) lines.push(`- ${r}`)
    lines.push('')
  }
  return lines.join('\n')
}
// ---------- sample (relative timestamps, labelled SAMPLE in UI) ----------
export function sampleRuns(nowMs: number): Run[] {
  const iso = (minAgo: number) => new Date(nowMs - minAgo * 60000).toISOString()
  const mk = (pipeline: string, owner: string, intervalMin: number, slaMin: number, downstream: string[], hist: [number, RunStatus, number | null][]): Run[] =>
    hist.map(([ago, status, rows], i) => ({ id: `sample-${pipeline}-${i}`, pipeline, owner, intervalMin, slaMin, ts: iso(ago), status, rows, downstream }))
  return [
    ...mk('orders_etl', 'data-eng', 60, 180, ['revenue_dashboard', 'churn_model'], [[300, 'success', 11800], [240, 'success', 12100], [180, 'success', 11950], [120, 'success', 12200], [35, 'success', 12040]]),
    ...mk('billing_sync', 'finance-data', 360, 720, ['invoices_report'], [[1500, 'success', 4200], [1140, 'success', 4350], [780, 'success', 4100], [590, 'success', 4280]]),
    ...mk('clickstream_ingest', 'growth', 15, 60, ['funnel_dashboard', 'ads_attribution', 'session_replay'], [[400, 'success', 980000], [385, 'success', 1010000], [370, 'success', 990000], [210, 'success', 0]]),
    ...mk('inventory_snapshot', 'ops-data', 1440, 2880, ['stock_alerts'], [[4320, 'success', 56000], [2880, 'success', 55800], [120, 'failed', null]]),
    ...mk('legacy_crm_export', 'unknown', 1440, 2880, ['crm_warehouse'], [[10080, 'failed', null], [8640, 'failed', null]]),
  ]
}
