// VendorGate core: transparent AI-vendor risk gate. Zero LLM calls.
// Unknown NEVER passes: an unknown answer yields INSUFFICIENT EVIDENCE
// (sensitive data) or a condition (public-only) — never a clean APPROVE.
// An invalid/missing evidence date is UNKNOWN, never "current": garbage and
// impossible dates (2027-02-31) must not slip through NaN/rollover arithmetic.
export type Tri = 'yes' | 'no' | 'unknown'
export type Criticality = 'low' | 'medium' | 'high'
export type VerdictStatus = 'APPROVE' | 'APPROVE WITH CONDITIONS' | 'BLOCK' | 'INSUFFICIENT EVIDENCE'
export const VERDICTS: VerdictStatus[] = ['APPROVE', 'APPROVE WITH CONDITIONS', 'BLOCK', 'INSUFFICIENT EVIDENCE']
export interface SignOff { assessedBy: string; date: string; verdict: VerdictStatus }
export interface Assessment {
  id: string; vendor: string; product: string; dataClasses: string[];
  training: Tri; retentionDays: number | null; subprocessors: string | null;
  evidenceExpiry: string; dpa: Tri; region: string; exitPlan: Tri;
  humanReview: Tri; criticality: Criticality; evidenceUrl: string;
  signOff?: SignOff;
}
export interface Policy { maxRetentionDays: number; evidenceWarnDays: number }
export const DEFAULT_POLICY: Policy = { maxRetentionDays: 30, evidenceWarnDays: 30 }
export const DATA_CLASSES = ['personal', 'financial', 'health', 'source-code', 'internal', 'public']
export const SENSITIVE = ['personal', 'financial', 'health']
export interface Reason { level: 'block' | 'insufficient' | 'condition' | 'pass'; text: string }
export interface Verdict { status: VerdictStatus; reasons: Reason[] }

export const todayISO = (d = new Date()) => d.toISOString().slice(0, 10)
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5)
/** Strict YYYY-MM-DD and a real calendar date (2027-02-31 is NOT valid). */
export const isValidDate = (s: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const d = new Date(s + 'T00:00:00Z')
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s
}
const normClass = (c: string) => c.trim().toLowerCase().replace(/[\s_]+/g, '-')
export const unknownDataClasses = (a: Assessment) =>
  [...new Set(a.dataClasses.map(normClass).filter(c => c && !DATA_CLASSES.includes(c)))]

