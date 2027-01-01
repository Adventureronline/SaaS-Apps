import { describe, it, expect } from 'vitest';
import {
  TrustItem, VERSION, findings, readiness, exportHtml, parseStatus, itemsCsv, sampleItems,
  effectiveStatus, safeHref, publishBlockers, canPublish, isPublishable, expiryState,
  isValidDate, parseImport, mergeImport, addRealItem, clearSample, serializeBackup,
  makeBackup, normalizeLoaded, deriveStatusUrl, fetchStatus,
} from './lib';
const now = new Date('2026-12-27T00:00:00Z');
const real = (over: Partial<TrustItem> = {}): TrustItem => ({
  id: 'r1', kind: 'certification', title: 'SOC 2 Type II', detail: 'Report under NDA.',
  owner: 'Security', status: 'published', evidenceUrl: 'https://example.com/soc2',
  expires: '2027-06-01', region: 'Global', source: 'manual', ...over,
});

describe('sample discipline', () => {
  it('every sample item is labelled SAMPLE and flagged sample', () => {
    const s = sampleItems();
    expect(s).toHaveLength(8);
    for (const i of s) { expect(i.sample).toBe(true); expect(i.title).toMatch(/\(SAMPLE\)$/); }
  });
  it('sample never in readiness/totals/exports; readiness unknown (null) not 0', () => {
    const s = sampleItems();
    expect(readiness(s, now)).toBeNull();
    expect(readiness([], now)).toBeNull();
    const html = exportHtml('Acme', s, [], now);
    expect(html).not.toContain('SAMPLE');
    expect(itemsCsv(s)).not.toContain('SAMPLE');
    expect(itemsCsv(s).trim().split('\n')).toHaveLength(1); // header only
    expect(makeBackup('Acme', s).items).toHaveLength(0);
    expect(findings(s, now)).toHaveLength(0);
  });
  it('first real add/import auto-clears sample; clear-sample works', () => {
    const s = sampleItems();
    const added = addRealItem(s, real({ status: 'draft' }));
    expect(added.clearedSample).toBe(8);
    expect(added.items).toHaveLength(1);
    const merged = mergeImport(s, [real({ id: 'x' })]);
    expect(merged.clearedSample).toBe(8);
    expect(merged.items.every(i => !i.sample)).toBe(true);
    expect(clearSample(s)).toHaveLength(0);
    // importing only sample does not clear existing real data
    const keep = mergeImport([real()], sampleItems());
    expect(keep.items.some(i => !i.sample)).toBe(true);
  });
  it('legacy persisted sample (unlabelled titles) migrates to labelled SAMPLE', () => {
    const loaded = normalizeLoaded({
      company: 'Acme Cloud (SAMPLE)',
      items: [
        { id: '1', kind: 'control', title: 'Encryption in transit & at rest', detail: '', owner: 'Platform', status: 'published', evidenceUrl: 'https://example.com/e', expires: '', region: '' },
        { id: '2', kind: 'control', title: 'MFA enforced for staff', detail: '', owner: 'IT', status: 'published', evidenceUrl: '', expires: '', region: '' },
      ],
    });
    for (const i of loaded.items) { expect(i.sample).toBe(true); expect(i.title).toMatch(/\(SAMPLE\)$/); }
    expect(readiness(loaded.items, now)).toBeNull();
  });
});

describe('unsafe hrefs', () => {
  it('safeHref allows only http/https', () => {
    expect(safeHref('https://example.com/x')).toBe('https://example.com/x');
    expect(safeHref('http://example.com')).toBe('http://example.com/');
    for (const bad of [
      'javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,<script>1</script>',
      'vbscript:msgbox', 'file:///etc/passwd', '//evil.example.com', '/relative',
      'https://user:pass@example.com/', 'java\tscript:alert(1)', ' https://exa mple.com', '',
    ]) expect(safeHref(bad), bad).toBeNull();
  });
  it('javascript: evidence never becomes an href in exported HTML', () => {
    const evil = real({ evidenceUrl: 'javascript:alert(document.domain)' });
    const html = exportHtml('Acme', [evil], [], now);
    expect(html).not.toContain('href="javascript:');
    expect(html).not.toContain('SOC 2 Type II'); // blocked from export entirely
    expect(publishBlockers(evil, now).join(' ')).toMatch(/not a safe http\/https/);
    expect(effectiveStatus(evil, now)).toBe('blocked');
    const data = real({ evidenceUrl: 'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==' });
    expect(exportHtml('Acme', [data], [], now)).not.toContain('href="data:');
  });
});

