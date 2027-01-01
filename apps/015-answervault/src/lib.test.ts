import { describe, it, expect } from 'vitest'
import * as XLSX from 'xlsx'
import { match, diagnose, applyMatch, makeSampleBank, sampleQs, parseQuestions, exportCsv, exportRows, stale, expiringSoon, expiryLabel, safeUrl, Q, Answer, mergeQuestions, addAnswerToState, coverage, editAnswer, editQuestion, makeBackup, parseBackup, makeStarter, isOverdue, parseXlsxBytes, buildXlsxBytes, rowsToQuestions, migrateLegacy, effectiveExpiry, freshness, DEFAULT_REVIEW_DAYS } from './lib'

const TODAY = '2026-12-26'
const bank = makeSampleBank(new Date(TODAY + 'T00:00:00Z'))

describe('questdesk matching', () => {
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
    const approved: Q[] = [{ id: 'x', text: 'Do you have an incident response plan for breaches?', section: 'IR', status: 'approved', answerId: 'a5', confidence: 90, sample: true }]
    expect(applyMatch(approved, bank, TODAY)[0]).toMatchObject({ status: 'gap', gapReason: 'answer-expired' })
    const retired: Q[] = [{ id: 'y', text: 'Is data encrypted at rest?', section: 'E', status: 'approved', answerId: 'gone', confidence: 90, sample: true }]
    const out = applyMatch(retired, bank.filter(a => a.id !== 'a1'), TODAY)
    expect(out[0].status).toBe('gap')
  })
})

describe('questdesk dates (relative samples)', () => {
  it('sample dates are relative: one expired, one expiring soon, rest live', () => {
    expect(bank.filter(a => stale(a, TODAY))).toHaveLength(1)
    expect(bank.filter(a => expiringSoon(a, 30, TODAY))).toHaveLength(1)
    expect(expiryLabel(bank.find(a => a.id === 'a3')!, TODAY)).toContain('in 18d')
    expect(expiryLabel(bank.find(a => a.id === 'a5')!, TODAY)).toContain('21d ago')
  })
  it('expiring today counts as expiring soon, not stale', () => {
    const a = { ...bank[0], expiresAt: TODAY }
    expect(stale(a, TODAY)).toBe(false); expect(expiringSoon(a, 30, TODAY)).toBe(true)
    expect(expiryLabel(a, TODAY)).toContain('review due today')
  })
  it('samples stay valid whenever loaded', () => {
    const future = makeSampleBank(new Date('2030-06-15T00:00:00Z'))
    expect(future.filter(a => stale(a, '2030-06-15'))).toHaveLength(1)
  })
})