export function evaluate(a: Assessment, policy: Policy = DEFAULT_POLICY, today = todayISO()): Verdict {
  const r: Reason[] = []
  const classes = [...new Set(a.dataClasses.map(normClass).filter(Boolean))]
  const sensitive = classes.filter(c => SENSITIVE.includes(c))
  const unknownCls = classes.filter(c => !DATA_CLASSES.includes(c))
  const nonPublic = classes.filter(c => c !== 'public')
  const onlyPublic = classes.length > 0 && nonPublic.length === 0
  if (!classes.length) r.push({ level: 'insufficient', text: 'Data classes sent are not recorded — cannot gate what is not declared.' })
  if (unknownCls.length) r.push({ level: 'insufficient', text: `Unrecognised data class(es): ${unknownCls.join(', ')} — treated as UNKNOWN, never assumed public or safe. Map to a known class (${DATA_CLASSES.join('/')}) or confirm what is actually sent.` })
  // Training — every yes/unknown gets a reason; empty data classes never
  // reads as "only public data".
  if (a.training === 'yes' && sensitive.length) r.push({ level: 'block', text: `Trains on your data and you send sensitive data (${sensitive.join(', ')}).` })
  else if (a.training === 'yes' && nonPublic.length) r.push({ level: 'condition', text: `Trains on your data (${nonPublic.join(', ')} sent) — get a contractual no-train carve-out or accept in writing.` })
  else if (a.training === 'yes' && onlyPublic) r.push({ level: 'pass', text: 'Trains on data, but only public data is sent.' })
  else if (a.training === 'yes') r.push({ level: 'insufficient', text: 'Trains on your data and the data classes sent are not recorded — cannot claim only public data is sent.' })
  else if (a.training === 'unknown' && sensitive.length) r.push({ level: 'insufficient', text: `Training use unknown while sensitive data is sent (${sensitive.join(', ')}) — get the answer in writing.` })
  else if (a.training === 'unknown' && nonPublic.length) r.push({ level: 'insufficient', text: 'Training use unknown — unknown never passes the gate.' })
  else if (a.training === 'unknown' && onlyPublic) r.push({ level: 'condition', text: 'Training use unknown (public data only) — confirm before sending anything more.' })
  else if (a.training === 'unknown') r.push({ level: 'insufficient', text: 'Training use unknown and data classes are not recorded — unknown never passes the gate.' })
  else r.push({ level: 'pass', text: 'No training on your data.' })
  // DPA — every no/unknown gets a reason.
  if (a.dpa === 'no' && sensitive.length) r.push({ level: 'block', text: `No DPA signed while sensitive data is sent (${sensitive.join(', ')}).` })
  else if (a.dpa === 'no' && nonPublic.length) r.push({ level: 'condition', text: 'No DPA signed — sign one before go-live.' })
  else if (a.dpa === 'no' && onlyPublic) r.push({ level: 'pass', text: 'No DPA signed, but only public data is sent — sign one before sending anything more.' })
  else if (a.dpa === 'no') r.push({ level: 'insufficient', text: 'No DPA signed and data classes are not recorded — cannot tell whether a DPA is required.' })
  else if (a.dpa === 'unknown' && sensitive.length) r.push({ level: 'insufficient', text: 'DPA status unknown while sensitive data is sent.' })
  else if (a.dpa === 'unknown' && nonPublic.length) r.push({ level: 'condition', text: 'DPA status unknown — confirm before signing.' })
  else if (a.dpa === 'unknown' && onlyPublic) r.push({ level: 'condition', text: 'DPA status unknown (public data only) — confirm before sending anything more.' })
  else if (a.dpa === 'unknown') r.push({ level: 'insufficient', text: 'DPA status unknown and data classes are not recorded — unknown never passes the gate.' })
  else r.push({ level: 'pass', text: 'DPA signed.' })
  // Evidence currency — invalid/missing date is UNKNOWN, never current.
  const expiry = (a.evidenceExpiry || '').trim()
  if (!expiry) r.push({ level: 'insufficient', text: 'No SOC 2 / ISO evidence expiry recorded — evidence currency unknown.' })
  else if (!isValidDate(expiry)) r.push({ level: 'insufficient', text: `Evidence expiry "${expiry}" is not a valid date — evidence currency UNKNOWN, never treated as current. Record the real SOC 2 / ISO expiry date.` })
  else {
    const d = daysBetween(today, expiry)
    if (d < 0) r.push(a.criticality === 'high'
      ? { level: 'block', text: `Evidence expired ${-d} day(s) ago (${expiry}) and criticality is high.` }
      : { level: 'condition', text: `Evidence expired ${-d} day(s) ago (${expiry}) — obtain current report.` })
    else if (d <= policy.evidenceWarnDays) r.push({ level: 'condition', text: `Evidence expires in ${d} day(s) (${expiry}) — diary the renewal.` })
    else r.push({ level: 'pass', text: `Evidence current until ${expiry}.` })
  }
  if (a.retentionDays === null || !Number.isFinite(a.retentionDays) || a.retentionDays < 0)
    r.push({ level: 'insufficient', text: 'Retention period unknown — unknown never passes the gate.' })
  else if (a.retentionDays > policy.maxRetentionDays) r.push({ level: 'condition', text: `Retention ${a.retentionDays}d exceeds policy max ${policy.maxRetentionDays}d.` })
  else r.push({ level: 'pass', text: `Retention ${a.retentionDays}d within policy max ${policy.maxRetentionDays}d.` })
  if (!a.subprocessors || a.subprocessors.trim().toLowerCase() === 'unknown') r.push({ level: 'condition', text: 'Subprocessors unknown — obtain the subprocessor list.' })
  else r.push({ level: 'pass', text: `Subprocessors declared: ${a.subprocessors}.` })
  if (a.exitPlan === 'no' && a.criticality === 'high') r.push({ level: 'condition', text: 'No exit/export plan at high criticality — lock-in risk.' })
  else if (a.exitPlan === 'no') r.push({ level: 'condition', text: 'No exit/export plan.' })
  else if (a.exitPlan === 'unknown') r.push({ level: 'condition', text: 'Exit/export plan unknown — confirm data export and deletion on exit.' })
  else r.push({ level: 'pass', text: 'Exit/export plan in place.' })
  if (a.humanReview === 'no' && a.criticality === 'high') r.push({ level: 'condition', text: 'No human review at high criticality.' })
  else if (a.humanReview === 'no') r.push({ level: 'condition', text: 'No human review — add a human check or record why unchecked output is safe here.' })
  else if (a.humanReview === 'unknown') r.push({ level: 'condition', text: 'Human review unknown.' })
  else r.push({ level: 'pass', text: 'Human review in the loop.' })
  if (!a.region || a.region.trim().toLowerCase() === 'unknown') r.push({ level: 'condition', text: 'Data region unknown.' })
  else r.push({ level: 'pass', text: `Data region: ${a.region}.` })
  const status: VerdictStatus = r.some(x => x.level === 'block') ? 'BLOCK'
    : r.some(x => x.level === 'insufficient') ? 'INSUFFICIENT EVIDENCE'
    : r.some(x => x.level === 'condition') ? 'APPROVE WITH CONDITIONS' : 'APPROVE'
  return { status, reasons: r }
}

