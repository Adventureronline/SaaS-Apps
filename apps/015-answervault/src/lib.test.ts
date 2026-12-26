import { describe, it, expect } from 'vitest'
import { match, diagnose, applyMatch, makeSampleBank, sampleQs, parseQuestions, exportCsv, stale, expiringSoon, expiryLabel, safeUrl, Q } from './lib'

const TODAY = '2026-12-26'
const bank = makeSampleBank(new Date(TODAY + 'T00:00:00Z'))

describe('answervault matching', () => {
  it('matches encryption at rest with high confidence and terms', () => {
    const m = match('Is data encrypted at rest with AES-256?', bank, TODAY)
    expect(m?.a.id).toBe('a1'); expect(m!.score).toBeGreaterThanOrEqual(75); expect(m!.label).toBe('High')
    expect(m!.matchedTerms).toContain('encrypt')
  })
  it('transit question never gets the at-rest answer', () => {
    const m = match('Is customer data encrypted in transit using TLS?', bank, TODAY)
    expect(m?.a.id).toBe('a2')
    const onlyRest = bank.filter(a => a.id === 'a1')
    expect(match('Is data encrypted in transit?', onlyRest, TODAY)).toBeNull()
  })
  it('gap for unknown ISO, with reason', () => {
    const d = diagnose('Do you hold ISO 27001 certification?', bank, TODAY)
    expect(d.match).toBeNull(); expect(d.reason).toBe('no-approved-answer')
  })
  it('expired answers never matched; reason says only-expired', () => {
    const d = diagnose('Do you have an incident response plan for breaches?', bank, TODAY)
    expect(d.match).toBeNull(); expect(d.reason).toBe('only-expired-answer'); expect(d.expiredTopic).toBe('Incident response')
    expect(stale(bank.find(a => a.id === 'a5')!, TODAY)).toBe(true)
  })
  it('one shared word is capped at low/medium confidence', () => {
    const m = match('Tell us about your data handling philosophy overall', bank, TODAY)
    if (m) expect(m.score).toBeLessThanOrEqual(45)
  })
  it('sample questionnaire: 6 matched, 2 gaps (expired IR + ISO)', () => {
    const out = applyMatch(sampleQs, bank, TODAY)
    expect(out.filter(q => q.status === 'matched')).toHaveLength(6)
    const gaps = out.filter(q => q.status === 'gap')
    expect(gaps).toHaveLength(2)
    expect(gaps.map(g => g.gapReason).sort()).toEqual(['no-approved-answer', 'only-expired-answer'])
  })
  it('approved question is demoted when its answer expires or is retired', () => {
    const approved: Q[] = [{ id: 'x', text: 'Do you have an incident response plan for breaches?', section: 'IR', status: 'approved', answerId: 'a5', confidence: 90 }]
    expect(applyMatch(approved, bank, TODAY)[0]).toMatchObject({ status: 'gap', gapReason: 'answer-expired' })
    const retired: Q[] = [{ id: 'y', text: 'Is data encrypted at rest?', section: 'E', status: 'approved', answerId: 'gone', confidence: 90 }]
    const out = applyMatch(retired, bank.filter(a => a.id !== 'a1'), TODAY)
    expect(out[0].status).toBe('gap')
  })
})

describe('answervault dates (relative samples)', () => {
  it('sample dates are relative: one expired, one expiring soon, rest live', () => {
    expect(bank.filter(a => stale(a, TODAY))).toHaveLength(1)
    expect(bank.filter(a => expiringSoon(a, 30, TODAY))).toHaveLength(1)
    expect(expiryLabel(bank.find(a => a.id === 'a3')!, TODAY)).toBe('expires in 18d')
    expect(expiryLabel(bank.find(a => a.id === 'a5')!, TODAY)).toBe('expired 21d ago')
  })
  it('expiring today counts as expiring soon, not stale', () => {
    const a = { ...bank[0], expiresAt: TODAY }
    expect(stale(a, TODAY)).toBe(false); expect(expiringSoon(a, 30, TODAY)).toBe(true)
    expect(expiryLabel(a, TODAY)).toBe('expires today')
  })
  it('samples stay valid whenever loaded', () => {
    const future = makeSampleBank(new Date('2030-06-15T00:00:00Z'))
    expect(future.filter(a => stale(a, '2030-06-15'))).toHaveLength(1)
  })
})

