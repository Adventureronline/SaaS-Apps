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

import { applyIntel, bulkRefreshPlan, detectScannerFormat, effectiveStatus, emptyIntel, findingsFromImport, findingsFromScannerJson, mergeRealFindings, parseBackup, queueStats, riskAcceptanceState, safeUrl, serializeBackup } from './lib';
describe('advance v0.3.0 scanner import', () => {
  const trivy = JSON.stringify({ Results: [{ Target: 'app-image:latest', Vulnerabilities: [
    { VulnerabilityID: 'CVE-2021-44228', PkgName: 'log4j-core', InstalledVersion: '2.14.1', FixedVersion: '2.17.1', Severity: 'CRITICAL', Title: 'Log4Shell', PrimaryURL: 'https://avd.aquasec.com/nvd/cve-2021-44228', CVSS: { nvd: { V3Score: 10 } }, apiKey: 'SECRET-TOKEN-123' },
    { VulnerabilityID: 'CVE-2023-44487', PkgName: 'nghttp2', InstalledVersion: '1.0', Severity: 'HIGH', Title: 'Rapid Reset', PrimaryURL: 'javascript:alert(1)' },
    null, { Severity: 'LOW' },
  ] }] });
  it('Trivy: package/versions/CVSS extracted, bad rows counted, unsafe link dropped, no secret leakage', () => {
    const r = findingsFromImport(trivy, [], '2027-01-01');
    expect(r.format).toBe('trivy'); expect(r.rows.length).toBe(2); expect(r.skipped.length).toBe(2);
    expect(r.rows[0]).toMatchObject({ cve: 'CVE-2021-44228', asset: 'app-image:latest', package: 'log4j-core', installedVersion: '2.14.1', fixedVersion: '2.17.1', cvss: 10, scannerSeverity: 'critical' });
    expect(r.rows[0].fix).toContain('2.17.1');
    expect(r.rows[1].cvss).toBeNull(); // severity word never invents CVSS
    expect(r.rows[1].evidence).toBe('');
    expect(r.warnings.join(' ')).toContain('unsafe');
    expect(JSON.stringify(r.rows)).not.toContain('SECRET-TOKEN-123');
    expect(findingsToCsv(r.rows, DEFAULT_SLA)).not.toContain('SECRET');
  });
  it('re-import dedupes by CVE+asset+package; different package is a different finding', () => {
    const first = findingsFromScannerJson(trivy, [], '2027-01-01').rows;
    expect(findingsFromScannerJson(trivy, first, '2027-01-02').rows.length).toBe(0);
    const otherPkg = JSON.stringify({ Results: [{ Target: 'app-image:latest', Vulnerabilities: [
      { VulnerabilityID: 'CVE-2021-44228', PkgName: 'other-log4j', Severity: 'CRITICAL' }] }] });
    expect(findingsFromScannerJson(otherPkg, first, '2027-01-02').rows.length).toBe(1);
    // inverse: CSV row without package still dedupes against scanner row
    const csv = 'CVE,Host\nCVE-2021-44228,app-image:latest';
    expect(findingsFromCsv(csv, first, '2027-01-02').rows.length).toBe(0);
  });
  it('Grype: GHSA alias resolves to CVE, fix versions, cvss metrics', () => {
    const grype = JSON.stringify({ source: { target: { userInput: 'myimage:1' } }, matches: [
      { vulnerability: { id: 'GHSA-jfh8-c2jp-5v3q', severity: 'Critical', description: 'Log4Shell', cvss: [{ version: '3.1', metrics: { baseScore: 10 } }], fix: { versions: ['2.17.1'], state: 'fixed' }, urls: ['https://example.com/x'] },
        artifact: { name: 'log4j-core', version: '2.14.1' },
        relatedVulnerabilities: [{ id: 'CVE-2021-44228' }] },
      { nope: true },
    ] });
    const r = findingsFromImport(grype, [], '2027-01-01');
    expect(r.format).toBe('grype'); expect(r.rows.length).toBe(1); expect(r.skipped.length).toBe(1);
    expect(r.rows[0]).toMatchObject({ cve: 'CVE-2021-44228', asset: 'myimage:1', package: 'log4j-core', fixedVersion: '2.17.1', cvss: 10 });
  });
  it('Snyk: identifiers CVE, cvssScore, fixedIn; project array shape', () => {
    const snyk = JSON.stringify([{ projectName: 'web-app', vulnerabilities: [
      { id: 'SNYK-JAVA-1', title: 'RCE', packageName: 'log4j-core', version: '2.14.1', fixedIn: ['2.17.1'], severity: 'critical', cvssScore: 10, identifiers: { CVE: ['CVE-2021-44228'] } },
      { id: 'SNYK-JS-2', title: 'Prototype pollution', packageName: 'lodash', version: '4.17.20', severity: 'high', identifiers: { CVE: [] } },
    ] }]);
    const r = findingsFromImport(snyk, [], '2027-01-01');
    expect(r.format).toBe('snyk'); expect(r.rows.length).toBe(2);
    expect(r.rows[0]).toMatchObject({ cve: 'CVE-2021-44228', asset: 'web-app', package: 'log4j-core' });
    expect(r.rows[1].cve).toBe(''); expect(r.rows[1].history[0].what).toContain('SNYK-JS-2');
    expect(r.rows[1].cvss).toBeNull();
  });
  it('SARIF: rules metadata, security-severity, level fallback, asset uri', () => {
    const sarif = JSON.stringify({ runs: [{ tool: { driver: { name: 'CodeQL', rules: [
      { id: 'CVE-2024-6387', shortDescription: { text: 'sshd race' }, properties: { 'security-severity': '8.1' }, helpUri: 'https://user:pass@example.com/help' },
      { id: 'js/xss', shortDescription: { text: 'XSS' } },
    ] } }, results: [
      { ruleId: 'CVE-2024-6387', level: 'error', message: { text: 'regreSSHion' }, locations: [{ physicalLocation: { artifactLocation: { uri: 'src/sshd.c' } } }] },
      { ruleId: 'js/xss', level: 'warning', message: { text: 'Reflected XSS' }, locations: [{ physicalLocation: { artifactLocation: { uri: 'src/app.js' } } }] },
      'garbage',
    ] }] });
    const r = findingsFromImport(sarif, [], '2027-01-01');
    expect(r.format).toBe('sarif'); expect(r.rows.length).toBe(2); expect(r.skipped.length).toBe(1);
    expect(r.rows[0]).toMatchObject({ cve: 'CVE-2024-6387', asset: 'src/sshd.c', cvss: 8.1 });
    expect(r.rows[0].evidence).not.toContain('pass'); // credentials stripped
    expect(r.rows[1].cvss).toBeNull(); expect(r.rows[1].scannerSeverity).toBe('medium');
  });
  it('unknown JSON / broken JSON / CSV dispatch', () => {
    expect(findingsFromImport('{"hello":1}', [], '2027-01-01').format).toBe('unknown');
    expect(findingsFromImport('{broken', [], '2027-01-01').rows.length).toBe(0);
    expect(findingsFromImport('CVE,Host\nCVE-2021-44228,web', [], '2027-01-01').format).toBe('csv');
    expect(detectScannerFormat({ runs: [] })).toBe('sarif');
  });
  it('safeUrl rejects unsafe schemes, strips credentials', () => {
    expect(safeUrl('javascript:alert(1)')).toBe('');
    expect(safeUrl('data:text/html,x')).toBe('');
    expect(safeUrl('https://u:p@example.com/a')).toBe('https://example.com/a');
  });
});
describe('advance v0.3.0 unknown floors + risk acceptance', () => {
  it('unknown CVSS/EPSS never sinks to P4; known-low still can', () => {
    const unknown = base({ cvss: null, epss: null, exposure: 'isolated' });
    expect(priority(unknown, DEFAULT_SLA, '2027-01-01').band).toBe('P3');
    const knownLow = base({ cvss: 2, epss: 0.0001, exposure: 'isolated' });
    expect(priority(knownLow, DEFAULT_SLA, '2027-01-01').band).toBe('P4');
    const critWord = base({ cvss: null, epss: null, scannerSeverity: 'critical', exposure: 'isolated' });
    expect(priority(critWord, DEFAULT_SLA, '2027-01-01').band).toBe('P2');
    const critNoEpss = base({ cvss: 9.8, epss: null, exposure: 'isolated' });
    expect(priority(critNoEpss, DEFAULT_SLA, '2027-01-01').band).toBe('P2');
    // inverse: once scored low with known EPSS, the floor lifts
    expect(priority({ ...unknown, cvss: 1, epss: 0.0001 }, DEFAULT_SLA, '2027-01-01').band).toBe('P4');
  });
  it('expired acceptance reopens; active stays closed; no-expiry flagged open', () => {
    const acc = base({ status: 'risk-accepted', riskAcceptedUntil: '2027-01-10' });
    expect(riskAcceptanceState(acc, '2027-01-10')).toBe('active');
    expect(riskAcceptanceState(acc, '2027-01-11')).toBe('expired');
    expect(effectiveStatus(acc, '2027-01-11')).toBe('triaged');
    expect(isOverdue({ ...acc, discovered: '2026-12-01' }, DEFAULT_SLA, '2027-01-11')).toBe(true);
    const noExp = base({ status: 'risk-accepted' });
    expect(riskAcceptanceState(noExp, '2027-01-01')).toBe('no-expiry');
    expect(queueStats([noExp], DEFAULT_SLA, '2027-01-01').open).toBe(1);
    // inverse: extending expiry closes it again
    expect(effectiveStatus({ ...acc, riskAcceptedUntil: '2027-06-01' }, '2027-01-11')).toBe('risk-accepted');
  });
});
describe('advance v0.3.0 sample purge, stats, backup, bulk intel', () => {
  it('first real import clears samples; sample import does not', () => {
    const smp = samples('2027-01-01');
    const real = base({ id: 'r1' });
    const merged = mergeRealFindings(smp, [real]);
    expect(merged.some(f => f.sample)).toBe(false); expect(merged.length).toBe(1);
    expect(mergeRealFindings([real], smp).length).toBe(smp.length + 1);
  });
  it('stats exclude samples entirely; empty real queue SLA is unknown not 100%', () => {
    const st = queueStats(samples('2027-01-01'), DEFAULT_SLA, '2027-01-01');
    expect(st).toMatchObject({ realCount: 0, open: 0, overdue: 0, slaPct: null });
    expect(st.sampleCount).toBeGreaterThan(10);
  });
  it('backup round-trip preserves new fields, drops secrets and malformed rows', () => {
    const f = base({ package: 'log4j-core', installedVersion: '2.14.1', fixedVersion: '2.17.1',
      status: 'risk-accepted', riskAcceptedUntil: '2027-03-01', scannerSeverity: 'critical',
      intelSource: 'NVD + FIRST EPSS', intelCheckedAt: '2027-01-01' });
    const text = serializeBackup({ findings: [f], sla: DEFAULT_SLA, kevChecked: '', kevFetched: '', kevIds: [], kevSource: '', kevEntries: {} }, '2027-01-01');
    const back = parseBackup(text)!;
    expect(back.dropped).toBe(0);
    expect(back.state.findings[0]).toMatchObject({ package: 'log4j-core', riskAcceptedUntil: '2027-03-01', intelCheckedAt: '2027-01-01' });
    const hostile = JSON.stringify({ findings: [{ ...f, apiKey: 'SECRET-9', token: 'SECRET-9' }, { id: 5 }, f], sla: { critical: 3 } });
    const parsed = parseBackup(hostile)!;
    expect(parsed.dropped).toBe(2); // malformed + duplicate id
    expect(JSON.stringify(parsed.state)).not.toContain('SECRET-9');
    expect(parsed.state.sla.critical).toBe(3);
    expect(parseBackup('not json')).toBeNull();
    expect(parseBackup('{"findings":"x"}')).toBeNull();
  });
  it('CSV round-trip keeps package/versions/expiry/provenance', () => {
    const f = base({ package: 'log4j-core', installedVersion: '2.14.1', fixedVersion: '2.17.1',
      status: 'risk-accepted', riskAcceptedUntil: '2027-03-01', scannerSeverity: 'critical',
      intelSource: 'NVD', intelCheckedAt: '2027-01-01' });
    const back = findingsFromCsv(findingsToCsv([f], DEFAULT_SLA), [], '2027-01-02');
    expect(back.rows[0]).toMatchObject({ package: 'log4j-core', installedVersion: '2.14.1',
      fixedVersion: '2.17.1', riskAcceptedUntil: '2027-03-01', scannerSeverity: 'critical', intelCheckedAt: '2027-01-01' });
  });
  it('bulk plan: real unique CVEs only, capped with remaining count', () => {
    const fs = [base({ id: '1' }), base({ id: '2', asset: 'b' }), base({ id: '3', cve: 'CVE-2024-6387' }),
      base({ id: '4', sample: true, cve: 'CVE-2020-0001' }), base({ id: '5', cve: '' })];
    expect(bulkRefreshPlan(fs)).toEqual({ cves: ['CVE-2021-44228', 'CVE-2024-6387'], remaining: 0 });
    expect(bulkRefreshPlan(fs, 1)).toEqual({ cves: ['CVE-2021-44228'], remaining: 1 });
  });
  it('applyIntel: unknown never overwrites known; wrong CVE/sample untouched; provenance set', () => {
    const f = base({ cvss: 10, epss: 0.5, kev: true });
    expect(applyIntel(f, emptyIntel('CVE-2021-44228'), '2027-01-01')).toBeNull();
    const intel = { ...emptyIntel('CVE-2021-44228'), epss: 0.99, kev: null, sources: ['FIRST EPSS'] };
    const out = applyIntel(f, intel, '2027-01-01')!;
    expect(out.cvss).toBe(10); expect(out.epss).toBe(0.99); expect(out.kev).toBe(true);
    expect(out.intelSource).toBe('FIRST EPSS'); expect(out.intelCheckedAt).toBe('2027-01-01');
    expect(applyIntel(f, { ...intel, cve: 'CVE-2024-6387' })).toBeNull();
    expect(applyIntel({ ...f, sample: true }, intel)).toBeNull();
  });
});
describe('advance v0.3.0 finish: CSV severity floor + mixed-sample purge', () => {
  it('CSV critical severity word stored, floors unknown-CVSS band at P2, dated source', () => {
    const csv = 'CVE,Host,Severity\nCVE-2024-6387,bastion,critical\nCVE-2020-0001,box,moderate';
    const { rows } = findingsFromCsv(csv, [], '2027-01-01');
    expect(rows[0]).toMatchObject({ cvss: null, scannerSeverity: 'critical', source: 'CSV import 2027-01-01' });
    expect(priority(rows[0], DEFAULT_SLA, '2027-01-01').band).toBe('P2');
    expect(rows[1].scannerSeverity).toBe('medium');
  });
  it('samples riding along in a real import are purged too', () => {
    const smp = samples('2027-01-01');
    const merged = mergeRealFindings([], [base({ id: 'r1' }), smp[0]]);
    expect(merged.length).toBe(1); expect(merged[0].sample).toBeFalsy();
  });
  it('hostile CSV: oversized fields capped', () => {
    const csv = 'CVE,Host,Title,Owner\nCVE-2021-44228,' + 'a'.repeat(5000) + ',' + 't'.repeat(5000) + ',' + 'o'.repeat(5000);
    const { rows } = findingsFromCsv(csv, [], '2027-01-01');
    expect(rows[0].asset.length).toBeLessThanOrEqual(300);
    expect(rows[0].title.length).toBeLessThanOrEqual(500);
    expect(rows[0].owner.length).toBeLessThanOrEqual(200);
  });
});