/** Freeze a sign-off snapshot: who assessed, when, and the verdict then. */
export function signOff(a: Assessment, assessedBy: string, policy: Policy = DEFAULT_POLICY, today = todayISO()): Assessment {
  const by = assessedBy.trim().slice(0, 120)
  if (!by) throw new Error('Assessed-by name is required to sign off.')
  return { ...a, signOff: { assessedBy: by, date: today, verdict: evaluate(a, policy, today).status } }
}
/** Warning when the live verdict no longer matches the frozen sign-off. */
export function signOffDrift(a: Assessment, policy: Policy = DEFAULT_POLICY, today = todayISO()): string | null {
  if (!a.signOff) return null
  const now = evaluate(a, policy, today).status
  return now === a.signOff.verdict ? null
    : `Verdict drift: signed off as ${a.signOff.verdict} by ${a.signOff.assessedBy} on ${a.signOff.date}, now ${now} — re-assess and re-sign before relying on that sign-off.`
}

const ALIASES: Record<string, string> = {
  vendor: 'vendor', company: 'vendor', vendorname: 'vendor', supplier: 'vendor',
  product: 'product', model: 'product', service: 'product', productmodel: 'product', tool: 'product',
  dataclasses: 'dataClasses', dataclass: 'dataClasses', data: 'dataClasses', datasent: 'dataClasses', datatypes: 'dataClasses',
  training: 'training', traininguse: 'training', trainsondata: 'training', trains: 'training', usestraining: 'training',
  retentiondays: 'retentionDays', retention: 'retentionDays', retentionperioddays: 'retentionDays',
  subprocessors: 'subprocessors', subprocessor: 'subprocessors', subvendors: 'subprocessors',
  evidenceexpiry: 'evidenceExpiry', evidenceexpires: 'evidenceExpiry', soc2expiry: 'evidenceExpiry', isoexpiry: 'evidenceExpiry', soc2isoexpiry: 'evidenceExpiry',
  dpa: 'dpa', dpasigned: 'dpa',
  region: 'region', dataregion: 'region', residency: 'region',
  exitplan: 'exitPlan', exit: 'exitPlan', exportplan: 'exitPlan', exitexportplan: 'exitPlan',
  humanreview: 'humanReview', humanintheloop: 'humanReview',
  criticality: 'criticality', critical: 'criticality',
  evidenceurl: 'evidenceUrl', evidencelink: 'evidenceUrl', url: 'evidenceUrl', link: 'evidenceUrl',
  id: 'id',
  signoff: 'signOff', assessedby: 'assessedBy', signoffby: 'assessedBy',
  signoffdate: 'signOffDate', assessedat: 'signOffDate', signedoffdate: 'signOffDate',
  signoffverdict: 'signOffVerdict', signedoffverdict: 'signOffVerdict',
}
const normKey = (k: string) => ALIASES[k.toLowerCase().replace(/[^a-z0-9]/g, '')] || ''
function parseTri(v: unknown): Tri | null {
  if (v === null || v === undefined) return 'unknown'
  const s = String(v).trim().toLowerCase()
  if (['yes', 'y', 'true', 'signed', '1'].includes(s)) return 'yes'
  if (['no', 'n', 'false', 'unsigned', '0'].includes(s)) return 'no'
  if (['', 'unknown', 'n/a', 'na', '?', 'tbc', 'pending'].includes(s)) return 'unknown'
  return null
}
let seq = 0
const newId = () => `vg-${Date.now().toString(36)}-${seq++}`
function parseSignOff(o: Record<string, unknown>): SignOff | undefined {
  const nested = (o.signOff && typeof o.signOff === 'object') ? o.signOff as Record<string, unknown> : {}
  const by = String(nested.assessedBy ?? o.assessedBy ?? '').trim().slice(0, 120)
  const date = String(nested.date ?? o.signOffDate ?? '').trim()
  const verdict = String(nested.verdict ?? o.signOffVerdict ?? '').trim().toUpperCase() as VerdictStatus
  return by && isValidDate(date) && VERDICTS.includes(verdict) ? { assessedBy: by, date, verdict } : undefined
}
export function normalizeRow(raw: Record<string, unknown>): Assessment | null {
  const o: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(raw)) { const n = normKey(k); if (n) o[n] = v }
  const vendor = String(o.vendor ?? '').trim().slice(0, 120)
  if (!vendor) return null
  const training = parseTri(o.training), dpa = parseTri(o.dpa), exitPlan = parseTri(o.exitPlan), humanReview = parseTri(o.humanReview)
  if (!training || !dpa || !exitPlan || !humanReview) return null
  let retentionDays: number | null = null
  const rv = o.retentionDays
  if (rv !== null && rv !== undefined && String(rv).trim() !== '' && String(rv).trim().toLowerCase() !== 'unknown') {
    const n = Number(String(rv).replace(/d(ays)?$/i, '').trim())
    if (!Number.isFinite(n) || n < 0 || n > 36500) return null
    retentionDays = Math.round(n)
  }
  // Invalid evidence date: keep the row and the recorded value; evaluate()
  // treats it as UNKNOWN (never current) so it can be fixed by editing.
  let evidenceExpiry = String(o.evidenceExpiry ?? '').trim().slice(0, 40)
  const dt = evidenceExpiry.match(/^(\d{4}-\d{2}-\d{2})T/)
  if (dt) evidenceExpiry = dt[1]
  // Unrecognised data classes keep the row, flagged unknown by evaluate().
  const dcRaw = Array.isArray(o.dataClasses) ? o.dataClasses.join(';') : String(o.dataClasses ?? '')
  const dataClasses = [...new Set(dcRaw.split(/[;|/]/).flatMap(s => s.split(','))
    .map(s => normClass(s).slice(0, 60)).filter(Boolean))].slice(0, 20)
  const critRaw = String(o.criticality ?? '').trim().toLowerCase()
  if (critRaw && !['low', 'medium', 'high'].includes(critRaw)) return null
  const sub = String(o.subprocessors ?? '').trim().slice(0, 300)
  const so = parseSignOff(o)
  return {
    id: String(o.id ?? '').trim().slice(0, 120) || newId(),
    vendor, product: String(o.product ?? '').trim().slice(0, 120), dataClasses,
    training, retentionDays, subprocessors: !sub || sub.toLowerCase() === 'unknown' ? null : sub,
    evidenceExpiry, dpa, region: String(o.region ?? '').trim().slice(0, 80),
    exitPlan, humanReview, criticality: (critRaw || 'medium') as Criticality,
    evidenceUrl: safeUrl(String(o.evidenceUrl ?? '').trim().slice(0, 500)),
    ...(so ? { signOff: so } : {}),
  }
}
export function parseCSV(text: string): Record<string, string>[] {
  const rows: string[][] = []; let row: string[] = [], cell = '', q = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++ } else q = false } else cell += c }
    else if (c === '"') q = true
    else if (c === ',') { row.push(cell); cell = '' }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some(x => x.trim())) rows.push(row); row = [] }
    else cell += c
  }
  row.push(cell); if (row.some(x => x.trim())) rows.push(row)
  if (rows.length < 2) return []
  const head = rows[0].map(h => h.trim())
  return rows.slice(1).map(r => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])))
}
export interface ImportResult { rows: Assessment[]; skipped: number; policy?: Policy; isSample?: boolean; backup?: boolean }
const sanePolicy = (p: unknown): Policy | undefined => {
  if (!p || typeof p !== 'object') return undefined
  const o = p as Record<string, unknown>
  const max = Number(o.maxRetentionDays), warn = Number(o.evidenceWarnDays)
  return Number.isFinite(max) && max >= 0 && Number.isFinite(warn) && warn >= 0
    ? { maxRetentionDays: Math.round(max), evidenceWarnDays: Math.round(warn) } : undefined
}
export function parseImport(text: string): ImportResult {
  const t = text.trim(); let raw: Record<string, unknown>[] = []
  let policy: Policy | undefined, isSample: boolean | undefined, backup = false
  if (t.startsWith('[') || t.startsWith('{')) {
    const j = JSON.parse(t)
    if (Array.isArray(j)) raw = j
    else {
      raw = j.rows || j.assessments || j.vendors || []
      backup = j.app === 'vendorgate-backup' || (Array.isArray(j.rows) && !!j.policy)
      if (backup) { policy = sanePolicy(j.policy); isSample = j.isSample === true }
    }
    if (!Array.isArray(raw)) throw new Error('JSON must be an array or {assessments:[...]}')
  } else raw = parseCSV(t)
  const rows: Assessment[] = []; let skipped = 0
  for (const r of raw.slice(0, 5000)) { const n = r && typeof r === 'object' ? normalizeRow(r) : null; if (n) rows.push(n); else skipped++ }
  return { rows, skipped, ...(policy ? { policy } : {}), ...(isSample !== undefined ? { isSample } : {}), ...(backup ? { backup } : {}) }
}
/** Full backup: rows (incl. sign-offs) + policy + sample flag. Restores via parseImport. */
export function makeBackup(rows: Assessment[], policy: Policy, isSample: boolean, today = todayISO()): string {
  return JSON.stringify({ app: 'vendorgate-backup', version: '0.2.0', exportedAt: today, isSample, policy, rows }, null, 2)
}

