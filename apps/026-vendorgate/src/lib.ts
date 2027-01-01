// VendorGate core: transparent AI-vendor risk gate. Zero LLM calls.
// Unknown NEVER passes: an unknown answer yields INSUFFICIENT EVIDENCE
// (sensitive data) or a condition (public-only) — never a clean APPROVE.
export type Tri = 'yes' | 'no' | 'unknown'
export type Criticality = 'low' | 'medium' | 'high'
export type VerdictStatus = 'APPROVE' | 'APPROVE WITH CONDITIONS' | 'BLOCK' | 'INSUFFICIENT EVIDENCE'
export interface Assessment {
  id: string; vendor: string; product: string; dataClasses: string[];
  training: Tri; retentionDays: number | null; subprocessors: string | null;
  evidenceExpiry: string; dpa: Tri; region: string; exitPlan: Tri;
  humanReview: Tri; criticality: Criticality; evidenceUrl: string;
}
export interface Policy { maxRetentionDays: number; evidenceWarnDays: number }
export const DEFAULT_POLICY: Policy = { maxRetentionDays: 30, evidenceWarnDays: 30 }
export const DATA_CLASSES = ['personal', 'financial', 'health', 'source-code', 'internal', 'public']
export const SENSITIVE = ['personal', 'financial', 'health']
export interface Reason { level: 'block' | 'insufficient' | 'condition' | 'pass'; text: string }
export interface Verdict { status: VerdictStatus; reasons: Reason[] }

export const todayISO = (d = new Date()) => d.toISOString().slice(0, 10)
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5)

