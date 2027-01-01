import { describe, it, expect } from 'vitest'
import { evaluate, parseImport, downstreamImpact, incidentCSV, incidentBrief, sampleRuns, fmtLag, type Run } from './lib'
const NOW = Date.parse('2027-01-01T12:00:00Z')
const ago = (min: number) => new Date(NOW - min * 60000).toISOString()
let n = 0
const run = (p: Partial<Run>): Run => ({ id: `t${n++}`, pipeline: 'pipe', owner: 'team', intervalMin: 60, slaMin: 240, ts: ago(30), status: 'success', rows: 1000, downstream: ['dash'], ...p })
const one = (runs: Run[]) => evaluate(runs, NOW)[0]

describe('freshness status rules', () => {
  it('fresh within SLA, lag hand-checked', () => { const h = one([run({ ts: ago(90) })]); expect(h.status).toBe('FRESH'); expect(h.lagMin).toBe(90); expect(h.missedRuns).toBe(1) })
  it('exact 75% boundary is FRESH, just past is AT RISK', () => {
    expect(one([run({ ts: ago(180) })]).status).toBe('FRESH') // 180 = 75% of 240
    expect(one([run({ ts: ago(181) })]).status).toBe('AT RISK')
  })
  it('exact 100% boundary is AT RISK, just past is STALE', () => {
    expect(one([run({ ts: ago(240) })]).status).toBe('AT RISK')
    const h = one([run({ ts: ago(241) })]); expect(h.status).toBe('STALE'); expect(h.missedRuns).toBe(4) // floor(241/60)
  })
  it('missing timestamp = UNKNOWN, never fresh', () => { const h = one([run({ ts: '' })]); expect(h.status).toBe('UNKNOWN'); expect(h.lagMin).toBeNull() })
  it('unparseable timestamp = UNKNOWN', () => { expect(one([run({ ts: 'not-a-date' })]).status).toBe('UNKNOWN') })
  it('future timestamp flagged clock-skew, never negative lag / fresh', () => {
    const h = one([run({ ts: ago(-120) })]); expect(h.status).toBe('UNKNOWN'); expect(h.clockSkew).toBe(true); expect(h.lagMin).toBeNull()
  })
  it('future run does not mask a stale prior success', () => {
    const h = one([run({ ts: ago(600) }), run({ ts: ago(-10) })]); expect(h.status).toBe('STALE'); expect(h.clockSkew).toBe(true); expect(h.lagMin).toBe(600)
  })
  it('failed latest run with recent prior success = FAILED, lag still shown', () => {
    const h = one([run({ ts: ago(45) }), run({ ts: ago(5), status: 'failed', rows: null })])
    expect(h.status).toBe('FAILED'); expect(h.lagMin).toBe(45)
  })
  it('no success ever = NEVER RAN', () => {
    expect(one([run({ status: 'failed', rows: null })]).status).toBe('NEVER RAN')
    expect(one([run({ status: 'running', rows: null })]).status).toBe('RUNNING') // v0.2.0: in-progress != never ran
  })
  it('zero-row success after healthy history = silent-failure warning', () => {
    const h = one([run({ ts: ago(300), rows: 900 }), run({ ts: ago(240), rows: 1100 }), run({ ts: ago(30), rows: 0 })])
    expect(h.silentFailure).toBe(true); expect(h.medianPriorRows).toBe(1000); expect(h.status).toBe('FRESH') // timely but empty
  })
  it('volume anomaly low/high vs prior median; unknown rows never zero', () => {
    const low = one([run({ ts: ago(300), rows: 1000 }), run({ ts: ago(240), rows: 1000 }), run({ ts: ago(30), rows: 400 })])
    expect(low.volumeAnomaly).toBe('low')
    const high = one([run({ ts: ago(300), rows: 1000 }), run({ ts: ago(240), rows: 1000 }), run({ ts: ago(30), rows: 2500 })])
    expect(high.volumeAnomaly).toBe('high')
    const unk = one([run({ ts: ago(300), rows: 1000 }), run({ ts: ago(240), rows: 1000 }), run({ ts: ago(30), rows: null })])
    expect(unk.volumeAnomaly).toBeNull(); expect(unk.silentFailure).toBe(false)
  })
  it('no SLA configured = UNKNOWN with lag, not judged fresh', () => {
    const h = one([run({ slaMin: null, ts: ago(10) })]); expect(h.status).toBe('UNKNOWN'); expect(h.lagMin).toBe(10)
  })
  it('downstream impact lists stale/failed consumers only', () => {
    const hs = evaluate([run({ pipeline: 'a', ts: ago(600), downstream: ['x', 'y'] }), run({ pipeline: 'b', ts: ago(10) })], NOW)
    expect(downstreamImpact(hs)).toEqual([{ pipeline: 'a', status: 'STALE', consumers: ['x', 'y'] }])
  })
  it('sample data covers fresh/at-risk/stale-silent/failed/never-ran', () => {
    const hs = evaluate(sampleRuns(NOW), NOW)
    const by = Object.fromEntries(hs.map(h => [h.pipeline, h]))
    expect(by.orders_etl.status).toBe('FRESH')
    expect(by.billing_sync.status).toBe('AT RISK')
    expect(by.clickstream_ingest.status).toBe('STALE'); expect(by.clickstream_ingest.silentFailure).toBe(true)
    expect(by.inventory_snapshot.status).toBe('FAILED')
    expect(by.legacy_crm_export.status).toBe('NEVER RAN')
  })
  it('fmtLag', () => { expect(fmtLag(45)).toBe('45m'); expect(fmtLag(150)).toBe('2h 30m'); expect(fmtLag(null)).toBe('unknown') })
})
describe('import', () => {
  it('CSV with Airflow/dbt-ish aliases, bad rows skipped+counted', () => {
    const csv = 'dag_id,owner,interval_minutes,sla_minutes,execution_date,state,rows_written,downstream\n' +
      `orders,eng,60,240,${ago(30)},success,"12,000",dash;model\n` +
      `,eng,60,240,${ago(30)},success,5,dash\n` +
      `billing,fin,6h,12h,${ago(700)},failed,,report\n`
    const { runs, skipped } = parseImport(csv)
    expect(runs).toHaveLength(2); expect(skipped).toBe(1)
    expect(runs[0].rows).toBe(12000); expect(runs[0].downstream).toEqual(['dash', 'model'])
    expect(runs[1].intervalMin).toBe(360); expect(runs[1].slaMin).toBe(720); expect(runs[1].status).toBe('failed')
  })
  it('JSON import; missing timestamp kept as UNKNOWN, not dropped or guessed', () => {
    const { runs, skipped } = parseImport(JSON.stringify([{ pipeline: 'p', status: 'succeeded', sla_minutes: 60 }, { status: 'success' }]))
    expect(runs).toHaveLength(1); expect(skipped).toBe(1)
    expect(evaluate(runs, NOW)[0].status).toBe('UNKNOWN')
  })
  it('export is formula-guarded', () => {
    const hs = evaluate([run({ pipeline: '=HYPERLINK("x")', ts: ago(600) })], NOW)
    expect(incidentCSV(hs)).toContain('"\'=HYPERLINK')
    expect(incidentBrief(hs, NOW)).toContain('STALE')
  })
})

