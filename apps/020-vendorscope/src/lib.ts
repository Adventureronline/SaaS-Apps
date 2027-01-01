// VendorScope core logic (v0.2.0).
//
// Scoring weights (transparent, every deduction listed in `reasons`):
//   evidence expired -20 each · expires <=30d -8 each · none on file -25
//   review overdue -15 · due <=30d -5
//   questionnaire incomplete up to -20 (proportional) · explicitly not sent -10
//   DMARC genuinely missing -12 · p=none -6 · p=quarantine -2 · p=reject 0
//   SPF genuinely missing -6
//   security.txt genuinely missing (HTTP 404) -3 · expired Expires field -3
//   certificate: all CT certs expired -8 · latest expires <=30d -4 · none in CT log -4
//   RDAP: domain <90 days old -6 · registration expires <=30d -6 / expired -10
//   no internal owner -8 · >10 subprocessors -5
//   contract ended (still in register) -10 · ends <=30d -4
//   high exposure (critical/high criticality + sensitive data access) with any
//     open gap above -5 (the same gap matters more for such a vendor)
//   open incident: critical -8 / high -5 / medium -2 each, capped at -15 total
// UNKNOWN inputs (never checked, lookup failed, NXDOMAIN, CORS-blocked, blank
// dates) are listed in `unknowns` and NEVER deduct — unknown is not missing.

export type Criticality = 'critical' | 'high' | 'medium' | 'low' | 'unknown'
export type SignalStatus = 'present' | 'missing' | 'unknown'
export interface Signal {
  status: SignalStatus
  detail: string
  source: string
  checkedAt: string
  expires?: string
  registered?: string
  ageDays?: number
}
export interface LiveSignals { dmarc: Signal; spf: Signal; rdap: Signal; cert: Signal; securityTxt: Signal }
export interface Incident {
  id: string; date: string; title: string
  severity: 'critical' | 'high' | 'medium' | 'low'
  status: 'open' | 'resolved'; notes?: string; url?: string
}
export interface Vendor {
  id: string; name: string; domain: string; website?: string; category: string; owner: string
  criticality: Criticality; dataAccess: string; contractEnd: string; reviewDue: string
  evidence: { type: string; expiry: string }[]; subprocessors: string[]
  questionnaire: { total: number; answered: number; status?: 'unknown' | 'not-sent' | 'sent' | 'complete' }
  dmarc?: string; spf?: boolean | null; checkedAt?: string; signals?: LiveSignals
  incidents: Incident[]; sample?: boolean
}

export const uid = () => Math.random().toString(36).slice(2, 10)
const DAY = 864e5
export const isDate = (d?: string) => !!d && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d + 'T00:00:00Z'))
export const days = (d: string, now = new Date()) =>
  isDate(d) ? Math.ceil((new Date(d + 'T00:00:00Z').getTime() - now.getTime()) / DAY) : NaN

/** Only http/https links are ever rendered or exported; javascript:/data: etc. are rejected. */
export function sanitizeUrl(u?: string): string {
  if (!u) return ''
  try {
    const url = new URL(u.trim())
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : ''
  } catch { return '' }
}

/**
 * Validate a bare domain for live lookups. Rejects schemes, paths, ports,
 * credentials and injection characters. Internationalised names are converted
 * to punycode (xn--…) via the URL parser and the conversion is reported.
 */
