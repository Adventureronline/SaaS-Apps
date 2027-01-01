import type * as XLSXType from 'xlsx'

export type AnswerVersion = { answer: string; topic: string; evidence: string; approvedBy: string; changedBy: string; changedAt: string }
export type Answer = {
  id: string; topic: string; question: string; answer: string; evidence: string; owner: string
  approvedBy: string; approvedAt: string; expiresAt: string; keywords: string
  sample?: boolean; source?: string; importedAt?: string; history?: AnswerVersion[]
}
export type GapReason = 'no-approved-answer' | 'only-expired-answer' | 'low-confidence' | 'ambiguous-match' | 'answer-expired' | 'answer-removed' | 'marked-by-reviewer'
export type Q = {
  id: string; text: string; section: string; status: 'unanswered' | 'matched' | 'approved' | 'gap'
  answerId?: string; confidence: number; reviewer?: string; gapReason?: GapReason; matchedTerms?: string[]; ambiguous?: boolean
  sample?: boolean; starter?: boolean; source?: string; importedAt?: string
  assignee?: string; deadline?: string; draftAnswer?: string; ref?: string
}
export type Match = { a: Answer; score: number; label: 'High' | 'Medium' | 'Low'; matchedTerms: string[]; runnerUp: { topic: string; score: number } | null; ambiguous: boolean }
export type State = { bank: Answer[]; qs: Q[] }

/** Default review policy: an answer with no expiry date is NOT approved forever.
 *  It goes stale DEFAULT_REVIEW_DAYS after approval and must be re-approved. */
export const DEFAULT_REVIEW_DAYS = 365
export const APP_VERSION = '0.3.0'