import { mergeRuns, deletePipeline, deleteRun, updatePipelineConfig, exportBackup, validateGitHubRepo, mapGitHubRuns, fetchGitHubRuns, parseTs } from './lib'

describe('advance v0.2.0: bugs', () => {
  it('only-running pipeline is RUNNING, not NEVER RAN; unknown-only is UNKNOWN', () => {
    const h = one([run({ status: 'running', rows: null })])
    expect(h.status).toBe('RUNNING'); expect(h.reasons.join(' ')).toMatch(/in progress/)
    expect(one([run({ status: 'failed', rows: null, ts: ago(120) }), run({ status: 'running', rows: null, ts: ago(5) })]).status).toBe('RUNNING')
    expect(one([run({ status: 'unknown', rows: null })]).status).toBe('UNKNOWN')
    expect(one([run({ ts: ago(30) }), run({ status: 'running', rows: null, ts: ago(2) })]).status).toBe('FRESH')
  })
  it('config (SLA/owner) from latest timestamp row, not array order (inverse order)', () => {
    // Latest row first in array; older row later in array must not win.
    const h = one([run({ ts: ago(30), slaMin: 60, owner: 'new-team' }), run({ ts: ago(600), slaMin: 100000, owner: 'old-team' })])
    expect(h.slaMin).toBe(60); expect(h.owner).toBe('new-team'); expect(h.status).toBe('FRESH')
    const h2 = one([run({ ts: ago(600), slaMin: 100000, owner: 'old-team' }), run({ ts: ago(30), slaMin: 20, owner: 'new-team' })])
    expect(h2.slaMin).toBe(20); expect(h2.status).toBe('STALE') // lag 30 > SLA 20 from latest row
  })
  it('epoch timestamps parsed (seconds and ms); implausible numbers unknown', () => {
    const sec = Math.floor((NOW - 30 * 60000) / 1000)
    expect(parseTs(String(sec))).toBe(sec * 1000)
    expect(parseTs(String(NOW - 30 * 60000))).toBe(NOW - 30 * 60000)
    expect(parseTs('12345')).toBeNull(); expect(parseTs('-5')).toBeNull()
    const { runs } = parseImport(JSON.stringify([{ pipeline: 'p', sla_minutes: 240, timestamp: sec, status: 'success' }]))
    const h = evaluate(runs, NOW)[0]; expect(h.status).toBe('FRESH'); expect(h.lagMin).toBe(30)
  })
})
describe('advance: native dbt / Airflow import', () => {
  it('dbt run_results.json: timing completed_at + rows_affected, not UNKNOWN', () => {
    const dbt = JSON.stringify({ metadata: { generated_at: '2027-01-01T11:50:00Z' }, results: [
      { unique_id: 'model.shop.orders', status: 'success', execution_time: 42.5,
        timing: [{ name: 'compile', started_at: '2027-01-01T11:29:00Z', completed_at: '2027-01-01T11:29:10Z' },
                 { name: 'execute', started_at: '2027-01-01T11:29:10Z', completed_at: '2027-01-01T11:30:00Z' }],
        adapter_response: { rows_affected: 12040 } },
      { unique_id: 'model.shop.billing', status: 'error', execution_time: 10,
        timing: [{ name: 'execute', started_at: '2027-01-01T11:55:00Z', completed_at: '2027-01-01T11:55:10Z' }] },
      { unique_id: 'test.shop.not_null_orders_id', status: 'pass', execution_time: 60,
        timing: [{ name: 'execute', started_at: '2027-01-01T11:00:00Z' }] },
      { status: 'success' },
    ] })
    const { runs, skipped, format } = parseImport(dbt)
    expect(format).toBe('dbt'); expect(runs).toHaveLength(3); expect(skipped).toBe(1)
    expect(runs[0].ts).toBe('2027-01-01T11:30:00.000Z'); expect(runs[0].rows).toBe(12040); expect(runs[0].status).toBe('success')
    expect(runs[1].status).toBe('failed')
    expect(runs[2].ts).toBe('2027-01-01T11:01:00.000Z') // started + execution_time
    const hs = evaluate(runs.map(r => ({ ...r, slaMin: 240 })), NOW)
    expect(hs.find(h => h.pipeline === 'model.shop.orders')!.status).toBe('FRESH')
    expect(hs.find(h => h.pipeline === 'model.shop.billing')!.status).toBe('NEVER RAN')
  })
  it('dbt generated_at fallback when no timing', () => {
    const { runs } = parseImport(JSON.stringify({ metadata: { generated_at: ago(45) },
      results: [{ unique_id: 'model.x.y', status: 'success', execution_time: 3 }] }))
    expect(runs[0].ts).toBe(ago(45))
  })
  it('Airflow dag_runs top-level shape, end_date preferred', () => {
    const af = JSON.stringify({ dag_runs: [
      { dag_id: 'orders_etl', execution_date: '2027-01-01T10:00:00Z', start_date: '2027-01-01T10:01:00Z', end_date: '2027-01-01T11:30:00Z', state: 'success' },
      { dag_id: 'billing', execution_date: '2027-01-01T11:00:00Z', start_date: '2027-01-01T11:01:00Z', end_date: null, state: 'running' },
      { dag_id: 'legacy', execution_date: '2026-12-31T00:00:00Z', state: 'failed' },
    ], total_entries: 3 })
    const { runs, skipped, format } = parseImport(af)
    expect(format).toBe('airflow'); expect(runs).toHaveLength(3); expect(skipped).toBe(0)
    expect(runs[0].ts).toBe('2027-01-01T11:30:00Z'); expect(runs[1].status).toBe('running'); expect(runs[1].ts).toBe('2027-01-01T11:01:00Z')
    const hs = evaluate(runs.map(r => ({ ...r, slaMin: 240 })), NOW)
    expect(hs.find(h => h.pipeline === 'orders_etl')!.status).toBe('FRESH')
    expect(hs.find(h => h.pipeline === 'billing')!.status).toBe('RUNNING')
  })
})
describe('advance: GitHub Actions', () => {
  const payload = { total_count: 3, workflow_runs: [
    { id: 1, name: 'CI', status: 'completed', conclusion: 'success', created_at: ago(40), updated_at: ago(30), run_started_at: ago(39), html_url: 'https://github.com/acme/app/actions/runs/1', workflow_id: 10 },
    { id: 2, name: 'CI', status: 'completed', conclusion: 'failure', created_at: ago(200), updated_at: ago(190), html_url: 'https://github.com/acme/app/actions/runs/2', workflow_id: 10 },
    { id: 3, name: 'Nightly', status: 'in_progress', conclusion: null, created_at: ago(6), updated_at: ago(1), run_started_at: ago(5), html_url: 'javascript:alert(1)', workflow_id: 11 },
    { id: 4, name: 'Deploy', status: 'completed', conclusion: 'cancelled', created_at: ago(90), updated_at: ago(80), workflow_id: 12 },
  ] }
  it('maps workflow name/conclusion/status; no SLA guessed -> UNKNOWN not fresh', () => {
    const runs = mapGitHubRuns(payload, 'acme')
    expect(runs.map(r => [r.pipeline, r.status, r.ts])).toEqual([
      ['CI', 'success', ago(30)], ['CI', 'failed', ago(190)], ['Nightly', 'running', ago(5)], ['Deploy', 'unknown', ago(80)]])
    expect(runs[0].slaMin).toBeNull(); expect(runs[2].source).toBeUndefined() // unsafe html_url dropped
    const hs = evaluate(runs, NOW)
    expect(hs.find(h => h.pipeline === 'CI')!.status).toBe('UNKNOWN') // lag known, SLA unknown
    expect(hs.find(h => h.pipeline === 'CI')!.lagMin).toBe(30)
    expect(hs.find(h => h.pipeline === 'Nightly')!.status).toBe('RUNNING')
    expect(hs.find(h => h.pipeline === 'Deploy')!.status).toBe('UNKNOWN')
    const withSla = evaluate(updatePipelineConfig(runs, 'CI', { slaMin: 240 }), NOW)
    expect(withSla.find(h => h.pipeline === 'CI')!.status).toBe('FRESH')
  })
  it('strict owner/repo validation rejects URL injection', () => {
    expect(validateGitHubRepo('acme/app')!.url).toBe('https://api.github.com/repos/acme/app/actions/runs?per_page=50')
    for (const bad of ['https://github.com/acme/app', 'acme/app?per_page=1', 'acme/app#x', '../app', 'acme/../app',
      'acme/app/extra', 'acme', 'acme/', '/app', 'acme/app.git', 'acme/a b', 'acme%2fapp/x', 'acme/app@evil.com',
      '-acme/app', 'acme/app\\x', '', 'acme//app', 'a..b/..']) expect(validateGitHubRepo(bad)).toBeNull()
  })
  it('fetch success carries provenance; 403/404/network/zero = UNKNOWN, no runs', async () => {
    const okFetch = async (url: string) => { expect(url).toContain('api.github.com/repos/acme/app'); return { ok: true, status: 200, json: async () => payload } }
    const ok = await fetchGitHubRuns('acme/app', okFetch as never, NOW)
    expect(ok.ok).toBe(true); expect(ok.runs).toHaveLength(4)
    expect(ok.sourceUrl).toBe('https://api.github.com/repos/acme/app/actions/runs?per_page=50')
    expect(ok.checkedAt).toBe(new Date(NOW).toISOString())
    for (const [status, re] of [[403, /rate limit/], [404, /404/], [500, /HTTP 500/]] as const) {
      const r = await fetchGitHubRuns('acme/app', (async () => ({ ok: false, status, json: async () => ({}) })) as never, NOW)
      expect(r.ok).toBe(false); expect(r.runs).toEqual([]); expect(r.error).toMatch(re); expect(r.error).toMatch(/UNKNOWN/)
      expect(r.sourceUrl).toContain('api.github.com')
    }
    const net = await fetchGitHubRuns('acme/app', (async () => { throw new Error('CORS') }) as never, NOW)
    expect(net.ok).toBe(false); expect(net.error).toMatch(/UNKNOWN/)
    const zero = await fetchGitHubRuns('acme/app', (async () => ({ ok: true, status: 200, json: async () => ({ workflow_runs: [] }) })) as never, NOW)
    expect(zero.ok).toBe(false); expect(zero.error).toMatch(/UNKNOWN/)
    const bad = await fetchGitHubRuns('https://evil.example/x', okFetch as never, NOW)
    expect(bad.ok).toBe(false); expect(bad.sourceUrl).toBeNull()
  })
})
describe('advance: dedupe/edit/delete/backup/sample exports', () => {
  it('re-import dedupes (inverse: same file twice = same count), upsert updates rows', () => {
    const file = JSON.stringify([{ pipeline: 'p', sla_minutes: 240, timestamp: ago(30), status: 'success', rows_written: 100 }])
    const first = mergeRuns([], parseImport(file).runs)
    const second = mergeRuns(first.runs, parseImport(file).runs)
    expect(second.runs).toHaveLength(1); expect(second.added).toBe(0); expect(second.updated).toBe(1)
    const changed = mergeRuns(second.runs, parseImport(file.replace('100', '250')).runs)
    expect(changed.runs).toHaveLength(1); expect(changed.runs[0].rows).toBe(250)
    // epoch vs ISO of same instant dedupe together
    const epoch = mergeRuns(changed.runs, [{ ...changed.runs[0], id: 'x', ts: String(Math.floor((NOW - 30 * 60000) / 1000)) }])
    expect(epoch.runs).toHaveLength(1); expect(epoch.updated).toBe(1)
    // empty incoming SLA does not erase edited SLA (GitHub refetch case)
    const edited = updatePipelineConfig(changed.runs, 'p', { slaMin: 999, owner: 'me' })
    const refetch = mergeRuns(edited, [{ ...edited[0], id: 'y', slaMin: null, owner: '' }])
    expect(refetch.runs[0].slaMin).toBe(999); expect(refetch.runs[0].owner).toBe('me')
  })
  it('delete pipeline/run and edit SLA/owner in place; invalid SLA rejected', () => {
    const runs = [run({ pipeline: 'a' }), run({ pipeline: 'a', ts: ago(90) }), run({ pipeline: 'b' })]
    expect(deletePipeline(runs, 'a')).toHaveLength(1)
    expect(deleteRun(runs, runs[0].id)).toHaveLength(2)
    const edited = updatePipelineConfig(runs, 'a', { owner: 'new', slaMin: 30 })
    expect(evaluate(edited, NOW).find(h => h.pipeline === 'a')!.status).toBe('AT RISK') // lag 30? last success ago(30)... boundary
    expect(() => updatePipelineConfig(runs, 'a', { slaMin: 0 })).toThrow()
    expect(() => updatePipelineConfig(runs, 'a', { slaMin: -5 })).toThrow()
  })
  it('backup export/restore round-trips raw runs; sample flag + no secret leakage', () => {
    const runs = [run({ pipeline: 'a', rows: 5 }), run({ pipeline: 'b', status: 'failed', rows: null, ts: '' })]
    const dirty = runs.map(r => ({ ...r, token: 'SECRET-TOKEN-123', api_key: 'sk_live_x' })) as Run[]
    const backup = exportBackup(dirty, { nowMs: NOW })
    expect(backup).not.toContain('SECRET-TOKEN-123'); expect(backup).not.toContain('sk_live')
    const restored = parseImport(backup)
    expect(restored.format).toBe('backup'); expect(restored.sample).toBe(false)
    expect(restored.runs).toEqual(runs)
    expect(evaluate(restored.runs, NOW)).toEqual(evaluate(runs, NOW))
    const sampleBackup = exportBackup(sampleRuns(NOW), { sample: true, nowMs: NOW })
    expect(parseImport(sampleBackup).sample).toBe(true)
    // hostile backup with extra secret fields: dropped on restore, never re-exported
    const hostile = JSON.stringify({ kind: 'freshpipe-backup', sample: false, runs: [{ pipeline: 'p', ts: ago(5), status: 'success', token: 'SECRET-TOKEN-123', source: 'javascript:alert(1)' }] })
    const hr = parseImport(hostile)
    expect(hr.runs[0].source).toBeUndefined()
    expect(exportBackup(hr.runs)).not.toContain('SECRET')
  })
  it('sample labelled in CSV + brief (names and banner); real exports unlabelled', () => {
    const hs = evaluate(sampleRuns(NOW), NOW)
    const csv = incidentCSV(hs, { sample: true })
    expect(csv).toContain('orders_etl (SAMPLE)'); expect(csv).toContain('"SAMPLE"')
    const brief = incidentBrief(hs, NOW, { sample: true, source: 'https://api.github.com/repos/a/b/actions/runs?per_page=50', checkedAt: new Date(NOW).toISOString() })
    expect(brief).toContain('SAMPLE DATA'); expect(brief).toContain('orders_etl (SAMPLE)'); expect(brief).toContain('checked at')
    expect(incidentCSV(hs)).not.toContain('SAMPLE')
    expect(incidentBrief(hs, NOW)).not.toContain('SAMPLE')
  })
  it('sample purge helper path: merging into empty replaces sample entirely', () => {
    const real = parseImport(JSON.stringify([{ pipeline: 'real_pipe', sla_minutes: 60, timestamp: ago(5), status: 'success' }])).runs
    const merged = mergeRuns([], real) // UI passes [] when isSample
    expect(merged.runs).toHaveLength(1); expect(merged.runs[0].sample).toBeUndefined()
    expect(sampleRuns(NOW).every(r => r.sample)).toBe(true)
  })
})