const naturalKey = (a: Assessment) => `${a.vendor.trim().toLowerCase()}|${a.product.trim().toLowerCase()}`
/**
 * Re-import dedupe/upsert: same vendor+product updates in place (stable id,
 * existing sign-off kept unless the import carries one) instead of
 * double-counting. Duplicate ids for different vendors are re-issued, so a
 * verdict Map / Remove can never hit two rows at once.
 */
export function upsertRows(existing: Assessment[], incoming: Assessment[]): { rows: Assessment[]; added: number; updated: number } {
  const rows = [...existing]; let added = 0, updated = 0
  for (const inc of incoming) {
    const idx = rows.findIndex(x => naturalKey(x) === naturalKey(inc))
    if (idx >= 0) {
      rows[idx] = { ...inc, id: rows[idx].id, ...(inc.signOff ? {} : rows[idx].signOff ? { signOff: rows[idx].signOff } : {}) }
      updated++
    } else {
      let id = inc.id || newId()
      while (rows.some(x => x.id === id)) id = `${inc.id}-${++seq}`
      rows.push({ ...inc, id }); added++
    }
  }
  return { rows, added, updated }
}
/** Repair duplicate/blank ids (e.g. from older stored data) without dropping rows. */
export function ensureUniqueIds(rows: Assessment[]): Assessment[] {
  const seen = new Set<string>()
  return rows.map(a => {
    let id = a.id || newId()
    while (seen.has(id)) id = `${a.id || 'vg'}-${++seq}`
    seen.add(id)
    return id === a.id ? a : { ...a, id }
  })
}

