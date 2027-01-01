import { describe, it, expect } from 'vitest'
import {
  evaluate, parseImport, decisionBriefHtml, decisionBriefMd, toCSV, evidenceIcs,
  sample, signOff, signOffDrift, upsertRows, ensureUniqueIds, makeBackup,
  isValidDate, unknownDataClasses, DEFAULT_POLICY, type Assessment,
} from './lib'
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
    expect(r.reasons.some(x => /only public data/.test(x.text))).toBe(true)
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
  it('CRITICAL hostile: invalid/missing evidence date is UNKNOWN, never current/pass', () => {
    for (const bad of ['garbage', '2027-02-31', '2027-02-30', '2027-13-01', '31/12/2027', 'NaN', '']) {
      const r = v({ evidenceExpiry: bad })
      expect(r.status, bad).toBe('INSUFFICIENT EVIDENCE')
      expect(r.reasons.some(x => x.level === 'pass' && /Evidence current/.test(x.text)), bad).toBe(false)
      expect(r.reasons.some(x => x.level === 'insufficient' && /evidence/i.test(x.text)), bad).toBe(true)
    }
    expect(v({ evidenceExpiry: 'garbage' }).reasons.some(x => /not a valid date/.test(x.text))).toBe(true)
    expect(isValidDate('2027-02-31')).toBe(false); expect(isValidDate('2028-02-29')).toBe(true)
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
  it('reasons for EVERY no/unknown — no silent gaps', () => {
    const cases: Partial<Assessment>[] = [
      { training: 'yes', dataClasses: [] }, { training: 'unknown', dataClasses: [] },
      { dpa: 'no', dataClasses: [] }, { dpa: 'unknown', dataClasses: [] },
      { dpa: 'no', dataClasses: ['public'] }, { dpa: 'unknown', dataClasses: ['public'] },
      { humanReview: 'no' }, { humanReview: 'no', criticality: 'low' }, { humanReview: 'unknown' },
      { exitPlan: 'no' }, { exitPlan: 'unknown' }, { region: '' }, { subprocessors: null },
    ]
    for (const c of cases) {
      const r = v(c)
      expect(r.reasons.length, JSON.stringify(c)).toBeGreaterThanOrEqual(8)
    }
    // empty data classes + training=yes must NOT claim "only public data"
    const r = v({ training: 'yes', dataClasses: [] })
    expect(r.status).toBe('INSUFFICIENT EVIDENCE')
    expect(r.reasons.some(x => /only public data is sent\./.test(x.text) && x.level === 'pass')).toBe(false)
    expect(r.reasons.some(x => /cannot claim only public/.test(x.text))).toBe(true)
    expect(v({ humanReview: 'no' }).status).toBe('APPROVE WITH CONDITIONS')
    expect(v({ humanReview: 'no' }).reasons.some(x => /No human review/.test(x.text))).toBe(true)
  })
  it('unrecognised data class flagged unknown, never assumed public/safe', () => {
    const a = { ...good, dataClasses: ['secret-stuff'] }
    expect(unknownDataClasses(a)).toEqual(['secret-stuff'])
    const r = evaluate(a, DEFAULT_POLICY, TODAY)
    expect(r.status).toBe('INSUFFICIENT EVIDENCE')
    expect(r.reasons.some(x => /Unrecognised data class/.test(x.text))).toBe(true)
    // even alongside public + training=yes it cannot read as public-only
    expect(v({ dataClasses: ['public', 'biometrics'], training: 'yes' }).status).not.toBe('APPROVE')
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
  it('hostile: bad rows skipped + counted; invalid date / unknown class rows KEPT flagged, never passed', () => {
    const csv = ['vendor,data_classes,training,retention_days,evidence_expiry',
      ',personal,no,10,2027-01-01',                 // no vendor -> skip
      'BadTrain,personal,maybe,10,2027-01-01',      // invalid tri -> skip
      'BadDate,personal,no,10,2027-02-31',          // impossible date -> kept, UNKNOWN
      'GarbageDate,personal,no,10,garbage',         // garbage date -> kept, UNKNOWN
      'BadClass,secret-stuff,no,10,2027-12-01',     // unknown class -> kept, flagged
      'BadRetention,personal,no,-5,2027-01-01',     // negative retention -> skip
      'GoodOne,public,yes,0,2027-12-01'].join('\n')
    const { rows, skipped } = parseImport(csv)
    expect(rows.map(r => r.vendor)).toEqual(['BadDate', 'GarbageDate', 'BadClass', 'GoodOne'])
    expect(skipped).toBe(3)
    for (const name of ['BadDate', 'GarbageDate', 'BadClass']) {
      const row = rows.find(r => r.vendor === name)!
      expect(evaluate(row, DEFAULT_POLICY, TODAY).status, name).toBe('INSUFFICIENT EVIDENCE')
    }
    expect(rows.find(r => r.vendor === 'BadDate')!.evidenceExpiry).toBe('2027-02-31')
  })
  it('JSON array + unknown stays unknown; javascript: evidence URL stripped on import', () => {
    const { rows } = parseImport(JSON.stringify([{ vendor: 'JsonAI', dataClasses: ['health'], training: 'unknown', retention_days: 'unknown', evidence_url: 'javascript:alert(1)' }]))
    expect(rows[0].training).toBe('unknown'); expect(rows[0].retentionDays).toBeNull()
    expect(rows[0].evidenceUrl).toBe('')
    expect(evaluate(rows[0], DEFAULT_POLICY, TODAY).status).toBe('INSUFFICIENT EVIDENCE')
  })
  it('dedupe/upsert: re-import updates in place, duplicate ids cannot collide', () => {
    const first = parseImport(JSON.stringify([{ id: 'dup', vendor: 'Acme AI', product: 'Copilot', dataClasses: ['public'] }])).rows
    const again = parseImport(JSON.stringify([
      { id: 'other', vendor: 'acme ai', product: 'copilot', dataClasses: ['personal'], training: 'yes' },
      { id: 'dup', vendor: 'Different Co', product: 'X', dataClasses: ['public'] },
      { id: 'dup', vendor: 'Different Co', product: 'X', dataClasses: ['internal'] },
    ])).rows
    const { rows, added, updated } = upsertRows(first, again)
    expect(rows).toHaveLength(2); expect(added).toBe(1); expect(updated).toBe(2)
    expect(rows[0].id).toBe('dup')                       // stable identity
    expect(rows[0].dataClasses).toEqual(['personal'])    // updated, not duplicated
    expect(new Set(rows.map(r => r.id)).size).toBe(2)    // no id collision
    // Remove by id deletes exactly one
    expect(rows.filter(r => r.id !== rows[1].id)).toHaveLength(1)
    const fixed = ensureUniqueIds([{ ...good, id: 'x' }, { ...good, id: 'x', vendor: 'B' }, { ...good, id: '', vendor: 'C' }])
    expect(new Set(fixed.map(r => r.id)).size).toBe(3)
  })
  it('backup round-trip: rows + policy + sample flag + sign-off restore exactly', () => {
    const signed = signOff({ ...good, dataClasses: ['personal', 'biometrics'], evidenceExpiry: 'garbage' }, 'Priya', DEFAULT_POLICY, TODAY)
    const policy = { maxRetentionDays: 45, evidenceWarnDays: 10 }
    const restored = parseImport(makeBackup([signed], policy, false, TODAY))
    expect(restored.backup).toBe(true); expect(restored.policy).toEqual(policy); expect(restored.isSample).toBe(false)
    expect(restored.rows).toEqual([signed])
    const sampleBackup = parseImport(makeBackup(sample(), DEFAULT_POLICY, true, TODAY))
    expect(sampleBackup.isSample).toBe(true); expect(sampleBackup.rows).toHaveLength(4)
  })
})
describe('sign-off snapshot', () => {
  it('freezes assessed-by + date + verdict; drift warns when current differs', () => {
    const signed = signOff(good, '  Priya  ', DEFAULT_POLICY, TODAY)
    expect(signed.signOff).toEqual({ assessedBy: 'Priya', date: TODAY, verdict: 'APPROVE' })
    expect(signOffDrift(signed, DEFAULT_POLICY, TODAY)).toBeNull()
    const changed = { ...signed, training: 'yes' as const }
    expect(signOffDrift(changed, DEFAULT_POLICY, TODAY)).toMatch(/Verdict drift: signed off as APPROVE.*now BLOCK/)
    // drift by time alone: evidence expires after sign-off
    expect(signOffDrift(signed, DEFAULT_POLICY, '2028-06-01')).toMatch(/now APPROVE WITH CONDITIONS/)
    expect(() => signOff(good, '   ')).toThrow(/Assessed-by/)
    // re-import without sign-off keeps the frozen snapshot (drift then warns)
    const { rows } = upsertRows([signed], [{ ...good, training: 'yes' }])
    expect(rows[0].signOff).toEqual(signed.signOff)
    expect(signOffDrift(rows[0], DEFAULT_POLICY, TODAY)).toMatch(/drift/)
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
  it('sample labelled in every export; sign-off + drift exported', () => {
    const s = sample()
    expect(decisionBriefHtml(s, DEFAULT_POLICY, TODAY, true)).toContain('SAMPLE DATA')
    expect(decisionBriefMd(s, DEFAULT_POLICY, TODAY, true)).toContain('SAMPLE DATA')
    expect(toCSV(s, DEFAULT_POLICY, TODAY, true)).toContain(',yes')
    expect(toCSV([good], DEFAULT_POLICY, TODAY, false)).toContain(',no')
    expect(decisionBriefHtml([good], DEFAULT_POLICY, TODAY, false)).not.toContain('SAMPLE DATA')
    const drifted = { ...signOff(good, 'Priya', DEFAULT_POLICY, TODAY), training: 'yes' as const }
    expect(decisionBriefMd([drifted], DEFAULT_POLICY, TODAY)).toMatch(/Signed off by Priya.*Verdict drift/)
    expect(toCSV([drifted], DEFAULT_POLICY, TODAY)).toContain('Priya,2027-01-01,APPROVE')
  })
  it('CSV export re-imports (incl. sign-off) without duplicating', () => {
    const signed = signOff(good, 'Priya', DEFAULT_POLICY, TODAY)
    const { rows, skipped } = parseImport(toCSV([signed], DEFAULT_POLICY, TODAY))
    expect(skipped).toBe(0); expect(rows[0].signOff).toEqual(signed.signOff)
    expect(upsertRows([signed], rows).rows).toHaveLength(1)
  })
  it('ICS: only real evidence dates become events, sample labelled, text escaped', () => {
    const ics = evidenceIcs([good, { ...good, id: 'b', vendor: 'Bad, Date; Co', evidenceExpiry: 'garbage' },
      { ...good, id: 'c', vendor: 'No, Date', evidenceExpiry: '' },
      { ...good, id: 'd', vendor: 'Comma, Semi; Co', evidenceExpiry: '2027-06-01' }], TODAY, true)
    expect(ics.match(/BEGIN:VEVENT/g)).toHaveLength(2)
    expect(ics).toContain('Comma\\, Semi\\; Co')
    expect(ics).toContain('DTSTART;VALUE=DATE:20271201')
    expect(ics).toContain('SAMPLE — VendorGate evidence expiry: Acme AI')
  })
})
