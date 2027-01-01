import { describe, it, expect } from 'vitest'
import {
  score, sample, parseDmarc, parseCsv, toCsv, interpretDoh, liveCheck, validateDomain,
  sanitizeUrl, mergeVendors, clearSamples, makeBackup, parseBackup, normalizeVendor,
  parseRdap, parseCertSpotter, parseSecurityTxt, Vendor,
} from './lib'

const base = (over: Partial<Vendor> = {}): Vendor => ({
  id: 'v1', name: 'Acme', domain: 'acme.example.com', category: 'SaaS', owner: 'IT',
  criticality: 'medium', dataAccess: 'Internal docs', contractEnd: '2028-01-01', reviewDue: '2028-01-01',
  evidence: [{ type: 'SOC 2', expiry: '2028-01-01' }], subprocessors: [],
  questionnaire: { total: 10, answered: 10, status: 'complete' },
  dmarc: 'reject', spf: true, incidents: [], ...over,
})
const NOW = new Date('2027-01-01T00:00:00Z')

describe('scoring basics', () => {
  it('sample stripe trusted, oldchat critical', () => {
    const s = sample()
    expect(s.every((v) => v.sample)).toBe(true)
    expect(score(s[0]).score).toBeGreaterThanOrEqual(90)
    expect(score(s[2]).score).toBeLessThan(40)
    expect(score(s[2]).reasons.join()).toContain('expired')
  })
  it('dmarc parse', () => {
    expect(parseDmarc(['v=DMARC1; p=reject'])).toBe('reject')
    expect(parseDmarc([])).toBe('missing')
    expect(parseDmarc(['v=DMARC1; p=none'])).toBe('none')
  })
  it('no evidence deduction transparent', () => {
    expect(score(base({ evidence: [] }), NOW).reasons.join()).toContain('-25')
  })
  it('contract end and exposure are scored', () => {
    const ended = score(base({ contractEnd: '2026-01-01' }), NOW)
    expect(ended.reasons.join()).toContain('Contract ended')
    const soon = score(base({ contractEnd: '2027-01-20' }), NOW)
    expect(soon.reasons.join()).toContain('Contract ends in')
    // critical + sensitive data + a gap => extra -5; same gap at medium/internal => no extra
    const exposed = score(base({ criticality: 'critical', dataAccess: 'Payment tokens', dmarc: 'missing' }), NOW)
    const plain = score(base({ dmarc: 'missing' }), NOW)
    expect(exposed.reasons.join()).toContain('High exposure')
    expect(plain.score - exposed.score).toBe(5)
    // no gap => no exposure penalty even for critical/sensitive
    expect(score(base({ criticality: 'critical', dataAccess: 'Payment tokens' }), NOW).score).toBe(100)
  })
  it('open incidents deduct, capped; resolved do not', () => {
    const v = base({ incidents: [
      { id: 'a', date: '2026-12-01', title: 'breach', severity: 'critical', status: 'open' },
      { id: 'b', date: '2026-11-01', title: 'old', severity: 'critical', status: 'resolved' },
    ] })
    const r = score(v, NOW)
    expect(r.score).toBe(92)
    expect(r.reasons.join()).toContain('Open incidents -8')
  })
})