export function evaluate(a: Assessment, policy: Policy = DEFAULT_POLICY, today = todayISO()): Verdict {
  const r: Reason[] = []
  const sensitive = a.dataClasses.filter(c => SENSITIVE.includes(c))
  const nonPublic = a.dataClasses.filter(c => c !== 'public')
  if (!a.dataClasses.length) r.push({ level: 'insufficient', text: 'Data classes sent are not recorded — cannot gate what is not declared.' })
  if (a.training === 'yes' && sensitive.length) r.push({ level: 'block', text: `Trains on your data and you send sensitive data (${sensitive.join(', ')}).` })
  else if (a.training === 'yes' && nonPublic.length) r.push({ level: 'condition', text: `Trains on your data (${nonPublic.join(', ')} sent) — get a contractual no-train carve-out or accept in writing.` })
  else if (a.training === 'yes') r.push({ level: 'pass', text: 'Trains on data, but only public data is sent.' })
  else if (a.training === 'unknown' && sensitive.length) r.push({ level: 'insufficient', text: `Training use unknown while sensitive data is sent (${sensitive.join(', ')}) — get the answer in writing.` })
  else if (a.training === 'unknown' && nonPublic.length) r.push({ level: 'insufficient', text: 'Training use unknown — unknown never passes the gate.' })
  else if (a.training === 'unknown') r.push({ level: 'condition', text: 'Training use unknown (public data only) — confirm before sending anything more.' })
  else r.push({ level: 'pass', text: 'No training on your data.' })
  if (a.dpa === 'no' && sensitive.length) r.push({ level: 'block', text: `No DPA signed while sensitive data is sent (${sensitive.join(', ')}).` })
  else if (a.dpa === 'no' && nonPublic.length) r.push({ level: 'condition', text: 'No DPA signed — sign one before go-live.' })
  else if (a.dpa === 'unknown' && sensitive.length) r.push({ level: 'insufficient', text: 'DPA status unknown while sensitive data is sent.' })
  else if (a.dpa === 'unknown' && nonPublic.length) r.push({ level: 'condition', text: 'DPA status unknown — confirm before signing.' })
  else if (a.dpa === 'yes') r.push({ level: 'pass', text: 'DPA signed.' })
  if (!a.evidenceExpiry) r.push({ level: 'insufficient', text: 'No SOC 2 / ISO evidence expiry recorded — evidence currency unknown.' })
  else {
    const d = daysBetween(today, a.evidenceExpiry)
    if (d < 0) r.push(a.criticality === 'high'
      ? { level: 'block', text: `Evidence expired ${-d} day(s) ago (${a.evidenceExpiry}) and criticality is high.` }
      : { level: 'condition', text: `Evidence expired ${-d} day(s) ago (${a.evidenceExpiry}) — obtain current report.` })
    else if (d <= policy.evidenceWarnDays) r.push({ level: 'condition', text: `Evidence expires in ${d} day(s) (${a.evidenceExpiry}) — diary the renewal.` })
    else r.push({ level: 'pass', text: `Evidence current until ${a.evidenceExpiry}.` })
  }
  if (a.retentionDays === null) r.push({ level: 'insufficient', text: 'Retention period unknown — unknown never passes the gate.' })
  else if (a.retentionDays > policy.maxRetentionDays) r.push({ level: 'condition', text: `Retention ${a.retentionDays}d exceeds policy max ${policy.maxRetentionDays}d.` })
  else r.push({ level: 'pass', text: `Retention ${a.retentionDays}d within policy max ${policy.maxRetentionDays}d.` })
  if (!a.subprocessors) r.push({ level: 'condition', text: 'Subprocessors unknown — obtain the subprocessor list.' })
  else r.push({ level: 'pass', text: `Subprocessors declared: ${a.subprocessors}.` })
  if (a.exitPlan === 'no' && a.criticality === 'high') r.push({ level: 'condition', text: 'No exit/export plan at high criticality — lock-in risk.' })
  else if (a.exitPlan === 'no') r.push({ level: 'condition', text: 'No exit/export plan.' })
  else if (a.exitPlan === 'unknown') r.push({ level: 'condition', text: 'Exit/export plan unknown — confirm data export and deletion on exit.' })
  else r.push({ level: 'pass', text: 'Exit/export plan in place.' })
  if (a.humanReview === 'no' && a.criticality === 'high') r.push({ level: 'condition', text: 'No human review at high criticality.' })
  else if (a.humanReview === 'unknown') r.push({ level: 'condition', text: 'Human review unknown.' })
  else if (a.humanReview === 'yes') r.push({ level: 'pass', text: 'Human review in the loop.' })
  if (!a.region || a.region.toLowerCase() === 'unknown') r.push({ level: 'condition', text: 'Data region unknown.' })
  else r.push({ level: 'pass', text: `Data region: ${a.region}.` })
  const status: VerdictStatus = r.some(x => x.level === 'block') ? 'BLOCK'
    : r.some(x => x.level === 'insufficient') ? 'INSUFFICIENT EVIDENCE'
    : r.some(x => x.level === 'condition') ? 'APPROVE WITH CONDITIONS' : 'APPROVE'
  return { status, reasons: r }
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
const validDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s)) && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s
let seq = 0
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
  const evidenceExpiry = String(o.evidenceExpiry ?? '').trim()
  if (evidenceExpiry && !validDate(evidenceExpiry)) return null
  const dcRaw = Array.isArray(o.dataClasses) ? o.dataClasses.join(';') : String(o.dataClasses ?? '')
  const dataClasses = [...new Set(dcRaw.split(/[;|/]/).flatMap(s => s.split(',')).map(s => s.trim().toLowerCase().replace(/[\s_]+/g, '-')).filter(Boolean))]
  if (dataClasses.some(c => !DATA_CLASSES.includes(c))) return null
  const critRaw = String(o.criticality ?? '').trim().toLowerCase()
  if (critRaw && !['low', 'medium', 'high'].includes(critRaw)) return null
  const sub = String(o.subprocessors ?? '').trim().slice(0, 300)
  return {
    id: String(o.id ?? '').trim() || `vg-${Date.now().toString(36)}-${seq++}`,
    vendor, product: String(o.product ?? '').trim().slice(0, 120), dataClasses,
    training, retentionDays, subprocessors: !sub || sub.toLowerCase() === 'unknown' ? null : sub,
    evidenceExpiry, dpa, region: String(o.region ?? '').trim().slice(0, 80),
    exitPlan, humanReview, criticality: (critRaw || 'medium') as Criticality,
    evidenceUrl: String(o.evidenceUrl ?? '').trim().slice(0, 500),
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
export function parseImport(text: string): { rows: Assessment[]; skipped: number } {
  const t = text.trim(); let raw: Record<string, unknown>[] = []
  if (t.startsWith('[') || t.startsWith('{')) {
    const j = JSON.parse(t)
    raw = Array.isArray(j) ? j : (j.assessments || j.vendors || [])
    if (!Array.isArray(raw)) throw new Error('JSON must be an array or {assessments:[...]}')
  } else raw = parseCSV(t)
  const rows: Assessment[] = []; let skipped = 0
  for (const r of raw.slice(0, 5000)) { const n = r && typeof r === 'object' ? normalizeRow(r) : null; if (n) rows.push(n); else skipped++ }
  return { rows, skipped }
}

export const safeUrl = (u: string) => { try { const x = new URL(u); return x.protocol === 'http:' || x.protocol === 'https:' ? x.href : '' } catch { return '' } }
export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))
const mdCell = (s: string) => s.replace(/[|\r\n]+/g, ' ').trim()
export function decisionBriefHtml(rows: Assessment[], policy: Policy, today = todayISO()): string {
  const cards = rows.map(a => {
    const v = evaluate(a, policy, today); const link = safeUrl(a.evidenceUrl)
    return `<section><h2>${escapeHtml(a.vendor)}${a.product ? ' — ' + escapeHtml(a.product) : ''}</h2>
<p><strong>${v.status}</strong> · criticality ${a.criticality} · data: ${escapeHtml(a.dataClasses.join(', ') || 'not recorded')}</p>
<ul>${v.reasons.map(x => `<li>[${x.level.toUpperCase()}] ${escapeHtml(x.text)}</li>`).join('')}</ul>
${link ? `<p>Evidence: <a href="${escapeHtml(link)}" rel="noopener noreferrer">${escapeHtml(link)}</a></p>` : ''}</section>`
  }).join('\n')
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>VendorGate decision brief</title></head><body>
<h1>VendorGate decision brief — ${today}</h1>
<p>Policy: max retention ${policy.maxRetentionDays}d, evidence warning ${policy.evidenceWarnDays}d. Unknown never passes. Zero LLM calls; verdicts computed locally from recorded answers.</p>
${cards || '<p>No vendors assessed.</p>'}</body></html>`
}
export function decisionBriefMd(rows: Assessment[], policy: Policy, today = todayISO()): string {
  const lines = [`# VendorGate decision brief — ${today}`, '',
    `Policy: max retention ${policy.maxRetentionDays}d, evidence warning ${policy.evidenceWarnDays}d. Unknown never passes.`, '']
  for (const a of rows) {
    const v = evaluate(a, policy, today); const link = safeUrl(a.evidenceUrl)
    lines.push(`## ${mdCell(a.vendor)}${a.product ? ' — ' + mdCell(a.product) : ''} — ${v.status}`, '',
      `- Criticality: ${a.criticality}; data: ${mdCell(a.dataClasses.join(', ') || 'not recorded')}`,
      ...v.reasons.map(x => `- [${x.level.toUpperCase()}] ${mdCell(x.text)}`),
      ...(link ? [`- Evidence: ${link}`] : []), '')
  }
  return lines.join('\n')
}
export function toCSV(rows: Assessment[], policy: Policy, today = todayISO()): string {
  const cell = (s: string) => { const v = /^[=+\-@]/.test(s) ? "'" + s : s; return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v }
  const head = 'vendor,product,data_classes,training,retention_days,subprocessors,evidence_expiry,dpa,region,exit_plan,human_review,criticality,evidence_url,verdict'
  return [head, ...rows.map(a => [a.vendor, a.product, a.dataClasses.join(';'), a.training,
    a.retentionDays === null ? 'unknown' : String(a.retentionDays), a.subprocessors ?? 'unknown',
    a.evidenceExpiry, a.dpa, a.region, a.exitPlan, a.humanReview, a.criticality,
    safeUrl(a.evidenceUrl), evaluate(a, policy, today).status].map(cell).join(','))].join('\n')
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
