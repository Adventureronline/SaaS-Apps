import { describe, it, expect } from 'vitest'
import { evaluate, parseImport, decisionBriefHtml, decisionBriefMd, sample, DEFAULT_POLICY, type Assessment } from './lib'
const TODAY = '2027-01-01'
const good: Assessment = { id: 'a', vendor: 'Acme AI', product: 'Copilot', dataClasses: ['personal'], training: 'no', retentionDays: 14, subprocessors: 'Host EU', evidenceExpiry: '2027-12-01', dpa: 'yes', region: 'EU', exitPlan: 'yes', humanReview: 'yes', criticality: 'medium', evidenceUrl: 'https://example.com/soc2' }
const v = (a: Partial<Assessment>) => evaluate({ ...good, ...a }, DEFAULT_POLICY, TODAY)
describe('verdict engine', () => {
  it('clean vendor approves with pass reasons listed', () => { const r = v({}); expect(r.status).toBe('APPROVE'); expect(r.reasons.every(x => x.level === 'pass')).toBe(true) })
  it('training=yes + personal data blocks', () => expect(v({ training: 'yes' }).status).toBe('BLOCK'))
  it('hostile: unknown training never approves (sensitive = insufficient)', () => {
    expect(v({ training: 'unknown' }).status).toBe('INSUFFICIENT EVIDENCE')
    expect(v({ training: 'unknown', dataClasses: ['public'] }).status).not.toBe('APPROVE')
  })
  it('inverse: training=yes with only public data does NOT block', () => {
    const r = v({ training: 'yes', dataClasses: ['public'], dpa: 'no' })
    expect(r.status).toBe('APPROVE')
  })
  it('no DPA + personal blocks; DPA unknown + personal insufficient', () => {
    expect(v({ dpa: 'no' }).status).toBe('BLOCK')
    expect(v({ dpa: 'unknown' }).status).toBe('INSUFFICIENT EVIDENCE')
  })
  it('evidence expired yesterday flagged; high criticality blocks', () => {
    const r = v({ evidenceExpiry: '2026-12-31' })
    expect(r.status).toBe('APPROVE WITH CONDITIONS')
    expect(r.reasons.some(x => /expired 1 day/.test(x.text))).toBe(true)
    expect(v({ evidenceExpiry: '2026-12-31', criticality: 'high' }).status).toBe('BLOCK')
  })
  it('retention unknown insufficient; over policy max is a condition; policy is editable', () => {
    expect(v({ retentionDays: null }).status).toBe('INSUFFICIENT EVIDENCE')
    expect(v({ retentionDays: 90 }).status).toBe('APPROVE WITH CONDITIONS')
    expect(evaluate({ ...good, retentionDays: 90 }, { maxRetentionDays: 120, evidenceWarnDays: 30 }, TODAY).status).toBe('APPROVE')
  })
  it('no exit plan at high criticality and unknown subprocessors are conditions', () => {
    expect(v({ exitPlan: 'no', criticality: 'high' }).status).toBe('APPROVE WITH CONDITIONS')
    expect(v({ subprocessors: null }).status).toBe('APPROVE WITH CONDITIONS')
  })
  it('block outranks insufficient outranks conditions', () => {
    expect(v({ training: 'yes', retentionDays: null, subprocessors: null }).status).toBe('BLOCK')
    expect(v({ retentionDays: null, subprocessors: null }).status).toBe('INSUFFICIENT EVIDENCE')
  })
  it('sample set shows all four verdicts', () => {
    const s = sample().map(a => evaluate(a, DEFAULT_POLICY).status)
    expect(new Set(s).size).toBe(4)
  })
})
describe('import', () => {
  it('CSV aliases + quoted cells', () => {
    const { rows, skipped } = parseImport('Company,Model,Data Sent,Training Use,Retention,DPA Signed,Evidence Expiry\n"Acme, Inc",Copilot,personal;internal,no,14d,yes,2027-12-01')
    expect(skipped).toBe(0); expect(rows[0].vendor).toBe('Acme, Inc'); expect(rows[0].dataClasses).toEqual(['personal', 'internal']); expect(rows[0].retentionDays).toBe(14)
  })
  it('hostile: bad rows skipped + counted, never guessed', () => {
    const csv = ['vendor,data_classes,training,retention_days,evidence_expiry',
      ',personal,no,10,2027-01-01',                 // no vendor
      'BadTrain,personal,maybe,10,2027-01-01',      // invalid tri
      'BadDate,personal,no,10,2027-02-30',          // impossible date
      'BadClass,secret-stuff,no,10,2027-01-01',     // unknown data class
      'BadRetention,personal,no,-5,2027-01-01',     // negative retention
      'GoodOne,public,yes,0,2027-01-01'].join('\n')
    const { rows, skipped } = parseImport(csv)
    expect(rows.map(r => r.vendor)).toEqual(['GoodOne']); expect(skipped).toBe(5)
  })
  it('JSON array + unknown stays unknown', () => {
    const { rows } = parseImport(JSON.stringify([{ vendor: 'JsonAI', dataClasses: ['health'], training: 'unknown', retention_days: 'unknown' }]))
    expect(rows[0].training).toBe('unknown'); expect(rows[0].retentionDays).toBeNull()
    expect(evaluate(rows[0], DEFAULT_POLICY, TODAY).status).toBe('INSUFFICIENT EVIDENCE')
  })
})
describe('export', () => {
  it('hostile: javascript: evidence URL absent from HTML + MD brief, vendor escaped', () => {
    const evil = { ...good, vendor: '<script>alert(1)</script>', evidenceUrl: 'javascript:alert(1)' }
    const html = decisionBriefHtml([evil], DEFAULT_POLICY, TODAY)
    expect(html).not.toContain('javascript:'); expect(html).not.toContain('<script>alert')
    expect(html).toContain('&lt;script&gt;')
    expect(decisionBriefMd([evil], DEFAULT_POLICY, TODAY)).not.toContain('javascript:')
  })
  it('https evidence link kept', () => {
    expect(decisionBriefHtml([good], DEFAULT_POLICY, TODAY)).toContain('https://example.com/soc2')
  })
})