const STOP = new Set('do you your the a an is are have has how what when where which who with for and or to of in on at by we our us it this that be been can could please describe provide list state does did will would should there their they them from into about any all each per via within often used using use required require perform performed ensure maintain conduct handle receive enforce enforced support supported'.split(' '))
const SYN: Record<string, string> = { encrypted: 'encrypt', encryption: 'encrypt', encrypting: 'encrypt', authentication: 'auth', authenticate: 'auth', authenticated: 'auth', multifactor: 'mfa', backups: 'backup', restores: 'restore', certification: 'certified', certifications: 'certified', employees: 'employee', customers: 'customer', hosted: 'hosting', hosts: 'hosting', geographically: 'location', vulnerabilities: 'vulnerability', scanning: 'scan', scans: 'scan', patching: 'patch', patches: 'patch', subprocessors: 'subprocessor', processors: 'subprocessor', policies: 'policy', controls: 'control', keys: 'key', logs: 'log', rights: 'right', reviews: 'review', assessments: 'assessment', findings: 'finding' }
export function stem(w: string) { if (SYN[w]) return SYN[w]; let s = w; for (const suf of ['ing', 'ed', 'es', 's']) if (s.length > 5 && s.endsWith(suf)) { s = s.slice(0, -suf.length); break } return SYN[s] || s }
export const tokens = (s: string) => { const raw = s.toLowerCase().replace(/multi[-\s]factor/g, 'mfa').replace(/two[-\s]factor/g, 'mfa').replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(w => w.length > 2 && !STOP.has(w)); return [...new Set(raw.map(stem))] }
const CONFLICTS: [string, string][] = [['transit', 'rest'], ['rest', 'transit']]
export const iso = (d: Date) => d.toISOString().slice(0, 10)
export const todayIso = () => iso(new Date())
export const isIsoDate = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + 'T00:00:00Z')) && iso(new Date(s + 'T00:00:00Z')) === s
export const addDays = (date: string, days: number) => { const d = new Date(date + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + days); return iso(d) }
export const daysUntil = (date: string, today = todayIso()) => date && isIsoDate(date) ? Math.round((Date.parse(date + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 864e5) : null

/** Effective expiry: explicit expiresAt, else approvedAt + default review period, else null (unknown). */
export function effectiveExpiry(a: Answer): string | null {
  if (isIsoDate(a.expiresAt)) return a.expiresAt
  if (isIsoDate(a.approvedAt)) return addDays(a.approvedAt, DEFAULT_REVIEW_DAYS)
  return null
}
export type Freshness = 'live' | 'expiring' | 'stale' | 'unknown'
export function freshness(a: Answer, today = todayIso()): Freshness {
  const eff = effectiveExpiry(a)
  if (!eff) return 'unknown' // no expiry and no approval date: never treated as approved
  const d = daysUntil(eff, today)!
  return d < 0 ? 'stale' : d <= 30 ? 'expiring' : 'live'
}
/** Stale includes unknown freshness: such answers are never matched or exported as approved. */
export const stale = (a: Answer, today = todayIso()) => freshness(a, today) === 'stale' || freshness(a, today) === 'unknown'
export const expiringSoon = (a: Answer, days = 30, today = todayIso()) => { const eff = effectiveExpiry(a); const d = eff ? daysUntil(eff, today) : null; return d !== null && d >= 0 && d <= days }
export function expiryLabel(a: Answer, today = todayIso()): string {
  const eff = effectiveExpiry(a)
  if (!eff) return 'freshness unknown — no expiry or approval date; re-approve before use'
  const d = daysUntil(eff, today)!
  const policy = isIsoDate(a.expiresAt) ? '' : ` (default ${DEFAULT_REVIEW_DAYS}-day review policy, no expiry set)`
  if (d < 0) return `stale since ${eff} (${-d}d ago)${policy} — re-approval required`
  if (d === 0) return `review due today ${eff}${policy}`
  return `review by ${eff} (in ${d}d)${policy}`
}
export const confidenceLabel = (score: number): Match['label'] => score >= 75 ? 'High' : score >= 50 ? 'Medium' : 'Low'

function scoreAgainst(qt: string[], a: Answer) {
  const kw = tokens(a.keywords + ' ' + a.topic + ' ' + a.question)
  if (CONFLICTS.some(([x, y]) => qt.includes(x) && kw.includes(y) && !kw.includes(x))) return { score: 0, terms: [] as string[] }
  const terms = qt.filter(t => kw.includes(t))
  let score = qt.length ? Math.round(terms.length / qt.length * 100) : 0
  if (terms.length === 1 && qt.length > 1) score = Math.min(score, 45)
  return { score, terms }
}
const DISTINCTIVE = new Set('tls mfa aes256 subprocessor rto rpo'.split(' '))
const GENERIC = new Set('data customer employee access security policy system information service network user account management'.split(' '))
function validMatch(qt: string[], s: { score: number; terms: string[] }) {
  if (s.score < 25 || !s.terms.length) return false
  if (s.terms.length >= 2) return true
  if (qt.length === 1) return !GENERIC.has(s.terms[0])
  return DISTINCTIVE.has(s.terms[0])
}
export function diagnose(q: string, bank: Answer[], today = todayIso()): { match: Match | null; reason?: GapReason; bestScore: number; expiredTopic?: string } {
  const qt = tokens(q); const scored = bank.map(a => ({ a, ...scoreAgainst(qt, a) })).sort((x, y) => y.score - x.score)
  const live = scored.filter(s => !stale(s.a, today) && validMatch(qt, s)); const best = live[0]; const runner = live[1]
  if (best && best.score >= 25) {
    const ambiguous = !!runner && runner.score >= 25 && best.score - runner.score <= 10
    if (ambiguous && best.score < 75) return { match: null, reason: 'ambiguous-match', bestScore: best.score }
    const score = ambiguous ? Math.min(best.score, 69) : best.score
    return { bestScore: score, match: { a: best.a, score, label: confidenceLabel(score), matchedTerms: best.terms, runnerUp: runner && runner.score > 0 ? { topic: runner.a.topic, score: runner.score } : null, ambiguous } }
  }
  const liveAll = scored.filter(s => !stale(s.a, today) && s.score >= 25)
  if (liveAll.length > 1 && liveAll[0].score - liveAll[1].score <= 10) return { match: null, reason: 'ambiguous-match', bestScore: liveAll[0].score }
  const expired = scored.find(s => stale(s.a, today) && s.score >= 25 && validMatch(qt, s))
  if (expired) return { match: null, reason: 'only-expired-answer', bestScore: best?.score || 0, expiredTopic: expired.a.topic }
  const weak = scored.find(x => !stale(x.a, today) && x.score > 0)
  return { match: null, reason: weak ? 'low-confidence' : 'no-approved-answer', bestScore: weak?.score || 0 }
}
export const match = (q: string, bank: Answer[], today = todayIso()) => diagnose(q, bank, today).match

export function applyMatch(qs: Q[], bank: Answer[], today = todayIso()): Q[] {
  return qs.map(q => {
    // Sample answers only ever answer sample questions; real/starter questions
    // only ever draw on the real vault. Sample can never leak into real work.
    const pool = bank.filter(a => !!a.sample === !!q.sample)
    const current = pool.find(a => a.id === q.answerId)
    if (q.status === 'approved' && current && !stale(current, today)) return q
    const d = diagnose(q.text, pool, today)
    if (d.match) return { ...q, status: 'matched' as const, answerId: d.match.a.id, confidence: d.match.score, matchedTerms: d.match.matchedTerms, ambiguous: d.match.ambiguous, gapReason: undefined }
    const reason: GapReason = q.status === 'approved' && q.answerId && !current ? 'answer-removed' : q.status === 'approved' && current && stale(current, today) ? 'answer-expired' : d.reason!
    return { ...q, status: 'gap' as const, answerId: undefined, confidence: 0, matchedTerms: [], ambiguous: false, gapReason: reason }
  })
}
export const gapText = (q: Q) => ({
  'no-approved-answer': 'No approved answer in the bank — a human must write and approve one.',
  'only-expired-answer': 'Only a stale/expired answer matches — it must be re-approved before use.',
  'low-confidence': 'Closest approved answer is too weak a match to use safely.',
  'ambiguous-match': 'Two approved answers match about equally well — a human must pick, so none was auto-filled.',
  'answer-expired': 'The previously approved answer has gone stale — re-approval required.',
  'answer-removed': 'The approved answer was retired from the bank.',
  'marked-by-reviewer': 'Marked as a gap by the reviewer.',
} as Record<GapReason, string>)[q.gapReason || 'no-approved-answer']

// ---------- sample purge, dedupe, provenance ----------
export const hasSample = (s: State) => s.bank.some(a => a.sample) || s.qs.some(q => q.sample)
export const purgeSample = (s: State): State => ({ bank: s.bank.filter(a => !a.sample), qs: s.qs.filter(q => !q.sample) })
export const normalizeQuestion = (t: string) => t.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim()

export function mergeQuestions(state: State, incoming: Q[]): { state: State; added: number; duplicates: number; clearedSample: boolean } {
  const real = incoming.filter(q => !q.sample)
  if (!real.length) return { state, added: 0, duplicates: 0, clearedSample: false }
  const clearedSample = hasSample(state)
  const base = clearedSample ? purgeSample(state) : state
  const seen = new Set(base.qs.map(q => normalizeQuestion(q.text)))
  const fresh: Q[] = []; let duplicates = 0
  for (const q of real) {
    const key = normalizeQuestion(q.text)
    if (!key || seen.has(key)) { duplicates++; continue }
    seen.add(key); fresh.push(q)
  }
  return { state: { bank: base.bank, qs: [...base.qs, ...fresh] }, added: fresh.length, duplicates, clearedSample }
}
export function addAnswerToState(state: State, answer: Answer): { state: State; clearedSample: boolean } {
  if (answer.sample) return { state: { ...state, bank: [answer, ...state.bank] }, clearedSample: false }
  const clearedSample = hasSample(state)
  const base = clearedSample ? purgeSample(state) : state
  return { state: { bank: [answer, ...base.bank], qs: base.qs }, clearedSample }
}
/** Coverage over real questions only. pct is null (unknown) when there are no
 *  real questions — sample-only or empty never reads as 0% or 100%. */
export function coverage(qs: Q[], bank: Answer[], today = todayIso()) {
  const real = qs.filter(q => !q.sample)
  const approved = real.filter(q => {
    const a = bank.find(x => x.id === q.answerId)
    return q.status === 'approved' && !!a && !a.sample && !stale(a, today)
  }).length
  return { realTotal: real.length, approved, sampleExcluded: qs.length - real.length, pct: real.length ? Math.round(approved / real.length * 100) : null as number | null }
}
export const isOverdue = (q: Q, today = todayIso()) => !!q.deadline && isIsoDate(q.deadline) && q.deadline < today && q.status !== 'approved'

// ---------- edit-in-place + version history ----------
export function editAnswer(bank: Answer[], id: string, patch: Partial<Answer>, changedBy: string, changedAt = todayIso()): Answer[] {
  return bank.map(a => {
    if (a.id !== id) return a
    const wordingChanged = (patch.answer !== undefined && patch.answer !== a.answer) || (patch.topic !== undefined && patch.topic !== a.topic)
    const history = wordingChanged
      ? [...(a.history || []), { answer: a.answer, topic: a.topic, evidence: a.evidence, approvedBy: a.approvedBy, changedBy: changedBy || 'unknown', changedAt }]
      : (a.history || [])
    return {
      ...a, ...patch, id: a.id, sample: a.sample, source: a.source, importedAt: a.importedAt, history,
      // Reworded answers need fresh approval dating so the review clock restarts honestly.
      approvedAt: wordingChanged ? changedAt : (patch.approvedAt ?? a.approvedAt),
      evidence: patch.evidence !== undefined ? safeUrl(patch.evidence) : a.evidence,
    }
  })
}
export function editQuestion(qs: Q[], id: string, patch: Partial<Q>): Q[] {
  return qs.map(q => {
    if (q.id !== id) return q
    const textChanged = patch.text !== undefined && normalizeQuestion(patch.text) !== normalizeQuestion(q.text)
    const next = { ...q, ...patch, id: q.id, sample: q.sample, starter: q.starter, source: q.source, importedAt: q.importedAt }
    if (textChanged) Object.assign(next, { status: 'unanswered' as const, answerId: undefined, confidence: 0, matchedTerms: [], ambiguous: false, gapReason: undefined })
    if (next.deadline && !isIsoDate(next.deadline)) next.deadline = undefined
    return next
  })
}

// ---------- import: paste / CSV ----------
function splitCsvLine(l: string): string[] {
  const out: string[] = []; let cur = '', quoted = false
  for (let i = 0; i < l.length; i++) {
    const c = l[i]
    if (c === '"') { if (quoted && l[i + 1] === '"') { cur += '"'; i++ } else quoted = !quoted }
    else if (c === ',' && !quoted) { out.push(cur); cur = '' } else cur += c
  }
  out.push(cur); return out.map(s => s.trim())
}
const QUESTION_START = /^(do|does|did|is|are|was|were|how|what|when|where|which|who|can|could|will|would|please|describe|list|provide)\b/i
export function parseQuestions(text: string, meta: { source?: string; importedAt?: string } = {}): Q[] {
  const seen = new Set<string>(); const out: Q[] = []
  for (const raw of text.split(/\r?\n/)) {
    const l = raw.trim().replace(/^(q\s*)?\d+[.)]\s*/i, ''); if (!l || /^section\s*,\s*question/i.test(l)) continue
    const parts = splitCsvLine(l); const first = parts[0] || ''
    const hasSec = parts.length > 1 && first.length > 0 && first.length < 40 && !first.includes('?') && first.split(/\s+/).length <= 3 && !QUESTION_START.test(first)
    const qtext = (hasSec ? parts.slice(1).join(', ') : l).trim(); const key = normalizeQuestion(qtext)
    if (!qtext || seen.has(key)) continue; seen.add(key)
    out.push({ id: 'q' + Date.now() + '-' + out.length, text: qtext, section: hasSec ? first : 'General', status: 'unanswered', confidence: 0, source: meta.source || 'pasted import', importedAt: meta.importedAt || todayIso() })
  }
  return out
}

// ---------- import/export: XLSX (SheetJS, dynamically loaded by the UI) ----------
const cellText = (v: unknown): string => v === null || v === undefined ? '' : v instanceof Date ? iso(v) : String(v).trim()
export function parseDeadline(v: unknown): string | undefined {
  if (v instanceof Date && !Number.isNaN(v.getTime())) return iso(v)
  if (typeof v === 'number' && v > 20000 && v < 80000) { // Excel serial date
    const d = new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 864e5); return iso(d)
  }
  const s = cellText(v)
  if (isIsoDate(s)) return s
  const m = (s as string).match(/^(\d{4})[/.](\d{1,2})[/.](\d{1,2})$/)
  if (m) { const c = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`; return isIsoDate(c) ? c : undefined }
  return undefined // ambiguous formats (03/04/2027) are unknown, never guessed
}
const HEADER_ALIASES: Record<string, string[]> = {
  question: ['question', 'questions', 'control question', 'question text', 'requirement', 'control requirement', 'sig question', 'caiq question'],
  section: ['section', 'domain', 'category', 'control family', 'family', 'topic', 'area'],
  answer: ['answer', 'response', 'vendor response', 'your answer', 'response / answer'],
  assignee: ['assignee', 'assigned to', 'owner', 'responsible', 'assigned'],
  deadline: ['deadline', 'due date', 'due', 'target date'],
  ref: ['id', 'control id', 'ref', 'reference', 'question id', 'control'],
}
function headerMap(row: unknown[]): Record<string, number> | null {
  const cells = row.map(c => cellText(c).toLowerCase().replace(/\s+/g, ' '))
  const map: Record<string, number> = {}
  for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
    const idx = cells.findIndex(c => aliases.includes(c))
    if (idx >= 0) map[field] = idx
  }
  return map.question !== undefined ? map : null
}
/** Rows (array-of-arrays from a sheet) -> questions. Imported answers are kept
 *  only as unapproved drafts; they never enter the vault or coverage. */
export function rowsToQuestions(rows: unknown[][], meta: { source?: string; importedAt?: string } = {}): Q[] {
  const source = meta.source || 'spreadsheet import'; const importedAt = meta.importedAt || todayIso()
  let headerIdx = -1; let map: Record<string, number> | null = null
  for (let i = 0; i < Math.min(rows.length, 15); i++) { map = headerMap(rows[i] || []); if (map) { headerIdx = i; break } }
  const seen = new Set<string>(); const out: Q[] = []
  const push = (text: string, extra: Partial<Q>) => {
    const clean = text.replace(/^(q\s*)?\d+[.)]\s*/i, '').trim(); const key = normalizeQuestion(clean)
    if (clean.length < 8 || seen.has(key)) return; seen.add(key)
    out.push({ id: 'q' + Date.now() + '-x' + out.length, text: clean, section: 'General', status: 'unanswered', confidence: 0, source, importedAt, ...extra })
  }
  if (map) {
    for (const row of rows.slice(headerIdx + 1)) {
      if (!row) continue
      const draft = map.answer !== undefined ? cellText(row[map.answer]) : ''
      push(cellText(row[map.question]), {
        section: (map.section !== undefined && cellText(row[map.section])) || 'General',
        assignee: map.assignee !== undefined ? cellText(row[map.assignee]) || undefined : undefined,
        deadline: map.deadline !== undefined ? parseDeadline(row[map.deadline]) : undefined,
        ref: map.ref !== undefined ? cellText(row[map.ref]) || undefined : undefined,
        draftAnswer: draft || undefined,
      })
    }
  } else {
    // No recognisable header: longest cell is the question, a short first cell is the section.
    for (const row of rows) {
      if (!row) continue
      const cells = row.map(cellText)
      const longest = cells.reduce((b, c) => c.length > b.length ? c : b, '')
      if (longest.length < 15) continue
      const first = cells[0] || ''
      push(longest, { section: first && first !== longest && first.length < 40 ? first : 'General' })
    }
  }
  return out
}
export function parseXlsxBytes(bytes: ArrayBuffer | Uint8Array, XLSX: typeof XLSXType, meta: { source?: string; importedAt?: string } = {}): Q[] {
  const wb = XLSX.read(bytes, { type: 'array', cellDates: true })
  let best: Q[] = []
  for (const name of wb.SheetNames) {
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: '' }) as unknown[][]
    const qs = rowsToQuestions(rows, meta)
    if (qs.length > best.length) best = qs
  }
  return best
}

// ---------- export ----------
export const safeUrl = (u: string) => {
  const s = String(u || '').trim()
  return /^https?:\/\/[^\s<>"']+$/i.test(s) ? s : ''
}
export const formulaGuard = (s: string) => /^\s*[=+\-@\t\r|]/.test(String(s ?? '')) ? "'" + String(s) : String(s ?? '')
export const csvCell = (s: string) => '"' + formulaGuard(s).replace(/"/g, '""') + '"'

export function exportRows(qs: Q[], bank: Answer[], today = todayIso()): string[][] {
  const rows = [['Data', 'Section', 'Ref', 'Question', 'Answer (approved vault only)', 'Imported draft (unapproved)', 'Evidence', 'Confidence %', 'Confidence', 'Status', 'Approved by', 'Answer review by', 'Assignee', 'Deadline', 'Overdue', 'Source', 'Imported at', 'Matched terms', 'Gap / note']]
  for (const q of qs) {
    const a = bank.find(x => x.id === q.answerId)
    const sampleLeak = !!a && !!a.sample !== !!q.sample
    const usable = !!a && !sampleLeak && !stale(a, today) && q.status !== 'gap'
    const note = q.status === 'gap' ? gapText(q) : sampleLeak ? 'Sample answer withheld from a real question.' : a && stale(a, today) ? 'Answer is stale — withheld until re-approved.' : ''
    rows.push([
      q.sample ? 'SAMPLE' : q.starter ? 'STARTER (answers blank until approved)' : 'Real',
      q.section, q.ref || '', q.text,
      usable ? a!.answer : '', q.draftAnswer || '',
      usable ? safeUrl(a!.evidence) : '',
      usable ? String(q.confidence) : '', usable ? confidenceLabel(q.confidence) : '',
      q.status, usable ? a!.approvedBy : '', usable ? (effectiveExpiry(a!) || 'unknown') : '',
      q.assignee || '', q.deadline || '', isOverdue(q, today) ? 'OVERDUE' : '',
      q.source || 'unknown', q.importedAt || 'unknown',
      (q.matchedTerms || []).join(' '), note,
    ])
  }
  return rows
}
export function exportCsv(qs: Q[], bank: Answer[], today = todayIso()) {
  return exportRows(qs, bank, today).map(r => r.map(csvCell).join(',')).join('\n')
}
export function buildXlsxBytes(qs: Q[], bank: Answer[], XLSX: typeof XLSXType, today = todayIso()): Uint8Array {
  const rows = exportRows(qs, bank, today).map(r => r.map(formulaGuard))
  const ws = XLSX.utils.aoa_to_sheet(rows)
  ws['!cols'] = rows[0].map((h, i) => ({ wch: Math.min(60, Math.max(12, h.length + 2, ...rows.slice(1).map(r => Math.min(60, (r[i] || '').length)))) }))
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, 'Questionnaire')
  return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer)
}
export const uid = () => Math.random().toString(36).slice(2, 9)

// ---------- backup round-trip (sanitised) ----------
export function makeBackup(state: State, exportedAt = todayIso()) {
  return { app: 'QuestDesk', version: APP_VERSION, exportedAt, bank: state.bank, qs: state.qs }
}
const str = (v: unknown) => typeof v === 'string' ? v : ''
export function parseBackup(raw: unknown): State {
  const d = typeof raw === 'string' ? JSON.parse(raw) : raw
  if (!d || typeof d !== 'object' || !Array.isArray((d as any).bank) || !Array.isArray((d as any).qs)) throw new Error('not a QuestDesk backup')
  const bank: Answer[] = (d as any).bank.filter((a: any) => a && typeof a === 'object' && str(a.topic) && str(a.answer)).map((a: any): Answer => ({
    id: str(a.id) || uid(), topic: str(a.topic), question: str(a.question) || str(a.topic), answer: str(a.answer),
    evidence: safeUrl(str(a.evidence)), // javascript:/data: evidence is stripped on restore
    owner: str(a.owner), approvedBy: str(a.approvedBy),
    approvedAt: isIsoDate(a.approvedAt) ? a.approvedAt : '', expiresAt: isIsoDate(a.expiresAt) ? a.expiresAt : '',
    keywords: str(a.keywords), sample: !!a.sample, source: str(a.source) || undefined, importedAt: isIsoDate(a.importedAt) ? a.importedAt : undefined,
    history: Array.isArray(a.history) ? a.history.filter((h: any) => h && typeof h === 'object').map((h: any): AnswerVersion => ({
      answer: str(h.answer), topic: str(h.topic), evidence: safeUrl(str(h.evidence)), approvedBy: str(h.approvedBy),
      changedBy: str(h.changedBy) || 'unknown', changedAt: isIsoDate(h.changedAt) ? h.changedAt : '',
    })) : [],
  }))
  const bankIds = new Set(bank.map(a => a.id))
  const qs: Q[] = (d as any).qs.filter((q: any) => q && typeof q === 'object' && str(q.text)).map((q: any): Q => {
    const status = ['unanswered', 'matched', 'approved', 'gap'].includes(q.status) ? q.status : 'unanswered'
    const answerId = str(q.answerId) && bankIds.has(str(q.answerId)) ? str(q.answerId) : undefined
    return {
      id: str(q.id) || uid(), text: str(q.text), section: str(q.section) || 'General',
      status: (status === 'matched' || status === 'approved') && !answerId ? 'unanswered' : status,
      answerId, confidence: Number.isFinite(q.confidence) ? Math.max(0, Math.min(100, q.confidence)) : 0,
      gapReason: q.gapReason, matchedTerms: Array.isArray(q.matchedTerms) ? q.matchedTerms.map(str) : [],
      ambiguous: !!q.ambiguous, sample: !!q.sample, starter: !!q.starter,
      source: str(q.source) || undefined, importedAt: isIsoDate(q.importedAt) ? q.importedAt : undefined,
      assignee: str(q.assignee) || undefined, deadline: isIsoDate(q.deadline) ? q.deadline : undefined,
      draftAnswer: str(q.draftAnswer) || undefined, ref: str(q.ref) || undefined,
    }
  })
  return { bank, qs }
}
/** Pre-0.3 saves had no sample flag on questions; recognise the shipped sample ids. */
export function migrateLegacy(state: State): State {
  return {
    bank: state.bank.map(a => /^a[1-8]$/.test(a.id) && a.sample === undefined && /example\.com/.test(a.evidence || '') ? { ...a, sample: true } : a),
    qs: state.qs.map(q => /^s[1-8]$/.test(q.id) && q.sample === undefined ? { ...q, sample: true, source: q.source || 'SAMPLE set' } : q),
  }
}

// ---------- starter question sets (framework-style, answers blank) ----------
const CAIQ_STARTER: [string, string][] = [
  ['AIS — Application & Interface Security', 'Are application security requirements defined and tested before production release?'],
  ['AAC — Audit Assurance & Compliance', 'Do you conduct independent audits of your security controls at least annually?'],
  ['BCR — Business Continuity & Resilience', 'Is there a tested business continuity and disaster recovery plan with defined RTO and RPO?'],
  ['CCC — Change Control & Configuration', 'Are production changes subject to documented change control and approval?'],
  ['DCS — Datacenter Security', 'What physical security controls protect the facilities hosting customer data?'],
  ['DSP — Data Security & Privacy', 'How is customer data classified, retained, and securely deleted at end of contract?'],
  ['EKM — Encryption & Key Management', 'How are encryption keys generated, stored, rotated, and revoked?'],
  ['GRM — Governance & Risk', 'Is there a documented information security governance and risk management programme?'],
  ['HRS — Human Resources Security', 'Are background checks and security awareness training required for personnel with data access?'],
  ['IAM — Identity & Access Management', 'Is multi-factor authentication enforced and is access reviewed periodically on a least-privilege basis?'],
  ['IVS — Infrastructure & Virtualization', 'How are networks segmented and hardened against unauthorised access?'],
  ['LOG — Logging & Monitoring', 'Are security logs centrally collected, protected from tampering, and monitored for anomalies?'],
  ['MOS — Mobile Security', 'What controls govern mobile devices accessing customer data?'],
  ['SEF — Security Incident Management', 'Is there a documented incident response plan with customer notification timelines?'],
  ['STA — Supply Chain & Third Party', 'How are subprocessors and third-party suppliers assessed and monitored?'],
  ['TVM — Threat & Vulnerability Management', 'How often are vulnerability scans and penetration tests performed, and how are findings remediated?'],
]
const NIST_STARTER: [string, string][] = [
  ['GV — Govern', 'How does leadership establish and oversee cybersecurity risk management strategy and roles?'],
  ['GV — Govern', 'Are cybersecurity policies reviewed and updated on a defined cycle?'],
  ['ID — Identify', 'Is there a maintained inventory of assets, software, and data flows?'],
  ['ID — Identify', 'How are cybersecurity risks assessed and prioritised across the organisation?'],
  ['PR — Protect', 'How are identities, credentials, and access permissions managed and reviewed?'],
  ['PR — Protect', 'What training is provided so personnel can perform their security responsibilities?'],
  ['PR — Protect', 'How is data protected at rest and in transit, including key management?'],
  ['PR — Protect', 'How are systems configured securely and kept patched against known vulnerabilities?'],
  ['DE — Detect', 'How are networks and systems monitored to detect adverse events?'],
  ['DE — Detect', 'How are detected events analysed to confirm whether they are incidents?'],
  ['RS — Respond', 'What is the incident response process, including containment and customer communication?'],
  ['RS — Respond', 'How are incidents reported to stakeholders and authorities where required?'],
  ['RC — Recover', 'How are systems and data restored after an incident, and how is recovery tested?'],
  ['RC — Recover', 'How are lessons learned from incidents incorporated into controls?'],
]
export function makeStarter(kind: 'caiq' | 'nist', importedAt = todayIso()): Q[] {
  const rows = kind === 'caiq' ? CAIQ_STARTER : NIST_STARTER
  const label = kind === 'caiq' ? 'CAIQ-style starter set (built-in paraphrase, not the official CSA questionnaire)' : 'NIST CSF-style starter set (built-in paraphrase)'
  return rows.map(([section, text], i) => ({
    id: `starter-${kind}-${i + 1}`, text, section: `${kind === 'caiq' ? 'CAIQ' : 'NIST CSF'} starter — ${section}`,
    status: 'unanswered' as const, confidence: 0, starter: true, source: label, importedAt,
  }))
}

// ---------- sample data (labelled, relative dates) ----------
const rel = (base: Date, days: number) => { const d = new Date(base); d.setUTCDate(d.getUTCDate() + days); return iso(d) }
export function makeSampleBank(base = new Date()): Answer[] {
  const A = (id: string, topic: string, question: string, answer: string, evidence: string, owner: string, approvedBy: string, approvedDaysAgo: number, expiresInDays: number, keywords: string): Answer =>
    ({ id, topic, question, answer, evidence, owner, approvedBy, approvedAt: rel(base, -approvedDaysAgo), expiresAt: rel(base, expiresInDays), keywords, sample: true, source: 'SAMPLE vault', importedAt: rel(base, 0), history: [] })
  return [
    A('a1', 'Encryption at rest', 'Is customer data encrypted at rest?', 'Yes. All customer data is encrypted at rest using AES-256 with managed keys, rotated annually.', 'https://example.com/security/encryption-policy', 'Security', 'CISO', 55, 310, 'encryption rest aes256 aes 256 data storage disk keys'),
    A('a2', 'Encryption in transit', 'Is data encrypted in transit?', 'Yes. All traffic uses TLS 1.3 (TLS 1.2 minimum); HSTS is enforced and certificates auto-renew.', 'https://example.com/security/transport-security', 'Platform', 'CISO', 40, 325, 'encryption transit tls https transport certificate network traffic api'),
    A('a3', 'MFA', 'Do you enforce multi-factor authentication?', 'Yes. MFA is enforced for all employee accounts via authenticator app or hardware key; SMS is not permitted.', 'https://example.com/security/access-control', 'IT', 'CISO', 170, 18, 'mfa multi factor authentication 2fa login access employee enforced'),
    A('a4', 'Backups', 'How often are backups taken and tested?', 'Daily encrypted backups retained 35 days; restore drills run quarterly with recorded RTO/RPO.', 'https://example.com/security/backup-policy', 'Platform', 'CTO', 70, 110, 'backup restore recovery retention disaster testing schedule rto rpo'),
    A('a5', 'Incident response', 'Do you have an incident response plan?', 'Yes. A documented IR plan with 24h customer notification for confirmed breaches, tested annually by tabletop exercise.', 'https://example.com/security/ir-plan', 'Security', 'CISO', 115, -21, 'incident response breach notification plan tabletop'),
    A('a6', 'Data residency', 'Where is customer data hosted?', 'Customer data is hosted in the EU (Ireland) region only; no transfers outside the EEA without written consent.', 'https://example.com/legal/dpa', 'Legal', 'DPO', 35, 330, 'data residency hosting region location gdpr transfer customer ireland eea'),
    A('a7', 'Vulnerability management', 'How do you scan for and patch vulnerabilities?', 'Weekly authenticated vulnerability scans; critical patches applied within 7 days, high within 30 days, tracked to closure.', 'https://example.com/security/vuln-management', 'Security', 'CISO', 25, 340, 'vulnerability scan patch remediation cve critical weekly'),
    A('a8', 'Subprocessors', 'Do you use subprocessors?', 'Yes. A current subprocessor list is published with 30 days notice before changes; each is under a DPA.', 'https://example.com/legal/subprocessors', 'Legal', 'DPO', 60, 305, 'subprocessor vendor third party dpa list notice')]
}
export const sampleBank: Answer[] = makeSampleBank()
export const sampleQs: Q[] = [
  { id: 's1', text: 'Is data encrypted at rest with AES-256?', section: 'Encryption', status: 'unanswered', confidence: 0 },
  { id: 's2', text: 'Is customer data encrypted in transit using TLS?', section: 'Encryption', status: 'unanswered', confidence: 0 },
  { id: 's3', text: 'Do employees use multi-factor authentication for access?', section: 'Access', status: 'unanswered', confidence: 0 },
  { id: 's4', text: 'What is your backup and restore testing schedule?', section: 'Resilience', status: 'unanswered', confidence: 0 },
  { id: 's5', text: 'Do you have an incident response plan for breaches?', section: 'Incident Response', status: 'unanswered', confidence: 0 },
  { id: 's6', text: 'Do you hold ISO 27001 certification?', section: 'Compliance', status: 'unanswered', confidence: 0 },
  { id: 's7', text: 'Where is customer data hosted geographically?', section: 'Privacy', status: 'unanswered', confidence: 0 },
  { id: 's8', text: 'How often do you scan for vulnerabilities and patch critical findings?', section: 'Vulnerability Management', status: 'unanswered', confidence: 0 },
].map((q): Q => ({ ...q, status: 'unanswered', sample: true, source: 'SAMPLE set', importedAt: todayIso() }))