describe('answervault import/export', () => {
  it('parses CSV sections, quoted commas, numbering; dedupes', () => {
    const q = parseQuestions('Section,Question\nAccess,Do you use MFA?\n1. Plain question here?\nAccess,Do you use MFA?\nPrivacy,"Where is data hosted, exactly?"')
    expect(q).toHaveLength(3)
    expect(q[0].section).toBe('Access'); expect(q[1].section).toBe('General')
    expect(q[2]).toMatchObject({ section: 'Privacy', text: 'Where is data hosted, exactly?' })
  })
  it('question containing a comma is not mistaken for a section', () => {
    const q = parseQuestions('Do you encrypt data, including backups?')
    expect(q[0].section).toBe('General'); expect(q[0].text).toContain('including backups')
  })
  it('export guards formulas, blanks gaps and expired answers, gives gap reason', () => {
    const csv = exportCsv([
      { id: '1', text: '=cmd', section: 'S', status: 'gap', confidence: 0, gapReason: 'no-approved-answer' },
      { id: '2', text: 'IR?', section: 'S', status: 'approved', answerId: 'a5', confidence: 90 },
    ], bank, TODAY)
    expect(csv).toContain("'=cmd")
    expect(csv).toContain('No approved answer')
    expect(csv).not.toContain('24h customer notification')
  })
  it('safeUrl rejects javascript: links', () => {
    expect(safeUrl('javascript:alert(1)')).toBe('')
    expect(safeUrl('https://example.com/x')).toBe('https://example.com/x')
  })
})

describe('realistic questionnaire audit (false-match risk)', () => {
  // [question, expected answer id or 'gap'] — SIG/CAIQ-style inputs vs the sample vault
  const cases: [string, string][] = [
    ['Is customer data encrypted at rest?', 'a1'],
    ['Is data encrypted in transit using TLS 1.2 or higher?', 'a2'],
    ['What TLS versions do you support?', 'a2'],
    ['Is MFA required for remote access?', 'a3'],
    ['How often are backups taken and restore tested?', 'a4'],
    ['Where is customer data hosted?', 'a6'],
    ['What is your vulnerability remediation SLA for critical findings?', 'a7'],
    ['Describe your subprocessor change notice period', 'a8'],
    ['Encryption key rotation frequency?', 'a1'],
    // gaps: no approved answer exists — must NOT borrow a nearby one
    ['Do you hold ISO 27001 certification?', 'gap'],
    ['Do you have a SOC 2 Type II report?', 'gap'],
    ['Do you perform background checks on employees?', 'gap'],
    ['What is your data retention and deletion policy?', 'gap'],
    ['Do you support SSO via SAML?', 'gap'],
    ['How often do you conduct penetration testing?', 'gap'],
    ['Describe your password complexity policy', 'gap'],
    ['Do employees receive security awareness training?', 'gap'],
    ['Describe physical security at your data centers', 'gap'],
    ['How often are user access rights reviewed?', 'gap'],
    ['Do you enforce least privilege access?', 'gap'],
    ['What is your audit log retention period?', 'gap'],
    ['Do you use anti-malware or EDR on endpoints?', 'gap'],
    ['Describe your change management process', 'gap'],
    ['How do you assess vendor risk?', 'gap'],
    ['Do you carry cyber insurance?', 'gap'],
    ['Describe your data classification policy', 'gap'],
    ['Do you have an incident response plan?', 'gap'], // only expired answer
    ['Are backups encrypted?', 'gap'], // ambiguous: at-rest vs backups — human picks
  ]
  it.each(cases)('%s -> %s', (q, expected) => {
    const m = match(q, bank, TODAY)
    if (expected === 'gap') expect(m, q).toBeNull()
    else expect(m?.a.id, q).toBe(expected)
  })
  it('ambiguous backup-encryption is a gap with reason, not a coin flip', () => {
    expect(diagnose('Are backups encrypted?', bank, TODAY).reason).toBe('ambiguous-match')
  })
  it('single generic word never matches', () => {
    expect(match('Tell us about data', bank, TODAY)).toBeNull()
    expect(match('Describe your employee handbook', bank, TODAY)).toBeNull()
  })
})