describe('unknown is never missing (DNS Status fix)', () => {
  it('NXDOMAIN (Status 3) is unknown for DMARC and SPF, no deduction', () => {
    expect(interpretDoh({ Status: 3 }, 'dmarc')).toMatchObject({ status: 'unknown', value: 'unknown' })
    expect(interpretDoh({ Status: 3 }, 'spf')).toMatchObject({ status: 'unknown', value: null })
    const r = score(base({ dmarc: 'unknown', spf: null }), NOW)
    expect(r.score).toBe(100) // no fake -18
    expect(r.unknowns.join()).toContain('DMARC unknown')
    expect(r.unknowns.join()).toContain('SPF unknown')
  })
  it('other non-zero Status (SERVFAIL) and unreadable payload are unknown', () => {
    expect(interpretDoh({ Status: 2 }, 'dmarc').status).toBe('unknown')
    expect(interpretDoh({}, 'spf').status).toBe('unknown')
    expect(interpretDoh(null, 'dmarc').status).toBe('unknown')
  })
  it('inverse: Status 0 with no record IS genuinely missing and deducts', () => {
    expect(interpretDoh({ Status: 0, Answer: [] }, 'dmarc')).toMatchObject({ status: 'missing', value: 'missing' })
    expect(interpretDoh({ Status: 0 }, 'spf')).toMatchObject({ status: 'missing', value: false })
    const r = score(base({ dmarc: 'missing', spf: false }), NOW)
    expect(r.score).toBe(82) // -12 -6, genuinely missing
  })
  it('Status 0 with records is present', () => {
    expect(interpretDoh({ Status: 0, Answer: [{ data: '"v=DMARC1; p=reject"' }] }, 'dmarc'))
      .toMatchObject({ status: 'present', value: 'reject' })
    expect(interpretDoh({ Status: 0, Answer: [{ data: '"v=spf1 include:_spf.example.com ~all"' }] }, 'spf'))
      .toMatchObject({ status: 'present', value: true })
  })
  it('unchecked vendor lists unknowns instead of deducting', () => {
    const r = score(base({ dmarc: undefined, spf: undefined, contractEnd: '', reviewDue: '', criticality: 'unknown', dataAccess: '', questionnaire: { total: 0, answered: 0, status: 'unknown' } }), NOW)
    expect(r.score).toBe(100)
    expect(r.unknowns.length).toBeGreaterThanOrEqual(6)
  })
  it('questionnaire not-sent (explicit) deducts; unknown status does not', () => {
    expect(score(base({ questionnaire: { total: 0, answered: 0, status: 'not-sent' } }), NOW).score).toBe(90)
    expect(score(base({ questionnaire: { total: 0, answered: 0, status: 'unknown' } }), NOW).score).toBe(100)
  })
})

describe('liveCheck with mocked fetch', () => {
  const jsonRes = (body: any, ok = true, status = 200) => ({ ok, status, json: async () => body, text: async () => JSON.stringify(body) })
  it('NXDOMAIN domain: every DNS signal unknown, score untouched', async () => {
    const fetchFn = async (url: string) => {
      if (url.includes('cloudflare-dns')) return jsonRes({ Status: 3 })
      if (url.includes('rdap.org')) return jsonRes({}, false, 404)
      if (url.includes('certspotter')) return jsonRes([])
      throw new Error('CORS blocked')
    }
    const r = await liveCheck('no-such-vendor-xyz.example.com', fetchFn as any, NOW)
    expect(r.dmarc).toBe('unknown')
    expect(r.spf).toBeNull()
    expect(r.signals.dmarc.detail).toContain('NXDOMAIN')
    expect(r.signals.rdap.status).toBe('unknown')
    expect(r.signals.securityTxt.status).toBe('unknown') // CORS failure != missing
    expect(r.signals.cert.status).toBe('missing') // CT answered: genuinely none
    for (const sig of Object.values(r.signals)) {
      expect(sig.source).toBeTruthy()
      expect(sig.checkedAt).toBe(NOW.toISOString())
    }
    const scored = score(base({ dmarc: r.dmarc, spf: r.spf, signals: r.signals }), NOW)
    expect(scored.reasons.join()).not.toContain('DMARC missing')
    expect(scored.reasons.join()).not.toContain('SPF missing')
    expect(scored.unknowns.join()).toContain('security.txt unknown')
  })
  it('healthy domain: present signals with provenance, no deductions', async () => {
    const fetchFn = async (url: string) => {
      if (url.includes('_dmarc')) return jsonRes({ Status: 0, Answer: [{ data: '"v=DMARC1; p=reject"' }] })
      if (url.includes('cloudflare-dns')) return jsonRes({ Status: 0, Answer: [{ data: '"v=spf1 -all"' }] })
      if (url.includes('rdap.org')) return jsonRes({ events: [
        { eventAction: 'registration', eventDate: '2015-03-01T00:00:00Z' },
        { eventAction: 'expiration', eventDate: '2030-03-01T00:00:00Z' },
      ] })
      if (url.includes('certspotter')) return jsonRes([{ not_after: '2028-06-01T00:00:00Z', issuer: { name: 'Example CA' } }])
      return { ok: true, status: 200, text: async () => 'Contact: mailto:security@example.com\nExpires: 2028-01-01T00:00:00Z\n', json: async () => ({}) }
    }
    const r = await liveCheck('example.com', fetchFn as any, NOW)
    expect(r.dmarc).toBe('reject')
    expect(r.spf).toBe(true)
    expect(r.signals.rdap.ageDays).toBeGreaterThan(4000)
    expect(Object.values(r.signals).every((s) => s.status === 'present')).toBe(true)
    expect(score(base({ dmarc: r.dmarc, spf: r.spf, signals: r.signals }), NOW).score).toBe(100)
  })
  it('security.txt 404 is genuinely missing (-3); young domain deducts', async () => {
    const fetchFn = async (url: string) => {
      if (url.includes('cloudflare-dns')) return jsonRes({ Status: 0, Answer: [{ data: '"v=DMARC1; p=reject"' }, { data: '"v=spf1 -all"' }] })
      if (url.includes('rdap.org')) return jsonRes({ events: [
        { eventAction: 'registration', eventDate: '2026-12-15T00:00:00Z' },
        { eventAction: 'expiration', eventDate: '2027-12-15T00:00:00Z' },
      ] })
      if (url.includes('certspotter')) return jsonRes([{ not_after: '2028-01-01T00:00:00Z' }])
      return { ok: false, status: 404, text: async () => 'not found', json: async () => ({}) }
    }
    const r = await liveCheck('young.example.com', fetchFn as any, NOW)
    expect(r.signals.securityTxt.status).toBe('missing')
    const scored = score(base({ dmarc: r.dmarc, spf: r.spf, signals: r.signals }), NOW)
    expect(scored.reasons.join()).toContain('security.txt missing -3')
    expect(scored.reasons.join()).toContain('registered only')
  })
  it('total network failure: all unknown, nothing deducts', async () => {
    const r = await liveCheck('example.com', (async () => { throw new Error('offline') }) as any, NOW)
    expect(Object.values(r.signals).every((s) => s.status === 'unknown')).toBe(true)
    expect(score(base({ dmarc: r.dmarc, spf: r.spf, signals: r.signals }), NOW).score).toBe(100)
  })
  it('rejects hostile domain input before any fetch', async () => {
    let called = false
    await expect(liveCheck('https://evil.example.com/path', (async () => { called = true }) as any)).rejects.toThrow()
    expect(called).toBe(false)
  })
})