export function validateDomain(input: string): { ok: boolean; domain: string; error?: string; punycode?: boolean } {
  const raw = (input || '').trim().toLowerCase().replace(/\.$/, '')
  if (!raw) return { ok: false, domain: '', error: 'domain is empty' }
  if (/[\s/:@?#[\]\\_!*'();&=+$,<>"]/.test(raw))
    return { ok: false, domain: '', error: 'enter a bare domain like example.com — no scheme, path, port or spaces' }
  let domain = raw
  let punycode = false
  if (/[^\x00-\x7f]/.test(raw)) {
    try { domain = new URL('https://' + raw).hostname; punycode = domain !== raw }
    catch { return { ok: false, domain: '', error: 'invalid internationalised domain' } }
  }
  if (domain.length > 253) return { ok: false, domain: '', error: 'domain too long' }
  const labels = domain.split('.')
  if (labels.length < 2) return { ok: false, domain: '', error: 'domain needs a dot and a TLD, e.g. example.com' }
  for (const l of labels) {
    if (!l || l.length > 63 || !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(l))
      return { ok: false, domain: '', error: `invalid label "${l}"` }
  }
  const tld = labels[labels.length - 1]
  if (!/^([a-z]{2,}|xn--[a-z0-9-]+)$/.test(tld)) return { ok: false, domain: '', error: 'invalid TLD' }
  return { ok: true, domain, punycode }
}

const SENSITIVE = /payment|card|pii|personal|customer|source code|health|medical|financial|bank|credential|password|production|employee|identity/i

export function score(v: Vendor, now = new Date()) {
  let s = 100
  const reasons: string[] = []
  const unknowns: string[] = []
  let openGap = false
  const deduct = (n: number, why: string) => { s -= n; reasons.push(`${why} -${n}`); openGap = true }

  for (const e of v.evidence || []) {
    if (!isDate(e.expiry)) { unknowns.push(`${e.type || 'evidence'} expiry date unknown`); continue }
    const d = days(e.expiry, now)
    if (d < 0) deduct(20, `${e.type} expired ${-d}d ago`)
    else if (d <= 30) deduct(8, `${e.type} expires in ${d}d`)
  }
  if (!v.evidence?.length) deduct(25, 'No security evidence on file')

  if (!isDate(v.reviewDue)) unknowns.push('review due date unknown')
  else {
    const rd = days(v.reviewDue, now)
    if (rd < 0) deduct(15, `Review overdue ${-rd}d`)
    else if (rd <= 30) deduct(5, `Review due in ${rd}d`)
  }

  const q = v.questionnaire || { total: 0, answered: 0 }
  if (q.total > 0) {
    const pct = Math.min(1, Math.max(0, q.answered / q.total))
    if (pct < 1) deduct(Math.round((1 - pct) * 20), `Questionnaire ${q.answered}/${q.total}`)
  } else if (q.status === 'not-sent') deduct(10, 'Questionnaire not sent')
  else unknowns.push('questionnaire status unknown')

  if (!v.dmarc || v.dmarc === 'unknown') unknowns.push('DMARC unknown (not checked or lookup failed)')
  else if (v.dmarc === 'missing') deduct(12, 'DMARC missing (live check)')
  else if (v.dmarc === 'none') deduct(6, 'DMARC p=none, not enforced')
  else if (v.dmarc === 'quarantine') deduct(2, 'DMARC quarantine')

  if (v.spf === false) deduct(6, 'SPF missing (live check)')
  else if (v.spf !== true) unknowns.push('SPF unknown (not checked or lookup failed)')

  const sig = v.signals
  if (!sig) unknowns.push('RDAP / certificate / security.txt not checked yet')
  else {
    if (sig.rdap.status === 'unknown') unknowns.push('domain registration (RDAP) unknown')
    else {
      if (sig.rdap.ageDays !== undefined && sig.rdap.ageDays < 90)
        deduct(6, `Domain registered only ${sig.rdap.ageDays}d ago`)
      if (sig.rdap.expires && isDate(sig.rdap.expires.slice(0, 10))) {
        const d = days(sig.rdap.expires.slice(0, 10), now)
        if (d < 0) deduct(10, 'Domain registration expired')
        else if (d <= 30) deduct(6, `Domain registration expires in ${d}d`)
      }
    }
    if (sig.cert.status === 'unknown') unknowns.push('certificate expiry unknown')
    else if (sig.cert.status === 'missing') deduct(4, 'No certificate found in CT log')
    else if (sig.cert.expires && isDate(sig.cert.expires.slice(0, 10))) {
      const d = days(sig.cert.expires.slice(0, 10), now)
      if (d < 0) deduct(8, 'Latest CT certificate expired')
      else if (d <= 30) deduct(4, `Certificate expires in ${d}d`)
    }
    if (sig.securityTxt.status === 'unknown') unknowns.push('security.txt unknown (fetch blocked or failed)')
    else if (sig.securityTxt.status === 'missing') deduct(3, 'security.txt missing')
    else if (sig.securityTxt.expires && isDate(sig.securityTxt.expires.slice(0, 10)) && days(sig.securityTxt.expires.slice(0, 10), now) < 0)
      deduct(3, 'security.txt Expires date has passed')
  }

  if (!v.owner) deduct(8, 'No internal owner')
  if ((v.subprocessors || []).length > 10) deduct(5, `${v.subprocessors.length} subprocessors`)

  if (!isDate(v.contractEnd)) unknowns.push('contract end date unknown')
  else {
    const cd = days(v.contractEnd, now)
    if (cd < 0) deduct(10, `Contract ended ${-cd}d ago, still in register`)
    else if (cd <= 30) deduct(4, `Contract ends in ${cd}d`)
  }

  if (!v.criticality || v.criticality === 'unknown') unknowns.push('criticality unknown')
  if (!v.dataAccess) unknowns.push('data access unknown')
  if (openGap && (v.criticality === 'critical' || v.criticality === 'high') && SENSITIVE.test(v.dataAccess || '')) {
    s -= 5
    reasons.push(`High exposure (${v.criticality} + ${v.dataAccess}) with open gaps -5`)
  }

  let incidentPen = 0
  for (const i of v.incidents || []) {
    if (!isDate(i.date)) unknowns.push(`incident "${i.title}" date unknown`)
    if (i.status === 'open') incidentPen += i.severity === 'critical' ? 8 : i.severity === 'high' ? 5 : i.severity === 'medium' ? 2 : 0
  }
  if (incidentPen > 0) {
    const pen = Math.min(15, incidentPen)
    s -= pen
    reasons.push(`Open incidents -${pen}`)
  }

  s = Math.max(0, Math.min(100, s))
  return { score: s, band: s >= 80 ? 'Trusted' : s >= 60 ? 'Watch' : s >= 40 ? 'At risk' : 'Critical', reasons, unknowns }
}

// ---------- Live signals ----------

export function parseDmarc(txt: string[]) {
  const r = txt.find((t) => /v=DMARC1/i.test(t))
  if (!r) return 'missing'
  const m = r.match(/p\s*=\s*(none|quarantine|reject)/i)
  return m ? m[1].toLowerCase() : 'missing'
}

/**
 * Interpret one Cloudflare DoH JSON payload. Status 3 = NXDOMAIN and any other
 * non-zero Status (SERVFAIL etc.) mean UNKNOWN — never "missing". Only
 * Status 0 with no matching record is genuinely missing.
 */
export function interpretDoh(j: any, kind: 'dmarc' | 'spf'): { status: SignalStatus; value: string | boolean | null; detail: string } {
  const status = j?.Status
  if (status !== 0)
    return { status: 'unknown', value: kind === 'dmarc' ? 'unknown' : null, detail: status === 3 ? 'NXDOMAIN — domain does not resolve, result unknown' : `DNS status ${status ?? 'unreadable'} — result unknown` }
  const txt: string[] = (j.Answer || []).map((a: any) => String(a.data).replace(/^"|"$/g, '').replace(/"\s*"/g, ''))
  if (kind === 'dmarc') {
    const v = parseDmarc(txt)
    return { status: v === 'missing' ? 'missing' : 'present', value: v, detail: v === 'missing' ? 'no DMARC record (DNS answered, none present)' : `DMARC p=${v}` }
  }
  const present = txt.some((t) => /v=spf1/i.test(t))
  return { status: present ? 'present' : 'missing', value: present, detail: present ? 'SPF record present' : 'no SPF record (DNS answered, none present)' }
}

export function parseRdap(j: any, now = new Date()): Partial<Signal> {
  const events: any[] = j?.events || []
  const reg = events.find((e) => e.eventAction === 'registration')?.eventDate
  const exp = events.find((e) => e.eventAction === 'expiration')?.eventDate
  if (!reg && !exp) return { status: 'unknown', detail: 'RDAP answered without registration/expiration dates' }
  const ageDays = reg ? Math.floor((now.getTime() - new Date(reg).getTime()) / DAY) : undefined
  return {
    status: 'present',
    detail: `registered ${reg ? reg.slice(0, 10) : '?'}${ageDays !== undefined ? ` (${ageDays}d old)` : ''}, expires ${exp ? exp.slice(0, 10) : '?'}`,
    registered: reg, expires: exp, ageDays,
  }
}

export function parseCertSpotter(list: any): Partial<Signal> {
  if (!Array.isArray(list)) return { status: 'unknown', detail: 'CT log response unreadable' }
  if (!list.length) return { status: 'missing', detail: 'no certificate for this domain in the CT log' }
  const sorted = [...list].filter((c) => c?.not_after).sort((a, b) => String(b.not_after).localeCompare(String(a.not_after)))
  if (!sorted.length) return { status: 'unknown', detail: 'CT entries had no expiry dates' }
  const latest = sorted[0]
  return {
    status: 'present',
    detail: `latest certificate expires ${String(latest.not_after).slice(0, 10)}${latest.issuer?.name ? ` (${latest.issuer.name})` : ''}`,
    expires: String(latest.not_after),
  }
}

export function parseSecurityTxt(text: string): Partial<Signal> {
  const contact = /^contact\s*:/im.test(text)
  const exp = text.match(/^expires\s*:\s*(\S+)/im)?.[1]
  if (!contact && !exp) return { status: 'unknown', detail: 'response had no security.txt Contact/Expires fields (may be a fallback page)' }
  return { status: 'present', detail: `security.txt present${exp ? `, Expires ${exp.slice(0, 10)}` : ', no Expires field'}`, expires: exp }
}

type FetchFn = (url: string, init?: any) => Promise<any>

/**
 * Live-check one domain: DMARC/SPF (Cloudflare DoH), RDAP age/expiry
 * (rdap.org bootstrap), certificate expiry (CertSpotter CT log) and
 * security.txt. Every signal carries source + checked-at. Any failure —
 * NXDOMAIN, HTTP error, CORS block, timeout — is `unknown`, never `missing`.
 * Only a successful answer proving absence counts as missing.
 */
export async function liveCheck(domainInput: string, fetchFn: FetchFn = fetch, now = new Date()) {
  const checkedAt = now.toISOString()
  const v = validateDomain(domainInput)
  if (!v.ok) throw new Error(v.error)
  const domain = v.domain
  const unknown = (source: string, detail: string): Signal => ({ status: 'unknown', detail, source, checkedAt })

  const doh = async (name: string, kind: 'dmarc' | 'spf'): Promise<Signal> => {
    const source = 'Cloudflare DNS-over-HTTPS'
    try {
      const r = await fetchFn(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=TXT`, { headers: { accept: 'application/dns-json' } })
      if (!r.ok) return unknown(source, `DoH HTTP ${r.status} — result unknown`)
      const res = interpretDoh(await r.json(), kind)
      return { status: res.status, detail: res.detail, source, checkedAt }
    } catch (e: any) {
      return unknown(source, `lookup failed (${e?.message || 'network'}) — result unknown`)
    }
  }

  const rdap = async (): Promise<Signal> => {
    const source = 'rdap.org (RDAP bootstrap)'
    try {
      const r = await fetchFn(`https://rdap.org/domain/${encodeURIComponent(domain)}`, { headers: { accept: 'application/rdap+json' }, redirect: 'follow' })
      if (r.status === 404) return unknown(source, 'RDAP returned not-found (unregistered, or no RDAP service for this TLD) — unknown')
      if (!r.ok) return unknown(source, `RDAP HTTP ${r.status} — result unknown`)
      return { ...unknown(source, ''), ...parseRdap(await r.json(), now), source, checkedAt } as Signal
    } catch (e: any) {
      return unknown(source, `RDAP fetch failed (${e?.message || 'network/CORS'}) — result unknown`)
    }
  }

  const cert = async (): Promise<Signal> => {
    const source = 'CertSpotter CT log'
    try {
      const r = await fetchFn(`https://api.certspotter.com/v1/issuances?domain=${encodeURIComponent(domain)}&include_subdomains=false&expand=dns_names&expand=issuer`)
      if (!r.ok) return unknown(source, `CT log HTTP ${r.status} — result unknown`)
      return { ...unknown(source, ''), ...parseCertSpotter(await r.json()), source, checkedAt } as Signal
    } catch (e: any) {
      return unknown(source, `CT log fetch failed (${e?.message || 'network/CORS'}) — result unknown`)
    }
  }

  const securityTxt = async (): Promise<Signal> => {
    const source = `https://${domain}/.well-known/security.txt`
    try {
      const r = await fetchFn(source, { redirect: 'follow' })
      if (r.status === 404 || r.status === 410) return { status: 'missing', detail: `HTTP ${r.status} — no security.txt`, source, checkedAt }
      if (!r.ok) return unknown(source, `HTTP ${r.status} — result unknown`)
      return { ...unknown(source, ''), ...parseSecurityTxt(await r.text()), source, checkedAt } as Signal
    } catch (e: any) {
      return unknown(source, `fetch blocked/failed (${e?.message || 'CORS/network'}) — result unknown, not missing`)
    }
  }

  const [dmarcSig, spfSig, rdapSig, certSig, secSig] = await Promise.all([
    doh('_dmarc.' + domain, 'dmarc'), doh(domain, 'spf'), rdap(), cert(), securityTxt(),
  ])
  const dmarc = dmarcSig.status === 'unknown' ? 'unknown' : dmarcSig.status === 'missing' ? 'missing' : (dmarcSig.detail.match(/p=(\w+)/)?.[1] || 'unknown')
  const spf: boolean | null = spfSig.status === 'unknown' ? null : spfSig.status === 'present'
  return {
    domain, dmarc, spf, checkedAt,
    signals: { dmarc: dmarcSig, spf: spfSig, rdap: rdapSig, cert: certSig, securityTxt: secSig } as LiveSignals,
  }
}

// ---------- CSV (RFC 4180) ----------

/** Parse CSV text into rows: quoted commas, "" escapes, newlines inside quotes, CRLF, BOM. */
export function parseCsvRows(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, '')
  const rows: string[][] = []
  let row: string[] = [], field = '', inQuotes = false
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (inQuotes) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i++ } else inQuotes = false
      } else field += c
    } else if (c === '"' && field === '') inQuotes = true
    else if (c === ',') { row.push(field); field = '' }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++
      row.push(field); field = ''
      if (row.some((x) => x.trim() !== '')) rows.push(row)
      row = []
    } else field += c
  }
  row.push(field)
  if (row.some((x) => x.trim() !== '')) rows.push(row)
  return rows
}