describe('questdesk import/export', () => {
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

const realAnswer = (over: Partial<Answer> = {}): Answer => ({
  id: 'r1', topic: 'Encryption at rest', question: 'Is data encrypted at rest?', answer: 'AES-256 everywhere.',
  evidence: 'https://example.com/e', owner: 'Security', approvedBy: 'CISO', approvedAt: '2026-12-01',
  expiresAt: '2027-12-01', keywords: 'encryption rest aes256 data', source: 'manual entry', importedAt: '2026-12-01', history: [], ...over,
})

describe('advance: sample purge + coverage honesty', () => {
  it('first real import clears SAMPLE bank and questions', () => {
    const incoming = parseQuestions('Access,Do you enforce MFA?', { source: 'paste', importedAt: TODAY })
    const r = mergeQuestions({ bank, qs: sampleQs }, incoming)
    expect(r.clearedSample).toBe(true)
    expect(r.state.bank).toHaveLength(0)
    expect(r.state.qs).toHaveLength(1); expect(r.state.qs[0].sample).toBeFalsy()
    expect(r.state.qs[0]).toMatchObject({ source: 'paste', importedAt: TODAY })
  })
  it('first real answer clears SAMPLE bank and questions', () => {
    const r = addAnswerToState({ bank, qs: sampleQs }, realAnswer())
    expect(r.clearedSample).toBe(true)
    expect(r.state.bank.map(a => a.id)).toEqual(['r1']); expect(r.state.qs).toHaveLength(0)
  })
  it('coverage excludes sample; sample-only coverage is unknown, never 0 or 100', () => {
    const approvedSample = applyMatch(sampleQs, bank, TODAY).map(q => q.status === 'matched' ? { ...q, status: 'approved' as const } : q)
    expect(coverage(approvedSample, bank, TODAY)).toMatchObject({ realTotal: 0, pct: null })
    const real: Q[] = [{ id: 'q1', text: 'Is data encrypted at rest?', section: 'E', status: 'approved', answerId: 'r1', confidence: 90 }]
    expect(coverage([...real, ...approvedSample], [realAnswer(), ...bank], TODAY)).toMatchObject({ realTotal: 1, approved: 1, pct: 100, sampleExcluded: 8 })
    // inverse: real question approved on a SAMPLE answer does not count
    const leak: Q[] = [{ id: 'q2', text: 'Is data encrypted at rest?', section: 'E', status: 'approved', answerId: 'a1', confidence: 90 }]
    expect(coverage(leak, bank, TODAY)).toMatchObject({ approved: 0, pct: 0 })
  })
  it('sample answers never match real questions (and vice versa)', () => {
    const real: Q[] = [{ id: 'q1', text: 'Is data encrypted at rest with AES-256?', section: 'E', status: 'unanswered', confidence: 0 }]
    expect(applyMatch(real, bank, TODAY)[0].status).toBe('gap')
    const sampleOnly = applyMatch(sampleQs.slice(0, 1), [realAnswer()], TODAY)
    expect(sampleOnly[0].status).toBe('gap')
  })
  it('re-import dedupes by normalised text', () => {
    const first = mergeQuestions({ bank: [], qs: [] }, parseQuestions('Do you enforce MFA?\nIs data encrypted at rest?'))
    const again = mergeQuestions(first.state, parseQuestions('do you enforce mfa\nIs data encrypted at rest?!\nNew question about backups?'))
    expect(again.added).toBe(1); expect(again.duplicates).toBe(2); expect(again.state.qs).toHaveLength(3)
  })
  it('legacy saves without sample flags are recognised as sample', () => {
    const legacy = migrateLegacy({
      bank: bank.map(({ sample, ...a }) => a),
      qs: sampleQs.map(({ sample, ...q }) => q),
    })
    expect(legacy.bank.every(a => a.sample)).toBe(true)
    expect(legacy.qs.every(q => q.sample)).toBe(true)
  })
})

describe('advance: no-expiry default review policy', () => {
  it('no expiry goes stale DEFAULT_REVIEW_DAYS after approval, never approved forever', () => {
    const a = realAnswer({ expiresAt: '', approvedAt: '2025-01-01' })
    expect(effectiveExpiry(a)).toBe('2026-01-01')
    expect(DEFAULT_REVIEW_DAYS).toBe(365)
    expect(stale(a, '2025-12-31')).toBe(false)
    expect(stale(a, '2026-01-02')).toBe(true)
    expect(expiryLabel(a, '2026-01-02')).toContain('default 365-day review policy')
    expect(match('Is data encrypted at rest?', [a], '2026-06-01')).toBeNull()
  })
  it('unknown freshness (no expiry, no approval date) is never matched or a pass', () => {
    const a = realAnswer({ expiresAt: '', approvedAt: '' })
    expect(freshness(a, TODAY)).toBe('unknown'); expect(stale(a, TODAY)).toBe(true)
    expect(expiryLabel(a, TODAY)).toContain('unknown')
    expect(diagnose('Is data encrypted at rest?', [a], TODAY).match).toBeNull()
    const bad = realAnswer({ expiresAt: 'not-a-date', approvedAt: '2026-13-40' })
    expect(freshness(bad, TODAY)).toBe('unknown')
  })
})

describe('advance: XLSX import/export (real fixture bytes)', () => {
  function fixtureBytes(): Uint8Array {
    const ws = XLSX.utils.aoa_to_sheet([
      ['SIG Questionnaire — Vendor Response', '', '', '', ''],
      ['Control ID', 'Domain', 'Question', 'Vendor Response', 'Assigned To', 'Due Date'],
      ['ENC-01', 'Encryption', 'Is customer data encrypted at rest?', '=HYPERLINK("https://evil.example","click")', 'Priya', '2027-01-10'],
      ['ENC-02', 'Encryption', 'Is data encrypted in transit using TLS?', '', 'Sam', new Date(Date.UTC(2027, 0, 5))],
      ['IAM-01', 'Access', 'Do you enforce multi-factor authentication?', 'Yes, everywhere', '', ''],
      ['IAM-01', 'Access', 'Do you enforce multi-factor authentication?', 'duplicate row', '', ''],
      ['', '', '', '', '', ''],
    ])
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'SIG')
    const ws2 = XLSX.utils.aoa_to_sheet([['Instructions'], ['Fill in the SIG sheet.']])
    XLSX.utils.book_append_sheet(wb, ws2, 'Read me')
    return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer)
  }
  it('imports a generated .xlsx: headers, sections, assignee, deadlines, dedupe, draft-only answers', () => {
    const qs = parseXlsxBytes(fixtureBytes(), XLSX, { source: 'Excel file: sig.xlsx', importedAt: TODAY })
    expect(qs).toHaveLength(3)
    expect(qs[0]).toMatchObject({ section: 'Encryption', ref: 'ENC-01', assignee: 'Priya', deadline: '2027-01-10', source: 'Excel file: sig.xlsx', importedAt: TODAY, status: 'unanswered' })
    expect(qs[1].deadline).toBe('2027-01-05')
    // imported response is an unapproved draft, never an approved answer
    expect(qs[0].draftAnswer).toContain('HYPERLINK'); expect(qs[0].answerId).toBeUndefined()
    // re-import of the same file dedupes to zero new
    const once = mergeQuestions({ bank: [], qs: [] }, qs)
    const twice = mergeQuestions(once.state, parseXlsxBytes(fixtureBytes(), XLSX))
    expect(twice.added).toBe(0); expect(twice.duplicates).toBe(3)
  })
  it('headerless sheet falls back to longest-cell questions; junk yields none', () => {
    const qs = rowsToQuestions([['Encryption', 'Is customer data encrypted at rest using AES-256?'], ['x']])
    expect(qs).toHaveLength(1); expect(qs[0].section).toBe('Encryption')
    expect(rowsToQuestions([['a', 'b'], []])).toHaveLength(0)
    expect(parseXlsxBytes(new Uint8Array([1, 2, 3]), XLSX)).toHaveLength(0) // garbage bytes -> no questions, UI reports nothing imported
  })
  it('exports answered questionnaire .xlsx that re-parses; formula + javascript: neutralised', () => {
    const hostile = realAnswer({ answer: '=cmd|calc', evidence: 'javascript:alert(1)' })
    const qs: Q[] = [
      { id: 'q1', text: 'Is data encrypted at rest?', section: 'Encryption', status: 'matched', answerId: 'r1', confidence: 90, assignee: 'Priya', deadline: '2026-12-01', source: 'Excel file: sig.xlsx', importedAt: TODAY },
      { id: 'q2', text: '@SUM(1+1) what about ISO?', section: 'Compliance', status: 'gap', confidence: 0, gapReason: 'no-approved-answer' },
    ]
    const bytes = buildXlsxBytes(qs, [hostile], XLSX, TODAY)
    expect(bytes[0]).toBe(0x50); expect(bytes[1]).toBe(0x4b) // PK zip signature: a real .xlsx
    const wb = XLSX.read(bytes, { type: 'array' })
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 }) as string[][]
    const flat = rows.flat().join(' | ')
    expect(flat).toContain("'=cmd|calc")           // formula injection guarded
    expect(flat).not.toContain('javascript:')      // unsafe evidence stripped
    expect(flat).toContain('OVERDUE')              // deadline 2026-12-01 < TODAY and not yet approved
    expect(flat).toContain('Priya')
    expect(flat).toContain('No approved answer')    // gap reason travels
  })
})