describe('signal parsers', () => {
  it('rdap / certspotter / security.txt parsing', () => {
    expect(parseRdap({ events: [] }).status).toBe('unknown')
    expect(parseCertSpotter('nope').status).toBe('unknown')
    expect(parseCertSpotter([]).status).toBe('missing')
    expect(parseSecurityTxt('<html>SPA fallback</html>').status).toBe('unknown')
    expect(parseSecurityTxt('Contact: https://example.com/security\n').status).toBe('present')
  })
})

describe('domain + url validation', () => {
  it('accepts bare and punycode domains, converts IDN', () => {
    expect(validateDomain('Stripe.COM.')).toMatchObject({ ok: true, domain: 'stripe.com' })
    expect(validateDomain('xn--mnchen-3ya.de').ok).toBe(true)
    const idn = validateDomain('münchen.de')
    expect(idn.ok).toBe(true)
    expect(idn.domain).toBe('xn--mnchen-3ya.de')
    expect(idn.punycode).toBe(true)
  })
  it('rejects scheme/path/port/injection', () => {
    for (const bad of ['https://example.com', 'example.com/path', 'example.com:8080', 'user@example.com', 'exa mple.com', 'example..com', '-bad.com', 'example', 'example.123', 'javascript:alert(1)', 'example.com?x=1', ''])
      expect(validateDomain(bad).ok, bad).toBe(false)
  })
  it('javascript: and data: links are rejected everywhere', () => {
    expect(sanitizeUrl('javascript:alert(1)')).toBe('')
    expect(sanitizeUrl('data:text/html,<script>1</script>')).toBe('')
    expect(sanitizeUrl('https://example.com/trust')).toBe('https://example.com/trust')
    const v = normalizeVendor({ name: 'Evil', domain: 'evil.example.com', website: 'javascript:alert(1)', incidents: [{ title: 'x', url: 'javascript:alert(2)' }] })!
    expect(v.website).toBe('')
    expect(v.incidents[0].url).toBeUndefined()
    expect(toCsv([base({ website: 'javascript:alert(1)' })])).not.toContain('javascript:')
  })
})