export const safeUrl = (u: string) => { try { const x = new URL(u); return x.protocol === 'http:' || x.protocol === 'https:' ? x.href : '' } catch { return '' } }
export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))
const mdCell = (s: string) => s.replace(/[|\r\n]+/g, ' ').trim()
const signOffLine = (a: Assessment, policy: Policy, today: string) => a.signOff
  ? `Signed off by ${a.signOff.assessedBy} on ${a.signOff.date} — verdict then: ${a.signOff.verdict}.` +
    (signOffDrift(a, policy, today) ? ` ⚠ ${signOffDrift(a, policy, today)}` : '')
  : ''
export function decisionBriefHtml(rows: Assessment[], policy: Policy, today = todayISO(), isSample = false): string {
  const cards = rows.map(a => {
    const v = evaluate(a, policy, today); const link = safeUrl(a.evidenceUrl); const so = signOffLine(a, policy, today)
    return `<section><h2>${escapeHtml(a.vendor)}${a.product ? ' — ' + escapeHtml(a.product) : ''}</h2>
<p><strong>${v.status}</strong> · criticality ${a.criticality} · data: ${escapeHtml(a.dataClasses.join(', ') || 'not recorded')}</p>
<ul>${v.reasons.map(x => `<li>[${x.level.toUpperCase()}] ${escapeHtml(x.text)}</li>`).join('')}</ul>
${so ? `<p>${escapeHtml(so)}</p>` : ''}
${link ? `<p>Evidence: <a href="${escapeHtml(link)}" rel="noopener noreferrer">${escapeHtml(link)}</a></p>` : ''}</section>`
  }).join('\n')
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>VendorGate decision brief</title></head><body>
<h1>VendorGate decision brief — ${today}</h1>
${isSample ? '<p><strong>SAMPLE DATA — demonstration vendors only, not real assessments.</strong></p>' : ''}
<p>Policy: max retention ${policy.maxRetentionDays}d, evidence warning ${policy.evidenceWarnDays}d. Unknown never passes. Zero LLM calls; verdicts computed locally from recorded answers.</p>
${cards || '<p>No vendors assessed.</p>'}</body></html>`
}
export function decisionBriefMd(rows: Assessment[], policy: Policy, today = todayISO(), isSample = false): string {
  const lines = [`# VendorGate decision brief — ${today}`, '',
    ...(isSample ? ['**SAMPLE DATA — demonstration vendors only, not real assessments.**', ''] : []),
    `Policy: max retention ${policy.maxRetentionDays}d, evidence warning ${policy.evidenceWarnDays}d. Unknown never passes.`, '']
  for (const a of rows) {
    const v = evaluate(a, policy, today); const link = safeUrl(a.evidenceUrl); const so = signOffLine(a, policy, today)
    lines.push(`## ${mdCell(a.vendor)}${a.product ? ' — ' + mdCell(a.product) : ''} — ${v.status}`, '',
      `- Criticality: ${a.criticality}; data: ${mdCell(a.dataClasses.join(', ') || 'not recorded')}`,
      ...v.reasons.map(x => `- [${x.level.toUpperCase()}] ${mdCell(x.text)}`),
      ...(so ? [`- ${mdCell(so)}`] : []),
      ...(link ? [`- Evidence: ${link}`] : []), '')
  }
  return lines.join('\n')
}
export function toCSV(rows: Assessment[], policy: Policy, today = todayISO(), isSample = false): string {
  const cell = (s: string) => { const v = /^[=+\-@]/.test(s) ? "'" + s : s; return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v }
  const head = 'vendor,product,data_classes,training,retention_days,subprocessors,evidence_expiry,dpa,region,exit_plan,human_review,criticality,evidence_url,verdict,assessed_by,signoff_date,signoff_verdict,is_sample'
  return [head, ...rows.map(a => [a.vendor, a.product, a.dataClasses.join(';'), a.training,
    a.retentionDays === null ? 'unknown' : String(a.retentionDays), a.subprocessors ?? 'unknown',
    a.evidenceExpiry, a.dpa, a.region, a.exitPlan, a.humanReview, a.criticality,
    safeUrl(a.evidenceUrl), evaluate(a, policy, today).status,
    a.signOff?.assessedBy ?? '', a.signOff?.date ?? '', a.signOff?.verdict ?? '',
    isSample ? 'yes' : 'no'].map(cell).join(','))].join('\n')
}
/** Evidence-expiry reminders (.ics). Only real dates become events. */
export function evidenceIcs(rows: Assessment[], today = todayISO(), isSample = false): string {
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/[;,\r\n]+/g, m => m[0] === '\n' || m[0] === '\r' ? '\\n' : '\\' + m)
  const events = rows.filter(a => isValidDate((a.evidenceExpiry || '').trim())).map(a => [
    'BEGIN:VEVENT',
    `UID:${a.id}@vendorgate`,
    `DTSTAMP:${today.replace(/-/g, '')}T000000Z`,
    `DTSTART;VALUE=DATE:${a.evidenceExpiry.replace(/-/g, '')}`,
    `SUMMARY:${esc(`${isSample ? 'SAMPLE — ' : ''}VendorGate evidence expiry: ${a.vendor}${a.product ? ' — ' + a.product : ''}`)}`,
    `DESCRIPTION:${esc('SOC 2 / ISO evidence expires today — obtain the current report and re-assess in VendorGate.')}`,
    'END:VEVENT',
  ].join('\r\n'))
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//VendorGate//Evidence Expiry//EN', ...events, 'END:VCALENDAR'].join('\r\n') + '\r\n'
}