export const guard = (s: string) => (/^[=+\-@\t\r]/.test(s) ? "'" + s : s)
const unguard = (s: string) => (/^'[=+\-@]/.test(s) ? s.slice(1) : s)
export const csvField = (s: string) => {
  const g = guard(String(s ?? ''))
  return /[",\n\r]/.test(g) ? '"' + g.replace(/"/g, '""') + '"' : g
}

const CRITS: Criticality[] = ['critical', 'high', 'medium', 'low', 'unknown']
export function normalizeVendor(raw: any): Vendor | null {
  if (!raw || typeof raw !== 'object' || !String(raw.name || '').trim()) return null
  const crit = String(raw.criticality || 'unknown').toLowerCase() as Criticality
  const q = raw.questionnaire || {}
  const total = Math.max(0, Number(q.total) || 0)
  const domainCheck = validateDomain(String(raw.domain || ''))
  return {
    id: String(raw.id || uid()),
    name: String(raw.name).trim(),
    domain: domainCheck.ok ? domainCheck.domain : '',
    website: sanitizeUrl(raw.website),
    category: String(raw.category || 'SaaS'),
    owner: String(raw.owner || ''),
    criticality: CRITS.includes(crit) ? crit : 'unknown',
    dataAccess: String(raw.dataAccess || raw.data || ''),
    contractEnd: isDate(raw.contractEnd) ? raw.contractEnd : '',
    reviewDue: isDate(raw.reviewDue) ? raw.reviewDue : '',
    evidence: Array.isArray(raw.evidence)
      ? raw.evidence.filter((e: any) => e && (e.type || e.expiry)).map((e: any) => ({ type: String(e.type || 'Evidence'), expiry: isDate(e.expiry) ? e.expiry : '' }))
      : [],
    subprocessors: Array.isArray(raw.subprocessors) ? raw.subprocessors.map(String).filter(Boolean) : [],
    questionnaire: {
      total,
      answered: Math.min(total, Math.max(0, Number(q.answered) || 0)),
      status: ['unknown', 'not-sent', 'sent', 'complete'].includes(q.status) ? q.status : total > 0 ? 'sent' : 'unknown',
    },
    dmarc: ['reject', 'quarantine', 'none', 'missing', 'unknown'].includes(raw.dmarc) ? raw.dmarc : undefined,
    spf: raw.spf === true || raw.spf === false ? raw.spf : raw.spf === null ? null : undefined,
    checkedAt: raw.checkedAt || undefined,
    signals: raw.signals && typeof raw.signals === 'object' ? raw.signals : undefined,
    incidents: Array.isArray(raw.incidents)
      ? raw.incidents.filter((i: any) => i && i.title).map((i: any) => ({
          id: String(i.id || uid()), date: isDate(i.date) ? i.date : '', title: String(i.title),
          severity: ['critical', 'high', 'medium', 'low'].includes(i.severity) ? i.severity : 'medium',
          status: i.status === 'resolved' ? 'resolved' : 'open',
          notes: i.notes ? String(i.notes) : undefined, url: sanitizeUrl(i.url) || undefined,
        }))
      : [],
    sample: raw.sample === true || undefined,
  }
}

export function parseCsv(text: string): Vendor[] {
  const rows = parseCsvRows(text)
  if (rows.length < 2) return []
  const head = rows[0].map((h) => unguard(h).trim().toLowerCase().replace(/[\s_]/g, ''))
  const vendors: Vendor[] = []
  for (const cells of rows.slice(1)) {
    const g = (k: string) => {
      const i = head.indexOf(k)
      return i >= 0 ? unguard((cells[i] ?? '').trim()) : ''
    }
    let evidence: { type: string; expiry: string }[] = []
    if (g('evidence')) {
      evidence = g('evidence').split(';').map((part) => {
        const [type, expiry] = part.split('|').map((x) => x.trim())
        return { type: type || 'Evidence', expiry: expiry || g('evidenceexpiry') || '' }
      }).filter((e) => e.type)
    }
    let domain = g('domain')
    if (domain && !validateDomain(domain).ok) {
      try { domain = new URL(domain.includes('://') ? domain : 'https://' + domain).hostname } catch { domain = '' }
      if (!validateDomain(domain).ok) domain = ''
    }
    const v = normalizeVendor({
      name: g('name') || g('vendor'), domain, website: g('website'), category: g('category') || 'SaaS',
      owner: g('owner'), criticality: g('criticality') || 'unknown', dataAccess: g('dataaccess') || g('data'),
      contractEnd: g('contractend'), reviewDue: g('reviewdue'), evidence,
      subprocessors: g('subprocessors') ? g('subprocessors').split(';').map((s) => s.trim()).filter(Boolean) : [],
      questionnaire: { total: Number(g('qtotal')) || 0, answered: Number(g('qanswered')) || 0, status: g('qstatus') || undefined },
      dmarc: g('dmarc') && g('dmarc') !== 'unchecked' ? g('dmarc') : undefined,
      spf: g('spf') === 'present' || g('spf') === 'true' ? true : g('spf') === 'missing' || g('spf') === 'false' ? false : g('spf') === 'unknown' ? null : undefined,
      sample: g('sample') === 'true' ? true : undefined,
    })
    if (v) vendors.push(v)
  }
  return dedupe(vendors)
}

/** Full-fidelity, re-importable audit CSV. Samples are labelled in name AND sample column. */
export function toCsv(vs: Vendor[]) {
  const head = ['name', 'domain', 'website', 'category', 'owner', 'criticality', 'dataAccess', 'contractEnd', 'reviewDue', 'evidence', 'subprocessors', 'qtotal', 'qanswered', 'qstatus', 'dmarc', 'spf', 'score', 'band', 'unknowns', 'sample']
  const lines = vs.map((v) => {
    const r = score(v)
    return [
      v.sample && !/\(SAMPLE\)/.test(v.name) ? `${v.name} (SAMPLE)` : v.name,
      v.domain, sanitizeUrl(v.website), v.category, v.owner, v.criticality, v.dataAccess, v.contractEnd, v.reviewDue,
      v.evidence.map((e) => `${e.type}|${e.expiry}`).join('; '),
      v.subprocessors.join('; '),
      v.questionnaire.total, v.questionnaire.answered, v.questionnaire.status || 'unknown',
      v.dmarc || 'unchecked', v.spf === true ? 'present' : v.spf === false ? 'missing' : 'unknown',
      r.score, r.band, r.unknowns.join('; '), v.sample ? 'true' : 'false',
    ].map((x) => csvField(String(x))).join(',')
  })
  return [head.join(','), ...lines].join('\n')
}

// ---------- Identity, dedupe, sample handling, backup ----------

export const vendorIdentity = (v: Pick<Vendor, 'name' | 'domain'>) =>
  v.domain ? 'd:' + v.domain.toLowerCase() : 'n:' + v.name.trim().toLowerCase()

/** Last occurrence wins, order of first appearance kept. */
export function dedupe(vs: Vendor[]): Vendor[] {
  const map = new Map<string, Vendor>()
  for (const v of vs) map.set(vendorIdentity(v), v)
  return [...map.values()]
}

/**
 * Upsert incoming vendors into existing by identity (domain, else name):
 * re-importing the same file updates instead of duplicating. Live signals and
 * incidents already recorded are kept when the incoming row has none.
 */
export function mergeVendors(existing: Vendor[], incoming: Vendor[]): { vendors: Vendor[]; added: number; updated: number } {
  const out = [...existing]
  let added = 0, updated = 0
  for (const inc of dedupe(incoming)) {
    const i = out.findIndex((x) => vendorIdentity(x) === vendorIdentity(inc))
    if (i >= 0) {
      out[i] = { ...inc, id: out[i].id, signals: inc.signals || out[i].signals, incidents: inc.incidents.length ? inc.incidents : out[i].incidents, sample: inc.sample && out[i].sample ? true : undefined }
      updated++
    } else { out.push(inc); added++ }
  }
  return { vendors: out, added, updated }
}

/** First real data (add / import / live-check of a real vendor) clears SAMPLE vendors. */
export const clearSamples = (vs: Vendor[]) => vs.filter((v) => !v.sample)

export function makeBackup(vs: Vendor[]) {
  return JSON.stringify({ app: 'VendorScope', version: '0.2.0', exportedAt: new Date().toISOString(), vendors: vs }, null, 2)
}

/** Restore a backup (current object format or legacy bare array). Throws on garbage. */
export function parseBackup(text: string): Vendor[] {
  const data = JSON.parse(text)
  const list = Array.isArray(data) ? data : data?.vendors
  if (!Array.isArray(list)) throw new Error('not a VendorScope backup (no vendors list)')
  const vendors = list.map(normalizeVendor).filter(Boolean) as Vendor[]
  if (!vendors.length && list.length) throw new Error('backup contained no valid vendors')
  return dedupe(vendors)
}

const rel = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10)
/** Opt-in sample register. Flagged sample:true, excluded from averages, cleared by first real data. */
export const sample = (): Vendor[] => [
  { id: uid(), sample: true, name: 'Stripe', domain: 'stripe.com', category: 'Payments', owner: 'Finance IT', criticality: 'critical', dataAccess: 'Payment tokens', contractEnd: rel(240), reviewDue: rel(120), evidence: [{ type: 'SOC 2 Type II', expiry: rel(200) }, { type: 'PCI DSS AOC', expiry: rel(160) }], subprocessors: ['AWS', 'Google Cloud'], questionnaire: { total: 120, answered: 120, status: 'complete' }, incidents: [] },
  { id: uid(), sample: true, name: 'GitHub', domain: 'github.com', category: 'Dev tools', owner: 'Engineering', criticality: 'critical', dataAccess: 'Source code', contractEnd: rel(90), reviewDue: rel(20), evidence: [{ type: 'SOC 2 Type II', expiry: rel(25) }], subprocessors: ['Microsoft Azure'], questionnaire: { total: 80, answered: 64, status: 'sent' }, incidents: [] },
  { id: uid(), sample: true, name: 'OldChat', domain: 'neverssl.com', category: 'Support chat', owner: '', criticality: 'high', dataAccess: 'Customer chats', contractEnd: rel(30), reviewDue: rel(-12), evidence: [{ type: 'ISO 27001', expiry: rel(-40) }], subprocessors: Array.from({ length: 14 }, (_, i) => 'Sub ' + (i + 1)), questionnaire: { total: 100, answered: 31, status: 'sent' }, incidents: [{ id: uid(), date: rel(-60), title: 'SAMPLE incident: chat transcripts exposed in logs', severity: 'high', status: 'open' }] },
]