describe('advance: starters, assignment, edit, history, backup', () => {
  it('CAIQ/NIST starters are blank, unapproved, labelled starter (not sample)', () => {
    for (const kind of ['caiq', 'nist'] as const) {
      const qs = makeStarter(kind, TODAY)
      expect(qs.length).toBeGreaterThanOrEqual(14)
      expect(qs.every(q => q.starter && !q.sample && q.status === 'unanswered' && !q.answerId && !q.draftAnswer)).toBe(true)
      expect(qs[0].source).toContain('starter'); expect(qs[0].importedAt).toBe(TODAY)
    }
    // loading a starter is a real import: sample clears
    const r = mergeQuestions({ bank, qs: sampleQs }, makeStarter('caiq', TODAY))
    expect(r.clearedSample).toBe(true); expect(r.state.bank).toHaveLength(0)
    // inverse: starter questions get no answer from the sample vault
    expect(applyMatch(makeStarter('nist', TODAY), bank, TODAY).every(q => q.status === 'gap')).toBe(true)
  })
  it('assignment/deadline + overdue flag (approved is never overdue)', () => {
    const q: Q = { id: 'q1', text: 'Is data encrypted at rest?', section: 'E', status: 'gap', confidence: 0, assignee: 'Priya', deadline: '2026-12-20' }
    expect(isOverdue(q, TODAY)).toBe(true)
    expect(isOverdue({ ...q, status: 'approved' }, TODAY)).toBe(false)
    expect(isOverdue({ ...q, deadline: undefined }, TODAY)).toBe(false)
    expect(isOverdue({ ...q, deadline: 'garbage' }, TODAY)).toBe(false)
    const edited = editQuestion([q], 'q1', { assignee: 'Sam', deadline: '2027-02-01' })[0]
    expect(edited).toMatchObject({ assignee: 'Sam', deadline: '2027-02-01', status: 'gap' })
    // wording edit clears the match (inverse: assignment-only edit above did not)
    const matched: Q = { ...q, status: 'matched', answerId: 'r1', confidence: 80 }
    expect(editQuestion([matched], 'q1', { text: 'Completely different question?' })[0])
      .toMatchObject({ status: 'unanswered', answerId: undefined, confidence: 0 })
  })
  it('answer edit keeps previous wording in version history with changed-by/at', () => {
    const edited = editAnswer([realAnswer()], 'r1', { answer: 'AES-256 with annual key rotation.' }, 'Priya', '2026-12-26')[0]
    expect(edited.answer).toContain('key rotation')
    expect(edited.history).toHaveLength(1)
    expect(edited.history![0]).toMatchObject({ answer: 'AES-256 everywhere.', changedBy: 'Priya', changedAt: '2026-12-26', approvedBy: 'CISO' })
    expect(edited.approvedAt).toBe('2026-12-26') // review clock restarts on rewording
    // non-wording edit adds no history entry
    const meta = editAnswer([edited], 'r1', { owner: 'Platform' }, 'Sam', '2026-12-27')[0]
    expect(meta.history).toHaveLength(1); expect(meta.owner).toBe('Platform')
    // hostile evidence edit is stripped
    expect(editAnswer([realAnswer()], 'r1', { evidence: 'javascript:alert(1)' }, 'X')[0].evidence).toBe('')
  })
  it('backup round-trips bank+qs incl. history/provenance/assignment; hostile restore sanitised', () => {
    const state = {
      bank: editAnswer([realAnswer()], 'r1', { answer: 'New wording.' }, 'Priya', TODAY),
      qs: [{ id: 'q1', text: 'Is data encrypted at rest?', section: 'E', status: 'approved' as const, answerId: 'r1', confidence: 90, assignee: 'Priya', deadline: '2027-01-10', source: 'Excel file: sig.xlsx', importedAt: TODAY }],
    }
    const restored = parseBackup(JSON.stringify(makeBackup(state, TODAY)))
    expect(restored.bank[0].history![0].answer).toBe('AES-256 everywhere.')
    expect(restored.qs[0]).toMatchObject({ assignee: 'Priya', deadline: '2027-01-10', source: 'Excel file: sig.xlsx', status: 'approved' })
    expect(coverage(restored.qs, restored.bank, TODAY).pct).toBe(100)
    const hostile = parseBackup({ bank: [{ id: 'x', topic: 'T', answer: 'A', evidence: 'javascript:alert(1)', approvedBy: 'Eve', approvedAt: 'junk', expiresAt: 'junk' }],
      qs: [{ id: 'y', text: 'Q?', status: 'approved', answerId: 'missing', confidence: 9999 }] })
    expect(hostile.bank[0].evidence).toBe('')
    expect(freshness(hostile.bank[0], TODAY)).toBe('unknown')
    expect(hostile.qs[0]).toMatchObject({ status: 'unanswered', confidence: 100 })
    expect(() => parseBackup('{"nope":1}')).toThrow()
    expect(() => parseBackup('not json')).toThrow()
  })
  it('exports label SAMPLE rows and strip javascript: evidence + guard formulas', () => {
    const rows = exportRows(sampleQs.slice(0, 1), bank, TODAY)
    expect(rows[1][0]).toBe('SAMPLE')
    const csv = exportCsv([
      { id: 'q1', text: '=2+5', section: 'S', status: 'approved', answerId: 'r1', confidence: 90 },
      { id: 'q2', text: '  @evil', section: 'S', status: 'gap', confidence: 0, gapReason: 'no-approved-answer' },
    ], [realAnswer({ evidence: 'javascript:alert(1)' })], TODAY)
    expect(csv).toContain("'=2+5"); expect(csv).toContain("'  @evil")
    expect(csv).not.toContain('javascript:')
    expect(safeUrl(' JaVaScRiPt:alert(1)')).toBe('')
    expect(safeUrl('data:text/html;base64,PHNjcmlwdD4=')).toBe('')
    expect(safeUrl('https://example.com/a b')).toBe('')
  })
})