const rel = (days: number) => { const d = new Date(); d.setDate(d.getDate() + days); return todayISO(d) }
export function sample(): Assessment[] {
  const base = { product: '', region: 'EU', evidenceUrl: '' }
  return [
    { ...base, id: 'sample-1', vendor: 'SAMPLE — Aurora Support AI', product: 'Support copilot', dataClasses: ['personal', 'internal'], training: 'no', retentionDays: 14, subprocessors: 'Cloud host (EU)', evidenceExpiry: rel(200), dpa: 'yes', exitPlan: 'yes', humanReview: 'yes', criticality: 'medium' },
    { ...base, id: 'sample-2', vendor: 'SAMPLE — Nimbus Docs', product: 'Doc summariser', dataClasses: ['internal', 'source-code'], training: 'no', retentionDays: 90, subprocessors: 'Vector DB (US)', evidenceExpiry: rel(20), dpa: 'yes', exitPlan: 'unknown', humanReview: 'yes', criticality: 'medium' },
    { ...base, id: 'sample-3', vendor: 'SAMPLE — Kraken Analytics', product: 'Churn model', dataClasses: ['personal', 'financial'], training: 'yes', retentionDays: 365, subprocessors: null, evidenceExpiry: rel(-10), dpa: 'no', region: 'US', exitPlan: 'no', humanReview: 'no', criticality: 'high' },
    { ...base, id: 'sample-4', vendor: 'SAMPLE — MysteryML', product: 'Triage model', dataClasses: ['health'], training: 'unknown', retentionDays: null, subprocessors: null, evidenceExpiry: '', dpa: 'unknown', region: '', exitPlan: 'unknown', humanReview: 'unknown', criticality: 'high' },
  ]
}
