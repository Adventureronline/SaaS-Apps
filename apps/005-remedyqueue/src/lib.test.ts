import { describe, it, expect } from 'vitest';
import { DEFAULT_SLA, Finding, addDays, agingBucket, cvssFromVector, dueDate, findingsFromCsv, findingsToCsv, isOverdue, normalizeCve, parseEpss, parseKevCatalog, parseOsv, priority, queueOrder, samples, severityOf } from './lib';
const base = (p: Partial<Finding>): Finding => ({ id: 'x', cve: 'CVE-2021-44228', title: 't', asset: 'a', cvss: 10, epss: null, kev: false, kevDue: '', exposure: 'internal', importance: 'normal', owner: '', status: 'new', discovered: '2026-12-20', dueOverride: '', fix: '', evidence: '', source: '', history: [], ...p });
describe('SLA math', () => {
  it('leap year addDays', () => { expect(addDays('2024-02-28', 1)).toBe('2024-02-29'); expect(addDays('2024-02-28', 365)).toBe('2025-02-27'); });
  it('due by severity policy', () => {
    expect(dueDate(base({ cvss: 9.8 }), DEFAULT_SLA)).toBe('2026-12-27');
    expect(dueDate(base({ cvss: 5 }), DEFAULT_SLA)).toBe('2027-01-19');
  });
  it('KEV due date wins if sooner, override wins over all', () => {
    expect(dueDate(base({ kev: true, kevDue: '2026-12-22' }), DEFAULT_SLA)).toBe('2026-12-22');
    expect(dueDate(base({ kev: true, kevDue: '2026-12-22', dueOverride: '2027-01-05' }), DEFAULT_SLA)).toBe('2027-01-05');
  });
  it('overdue only when open', () => {
    expect(isOverdue(base({}), DEFAULT_SLA, '2026-12-28')).toBe(true);
    expect(isOverdue(base({ status: 'fixed' }), DEFAULT_SLA, '2026-12-28')).toBe(false);
    expect(agingBucket(base({ discovered: '2026-09-01' }), '2026-12-24')).toBe('90d+');
  });
});
describe('priority', () => {
  it('KEV internet critical outranks low isolated', () => {
    const hot = base({ kev: true, exposure: 'internet', epss: 0.99 });
    const cold = base({ cve: 'CVE-2020-0001', cvss: 2, exposure: 'isolated', discovered: '2026-12-23' });
    expect(priority(hot, DEFAULT_SLA, '2026-12-24').score).toBeGreaterThan(priority(cold, DEFAULT_SLA, '2026-12-24').score);
    expect(queueOrder([cold, hot], DEFAULT_SLA, '2026-12-24')[0]).toBe(hot);
    expect(priority(hot, DEFAULT_SLA, '2026-12-24').band).toBe('P1'); expect(priority(hot, DEFAULT_SLA, '2026-12-24').score).toBe(88);
  });
  it('severity bands', () => { expect(severityOf(9)).toBe('critical'); expect(severityOf(7)).toBe('high'); expect(severityOf(0)).toBe('none'); expect(severityOf(null)).toBe('medium'); });
});
describe('CVSS vector', () => {
  it('Log4Shell vector = 10.0, Rapid Reset = 7.5', () => {
    expect(cvssFromVector('CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:C/C:H/I:H/A:H')).toBe(10);
    expect(cvssFromVector('CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:H')).toBe(7.5);
    expect(cvssFromVector('garbage')).toBeNull();
  });
});
describe('live parsers (real shapes)', () => {
  it('OSV', () => {
    const r = parseOsv({ summary: 'Xz: malicious code', details: 'Malicious code was discovered...', published: '2024-03-29T00:00:00Z', severity: [{ type: 'CVSS_V3', score: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:C/C:H/I:H/A:H' }] }, 'CVE-2024-3094');
    expect(r.cvss).toBe(10); expect(r.title).toContain('Xz');
  });
  it('EPSS', () => {
    const r = parseEpss({ data: [{ cve: 'CVE-2021-44228', epss: '0.999990000', percentile: '1.000000000' }] }, 'CVE-2021-44228');
    expect(r.epss).toBeCloseTo(0.99999); expect(parseEpss({ data: [] }, 'CVE-1').epss).toBeNull();
  });
  it('KEV catalog', () => {
    const m = parseKevCatalog({ vulnerabilities: [{ cveID: 'CVE-2021-44228', dueDate: '2021-12-24', vulnerabilityName: 'Apache Log4j2 RCE', dateAdded: '2021-12-10' }] });
    expect(m.get('CVE-2021-44228')?.dueDate).toBe('2021-12-24');
  });
  it('normalizeCve', () => { expect(normalizeCve('see cve-2021-44228.')).toBe('CVE-2021-44228'); expect(normalizeCve('nope')).toBe(''); });
});
describe('CSV', () => {
  const csv = 'CVE,Host,CVSS,Owner,First Seen,Status\nCVE-2021-44228,web-01,10.0,Platform,2026-12-20,open\nCVE-2021-44228,web-01,10.0,Platform,2026-12-20,open\nCVE-2023-44487,edge,7.5,Network,2026-12-01,triaged';
  it('import + dedupe', () => {
    const { rows, skipped } = findingsFromCsv(csv, [], '2026-12-24');
    expect(rows.length).toBe(2); expect(skipped.length).toBe(1); expect(rows[0].status).toBe('new');
  });
  it('export roundtrip + formula guard', () => {
    const out = findingsToCsv([base({ title: '=SUM(A1)', owner: 'x,y' })], DEFAULT_SLA);
    expect(out).toContain("'=SUM(A1)"); expect(out).toContain('"x,y"');
    const back = findingsFromCsv(out, [], '2026-12-24');
    expect(back.rows[0].cve).toBe('CVE-2021-44228');
  });
  it('samples labelled', () => { expect(samples('2026-12-24').every(s => s.sample)).toBe(true); });
});

import { mergeIntel, parseNvd } from './lib';
describe('NVD parsing + chain', () => {
  const nvd138442 = { totalResults: 1, vulnerabilities: [{ cve: { id: 'CVE-2026-138442', published: '2026-12-17T20:18:10.357', descriptions: [{ lang: 'en', value: 'ServiceNow has remediated a sandbox escape security issue in the ServiceNow AI Platform. Unauthenticated RCE.' }], metrics: { cvssMetricV40: [{ source: 'psirt@servicenow.com', type: 'Secondary', cvssData: { version: '4.0', vectorString: 'CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:H/VI:H/VA:H/SC:N/SI:N/SA:N', baseScore: 9.3, baseSeverity: 'CRITICAL' } }] }, references: [{ url: 'https://support.servicenow.com/kb?id=kb_article_view' }] } }] };
  it('parses real NVD shape incl CVSS v4 secondary', () => {
    const r = parseNvd(nvd138442, 'CVE-2026-138442')!;
    expect(r.cvss).toBe(9.3); expect(r.cvssSeverity).toBe('CRITICAL');
    expect(r.published).toBe('2026-12-17'); expect(r.summary).toContain('sandbox escape');
    expect(r.references?.length).toBe(1);
  });
  it('prefers Primary v3.1 over Secondary', () => {
    const j = { vulnerabilities: [{ cve: { id: 'CVE-2021-44228', published: '2021-12-10T10:15:09.143', descriptions: [{ lang: 'en', value: 'Apache Log4j2 RCE.' }], metrics: { cvssMetricV31: [{ type: 'Secondary', cvssData: { baseScore: 9.0, baseSeverity: 'CRITICAL', vectorString: 'x' } }, { type: 'Primary', cvssData: { baseScore: 10.0, baseSeverity: 'CRITICAL', vectorString: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:C/C:H/I:H/A:H' } }] }, references: [] } }] };
    expect(parseNvd(j, 'CVE-2021-44228')!.cvss).toBe(10);
  });
  it('returns null when NVD has no record', () => {
    expect(parseNvd({ totalResults: 0, vulnerabilities: [] }, 'CVE-9999-00000')).toBeNull();
  });
  it('merge: NVD wins, OSV fills gaps only', () => {
    const merged = mergeIntel('CVE-2026-138442', parseNvd(nvd138442, 'CVE-2026-138442'),
      { title: 'OSV title', summary: 'osv summary', cvss: 5, published: '2020-01-01' });
    expect(merged.cvss).toBe(9.3); expect(merged.summary).toContain('sandbox');
    expect(merged.sources).toEqual(['NVD']);
    const fallback = mergeIntel('CVE-2024-3094', null, { title: 'Xz malicious', cvss: 10, published: '2024-03-29' });
    expect(fallback.cvss).toBe(10); expect(fallback.sources).toEqual(['OSV.dev']);
  });
});

import { dueDate as dd, findingsFromCsv as fcsv, findingsToCsv as ftocsv, isValidDate, parseEpss as pe, parseNvd as pn, priority as pr, queueOrder as qo, samples as smp, severityBand } from './lib';
describe('audit fixes', () => {
  it('strict dates reject rollovers', () => {
    expect(isValidDate('2026-02-30')).toBe(false);
    expect(isValidDate('2026-13-01')).toBe(false);
    expect(isValidDate('2024-02-29')).toBe(true);
    expect(isValidDate('20/12/2026')).toBe(false);
  });
  it('unknown CVSS is labelled unknown, SLA uses medium clock', () => {
    expect(severityBand(null)).toBe('unknown');
    expect(dd(base({ cvss: null }), DEFAULT_SLA)).toBe('2027-01-19');
    expect(ftocsv([base({ cvss: null, sample: true })], DEFAULT_SLA)).toContain('unknown');
    expect(ftocsv([base({ sample: true })], DEFAULT_SLA)).toContain('yes');
  });
  it('KEV not-flagged is not claimed as not-in-KEV; tiny EPSS scores 0', () => {
    const p = pr(base({ epss: 0.0001 }), DEFAULT_SLA, '2026-12-24');
    expect(p.parts.some(x => x.label.includes('verify with CVE lookup'))).toBe(true);
    expect(p.parts.find(x => x.label.startsWith('EPSS'))?.points).toBe(0);
  });
  it('P1 KEV outranks higher-scoring P2', () => {
    const kevLow = base({ cve: 'CVE-2020-1111', cvss: 4, kev: true, exposure: 'isolated' });
    const hotP2 = base({ cve: 'CVE-2020-2222', cvss: 9.8, epss: 0.2, exposure: 'internet', importance: 'high' });
    expect(pr(kevLow, DEFAULT_SLA, '2026-12-24').band).toBe('P1');
    expect(qo([hotP2, kevLow], DEFAULT_SLA, '2026-12-24')[0]).toBe(kevLow);
  });
  it('CVSS vector: v4/v2/malformed return null, never a wrong score', () => {
    expect(cvssFromVector('CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:H/VI:H/VA:H/SC:N/SI:N/SA:N')).toBeNull();
    expect(cvssFromVector('AV:N/AC:M/Au:N/C:C/I:C/A:C')).toBeNull();
    expect(cvssFromVector('CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:C/C:H')).toBeNull();
  });
  it('NVD parser never substitutes another CVE record; bad refs dropped', () => {
    const j = { vulnerabilities: [{ cve: { id: 'CVE-2021-44228', descriptions: [{ lang: 'en', value: 'x.' }], metrics: {}, references: [{ url: 'javascript:alert(1)' }, { url: 'https://example.com/a' }] } }] };
    expect(pn(j, 'CVE-2024-6387')).toBeNull();
    expect(pn(j, 'CVE-2021-44228')!.references).toEqual(['https://example.com/a']);
  });
  it('EPSS parser rejects NaN/out-of-range', () => {
    expect(pe({ data: [{ cve: 'CVE-1', epss: 'abc', percentile: '2' }] }, 'CVE-1')).toEqual({ epss: null, percentile: null });
  });
  it('CSV: severity word does not invent CVSS; bad values warned, BOM ok', () => {
    const csv = '\uFEFFCVE,Host,Severity,CVSS,First Seen,Status,Exposure\nCVE-2024-6387,bastion,critical,,2026-12-20,open,internet\nCVE-2021-44228,web,,99,2999-01-01,weird,moon';
    const { rows, warnings } = fcsv(csv, [], '2026-12-24');
    expect(rows.length).toBe(2);
    expect(rows[0].cvss).toBeNull();
    expect(rows[0].history[0].what).toContain('scanner severity "critical"');
    expect(rows[1].cvss).toBeNull();
    expect(rows[1].discovered).toBe('2026-12-24');
    expect(warnings.length).toBe(2);
  });
  it('CSV roundtrip keeps kev/sample/fix/due override', () => {
    const out = ftocsv([base({ kev: true, sample: true, fix: 'patch it', dueOverride: '2027-02-01' })], DEFAULT_SLA);
    const back = fcsv(out, [], '2026-12-24');
    expect(back.rows[0].kev).toBe(true);
    expect(back.rows[0].sample).toBe(true);
    expect(back.rows[0].fix).toBe('patch it');
    expect(back.rows[0].dueOverride).toBe('2027-02-01');
  });
  it('samples: labelled, relative SLA states, varied statuses', () => {
    const s = smp('2026-12-24');
    expect(s.length).toBeGreaterThanOrEqual(12);
    expect(s.every(x => x.sample && x.title.startsWith('SAMPLE') && x.asset.includes('(sample)'))).toBe(true);
    expect(s.every(x => x.epss == null)).toBe(true); // EPSS changes daily - unknown, not stale
    const overdue = s.filter(x => isOverdue(x, DEFAULT_SLA, '2026-12-24'));
    expect(overdue.length).toBeGreaterThanOrEqual(3);
    expect(s.some(x => x.status === 'verified')).toBe(true);
    expect(s.some(x => x.status === 'false-positive')).toBe(true);
    expect(s.some(x => x.cvss == null && x.status === 'new')).toBe(true);
    expect(s.some(x => !x.owner)).toBe(true);
    // relative dates: same overdue count a year later
    expect(smp('2027-12-24').filter(x => isOverdue(x, DEFAULT_SLA, '2027-12-24')).length).toBe(overdue.length);
  });
});