describe('CSV quoting, formula guard, round-trip', () => {
  it('imports quoted commas, quotes and newlines', () => {
    const csv = 'name,domain,owner,criticality,reviewDue,evidence,evidenceExpiry,qtotal,qanswered\r\n"Acme, Inc.","acme.example.com","IT ""Security"" team",high,2028-01-01,"SOC 2, Type II",2028-06-01,10,10\r\n"Multi\nLine Co",multi.example.com,Ops,low,2028-01-01,, ,0,0'
    const vs = parseCsv(csv)
    expect(vs).toHaveLength(2)
    expect(vs[0].name).toBe('Acme, Inc.')
    expect(vs[0].owner).toBe('IT "Security" team')
    expect(vs[0].evidence[0].type).toBe('SOC 2, Type II')
    expect(vs[1].name).toBe('Multi\nLine Co')
  })
  it('export -> import round-trips commas/quotes/newlines/formula cells', () => {
    const original = base({
      name: '=2+5, "Formula" Co', owner: '@handle', dataAccess: 'Customer\nrecords, EU',
      evidence: [{ type: 'SOC 2, Type II', expiry: '2028-06-01' }, { type: 'ISO 27001', expiry: '2027-06-01' }],
      subprocessors: ['AWS, Inc.', 'GCP'],
    })
    const csv = toCsv([original])
    expect(csv).toContain("'=2+5") // formula-guarded
    expect(csv).toContain('"') // quoted where needed
    const back = parseCsv(csv)
    expect(back).toHaveLength(1)
    expect(back[0].name).toBe('=2+5, "Formula" Co')
    expect(back[0].owner).toBe('@handle')
    expect(back[0].dataAccess).toBe('Customer\nrecords, EU')
    expect(back[0].evidence).toEqual(original.evidence)
    expect(back[0].subprocessors).toEqual(['AWS, Inc.', 'GCP'])
    expect(back[0].dmarc).toBe('reject')
    expect(back[0].spf).toBe(true)
  })
  it('legacy CSV columns still import', () => {
    const v = parseCsv('name,domain,owner,criticality,reviewDue,evidence,evidenceExpiry,qtotal,qanswered\nAcme,acme.com,IT,high,2027-01-01,SOC 2,2027-06-01,10,10')
    expect(v).toHaveLength(1)
    expect(toCsv(v)).toContain('Acme')
  })
  it('sample vendors are labelled in export name and column', () => {
    const csv = toCsv(sample())
    expect(csv).toContain('Stripe (SAMPLE)')
    expect(csv).toContain(',true')
  })
})

describe('dedupe, upsert, sample clearing, backup', () => {
  it('re-importing the same CSV updates instead of duplicating', () => {
    const csv = 'name,domain,owner,reviewDue\nAcme,acme.example.com,IT,2028-01-01\nBeta,beta.example.com,Ops,2028-01-01'
    const first = mergeVendors([], parseCsv(csv))
    expect(first).toMatchObject({ added: 2, updated: 0 })
    const second = mergeVendors(first.vendors, parseCsv(csv.replace('IT', 'Security')))
    expect(second).toMatchObject({ added: 0, updated: 2 })
    expect(second.vendors).toHaveLength(2)
    expect(second.vendors.find((v) => v.domain === 'acme.example.com')!.owner).toBe('Security')
    expect(second.vendors[0].id).toBe(first.vendors[0].id) // identity preserved
  })
  it('duplicates inside one import collapse (last wins)', () => {
    const vs = parseCsv('name,domain,owner\nAcme,acme.example.com,IT\nAcme Again,acme.example.com,Security')
    expect(vs).toHaveLength(1)
    expect(vs[0].owner).toBe('Security')
  })
  it('first real data clears samples', () => {
    expect(clearSamples([...sample(), base()])).toEqual([expect.objectContaining({ name: 'Acme' })])
  })
  it('backup export restores round-trip incl. signals/incidents/sample flag', () => {
    const vs = [base({ incidents: [{ id: 'i1', date: '2026-12-01', title: 'breach, contained', severity: 'high', status: 'open', url: 'https://example.com/post' }] }), ...sample()]
    const restored = parseBackup(makeBackup(vs))
    expect(restored).toHaveLength(4)
    expect(restored[0].incidents[0].title).toBe('breach, contained')
    expect(restored.filter((v) => v.sample)).toHaveLength(3)
    expect(makeBackup(vs)).toContain('"version": "0.2.0"')
  })
  it('legacy bare-array backup restores; garbage throws', () => {
    expect(parseBackup(JSON.stringify([{ name: 'Old', domain: 'old.example.com', reviewDue: '2028-01-01' }]))).toHaveLength(1)
    expect(() => parseBackup('{"nope":1}')).toThrow()
    expect(() => parseBackup('not json')).toThrow()
  })
})