describe('expiry: unknown/invalid never passes', () => {
  it('strict date validation', () => {
    expect(isValidDate('2027-02-28')).toBe(true);
    for (const bad of ['', 'garbage', '2027-13-01', '2027-02-30', '27-01-01', '2027/01/01', '2027-1-1'])
      expect(isValidDate(bad), bad).toBe(false);
  });
  it('invalid/unknown/expired expiry blocks publish and export, needs fix', () => {
    for (const expires of ['', 'not-a-date', '2027-02-30', '2020-01-01']) {
      const i = real({ expires });
      expect(canPublish(i, now), expires).toBe(false);
      expect(isPublishable(i, now)).toBe(false);
      expect(exportHtml('Acme', [i], [], now)).not.toContain('SOC 2 Type II');
      expect(readiness([i], now)).toBe(0); // real item, genuinely 0% ready
    }
    expect(expiryState(real({ expires: '' }), now)).toBe('unknown');
    expect(expiryState(real({ expires: 'junk' }), now)).toBe('invalid');
    expect(effectiveStatus(real({ expires: 'junk' }), now)).toBe('unknown-expiry');
    expect(effectiveStatus(real({ expires: '2020-01-01' }), now)).toBe('expired');
    const f = findings([real({ expires: 'junk' })], now);
    expect(f.some(x => x.level === 'high' && /invalid expiry/.test(x.text))).toBe(true);
    const f2 = findings([real({ expires: '' })], now);
    expect(f2.some(x => /unknown/.test(x.text))).toBe(true);
  });
});

describe('publish gate', () => {
  it('inverse: evidence+valid expiry publishes; missing either blocks with reasons', () => {
    expect(canPublish(real(), now)).toBe(true);
    expect(publishBlockers(real(), now)).toEqual([]);
    expect(publishBlockers(real({ evidenceUrl: '' }), now).join(' ')).toMatch(/no evidence/);
    expect(publishBlockers(real({ sample: true }), now).join(' ')).toMatch(/SAMPLE/);
    expect(readiness([real()], now)).toBe(100);
    expect(readiness([real(), real({ id: '2', title: 'Draft ctl', status: 'draft' })], now)).toBe(50);
  });
  it('export contains only publishable, escaped, with provenance', () => {
    const html = exportHtml('<Acme & Co>', [
      real(), real({ id: '2', title: 'Draft thing', status: 'draft' }),
      real({ id: '3', title: 'No evidence', evidenceUrl: '' }),
    ], [{ name: 'GitHub', indicator: 'none', description: 'All Systems Operational', source: 'https://www.githubstatus.com/api/v2/status.json', checkedAt: '2026-12-27T10:00:00.000Z' }], now);
    expect(html).toContain('&lt;Acme &amp; Co&gt;');
    expect(html).toContain('SOC 2 Type II');
    expect(html).not.toContain('Draft thing');
    expect(html).not.toContain('No evidence');
    expect(html).toContain('checked 2026-12-27T10:00:00.000Z');
    expect(html).toContain('https://www.githubstatus.com/api/v2/status.json');
    expect(html).toContain(`TrustFolio v${VERSION}`);
  });
});

