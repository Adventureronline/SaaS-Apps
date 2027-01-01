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
    expect(one([run({ status: 'running', rows: null })]).status).toBe('NEVER RAN')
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