describe('import / backup round-trip / dedupe', () => {
  it('own JSON backup re-imports identically (round-trip), sample excluded, no keys', () => {
    const items = [real(), real({ id: '2', kind: 'subprocessor', title: 'Host, Inc. "EU"', evidenceUrl: 'https://example.com/dpa', region: 'EU' })];
    const backup = serializeBackup('Acme', [...items, ...sampleItems()], ['https://status.example.com'], now);
    expect(backup).not.toContain('SAMPLE');
    expect(backup).not.toMatch(/apiKey|token|secret/i);
    const parsed = parseImport(backup, 'trustfolio-backup.json', now);
    expect(parsed.company).toBe('Acme');
    expect(parsed.items).toHaveLength(2);
    expect(parsed.items[0]).toMatchObject({ title: 'SOC 2 Type II', status: 'published', evidenceUrl: 'https://example.com/soc2', expires: '2027-06-01' });
    expect(parsed.statusUrls).toEqual(['https://status.example.com/api/v2/status.json']);
    // re-import into the same folio: all duplicates, nothing added
    const again = mergeImport(items, parsed.items);
    expect(again.added).toBe(0); expect(again.skipped).toBe(2);
    const twice = mergeImport(again.items, parsed.items);
    expect(twice.added).toBe(0);
  });
  it('CSV import incl. quoted commas; own CSV export re-imports; dedupe', () => {
    const csv = 'kind,title,detail,owner,status,evidence,expires,region\n' +
      'control,"MFA, enforced","Say ""yes"" to MFA",IT,published,https://example.com/mfa,2027-09-01,\n' +
      'policy,IR policy,72h notify,Security,draft,,2027-01-01,\n';
    const parsed = parseImport(csv, 'items.csv', now);
    expect(parsed.items).toHaveLength(2);
    expect(parsed.items[0].title).toBe('MFA, enforced');
    expect(parsed.items[0].detail).toBe('Say "yes" to MFA');
    expect(parsed.items[0].status).toBe('published');
    const exported = itemsCsv(parsed.items);
    const re = parseImport(exported, 'x.csv', now);
    expect(mergeImport(parsed.items, re.items).added).toBe(0);
  });
  it('hostile import: published-without-evidence / unsafe / bad expiry downgraded to draft, secrets dropped', () => {
    const hostile = JSON.stringify({ company: 'Evil', apiKey: 'sk-live-123', items: [
      { kind: 'certification', title: 'Fake SOC2', status: 'published', evidenceUrl: '', expires: '2027-01-01', token: 'abc' },
      { kind: 'control', title: 'XSS ctl', status: 'published', evidenceUrl: 'javascript:alert(1)', expires: '2027-01-01' },
      { kind: 'control', title: 'Bad date ctl', status: 'published', evidenceUrl: 'https://example.com', expires: 'whenever' },
      { kind: 'banana', title: 'Odd kind', status: 'draft' },
      { title: '' },
    ] });
    const parsed = parseImport(hostile, 'x.json', now);
    expect(parsed.items).toHaveLength(4);
    expect(parsed.items.every(i => i.status === 'draft')).toBe(true);
    expect(JSON.stringify(parsed)).not.toContain('sk-live-123');
    expect(JSON.stringify(parsed.items)).not.toContain('"token"');
    expect(parsed.notes.join(' ')).toMatch(/publish blocked/);
    expect(parseImport('{broken', 'x.json', now).items).toHaveLength(0);
    expect(parseImport('', 'x.csv', now).items).toHaveLength(0);
  });
  it('csv formula guard on export', () => {
    expect(itemsCsv([real({ title: '=cmd' })])).toContain('"\'=cmd"');
  });
});

describe('live status', () => {
  it('parseStatus never guesses operational', () => {
    expect(parseStatus({ status: { indicator: 'none', description: 'All Systems Operational' } }).indicator).toBe('none');
    expect(parseStatus({}).indicator).toBe('unknown');
    expect(parseStatus({ status: { indicator: 'banana' } }).indicator).toBe('unknown');
  });
  it('custom Statuspage URL: https only, derives /api/v2/status.json', () => {
    expect(deriveStatusUrl('https://status.example.com')).toBe('https://status.example.com/api/v2/status.json');
    expect(deriveStatusUrl('https://status.example.com/')).toBe('https://status.example.com/api/v2/status.json');
    expect(deriveStatusUrl('https://status.example.com/api/v2/status.json')).toBe('https://status.example.com/api/v2/status.json');
    for (const bad of ['http://status.example.com', 'javascript:alert(1)', 'data:text/html,x',
      'https://user:pass@status.example.com', 'not a url', ''])
      expect(deriveStatusUrl(bad), bad).toBeNull();
  });
  it('fetch failure = unknown with source + checked-at; success carries provenance', async () => {
    const fail = await fetchStatus('Example', 'https://status.example.com/api/v2/status.json',
      (async () => { throw new Error('offline'); }) as any, now);
    expect(fail.indicator).toBe('unknown');
    expect(fail.source).toContain('status.example.com');
    expect(fail.checkedAt).toBe(now.toISOString());
    const ok = await fetchStatus('Example', 'https://status.example.com/api/v2/status.json',
      (async () => ({ ok: true, json: async () => ({ status: { indicator: 'minor', description: 'Degraded' } }) })) as any, now);
    expect(ok).toMatchObject({ indicator: 'minor', checkedAt: now.toISOString() });
    const http500 = await fetchStatus('Example', 'https://x.example.com/api/v2/status.json',
      (async () => ({ ok: false, status: 500, json: async () => ({}) })) as any, now);
    expect(http500.indicator).toBe('unknown');
  });
});
