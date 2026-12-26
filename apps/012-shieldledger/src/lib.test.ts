import { describe, it, expect } from 'vitest';
import { CONTROLS, sample, blank, score, gaps, grade, counts, isOverdue, parseImport, toCsv, csvEscape, validDomain, dmarcVerdict, spfVerdict, emailVerdict, resolveDmarc } from './lib';

describe('score math', () => {
  it('weights sum to 100', () => {
    expect(CONTROLS.reduce((a, c) => a + c.weight, 0)).toBe(100);
  });
  it('sample scores 51 (yes=full, partial=half, no/unknown=0)', () => {
    // 15 + 7.5 + 6 + 10 + 0 + 4 + 0 + 8 + 0 + 0 = 50.5 -> 51
    expect(score(sample(new Date('2026-12-26T00:00:00Z')))).toBe(51);
    expect(grade(51)).toBe('At risk');
  });
  it('blank (all unknown) scores 0, all-yes scores 100', () => {
    expect(score(blank())).toBe(0);
    expect(score(blank().map(c => ({ ...c, status: 'yes' as const })))).toBe(100);
    expect(score([])).toBe(0);
  });
  it('gaps ranked by lost points, ties alphabetical', () => {
    const g = gaps(sample());
    expect(g[0].lost).toBeGreaterThanOrEqual(g[1].lost);
    expect(g.map(c => c.id)).not.toContain('mfa'); // yes is not a gap
    expect(g.find(c => c.id === 'backup')!.lost).toBe(7.5); // half of 15
    expect(g.find(c => c.id === 'dmarc')!.lost).toBe(10);
  });
  it('counts and overdue (yes is never overdue)', () => {
    expect(counts(sample())).toEqual({ yes: 3, partial: 3, no: 3, unknown: 1 });
    const c = { ...blank()[0], status: 'no' as const, due: '2026-01-01' };
    expect(isOverdue(c, '2026-12-26')).toBe(true);
    expect(isOverdue({ ...c, status: 'yes' as const }, '2026-12-26')).toBe(false);
    expect(isOverdue({ ...c, due: '' }, '2026-12-26')).toBe(false);
  });
});

describe('sample data', () => {
  it('every row labelled SAMPLE with evidence, due dates relative to today', () => {
    const s = sample(new Date('2026-12-26T00:00:00Z'));
    expect(s.every(c => c.source === 'SAMPLE' && c.evidence.startsWith('SAMPLE'))).toBe(true);
    expect(s.every(c => c.due > '2026-12-26')).toBe(true); // never stale
    expect(new Set(s.map(c => c.due)).size).toBeGreaterThan(3); // staggered, not one hardcoded date
    expect(new Set(s.map(c => c.owner)).size).toBeGreaterThan(1);
  });
  it('blank has no invented evidence or owners', () => {
    expect(blank().every(c => c.status === 'unknown' && !c.evidence && !c.owner && !c.due)).toBe(true);
  });
});

describe('import', () => {
  it('csv with quoted commas', () => {
    const r = parseImport('id,status,evidence\nmfa,yes,"Okta enforced, 42/42"\ndmarc,no,missing', sample());
    expect(r.matched).toBe(2);
    expect(r.updated[0].evidence).toBe('Okta enforced, 42/42');
    expect(r.updated.find(c => c.id === 'dmarc')!.status).toBe('no');
  });
  it('negations are not read as passes', () => {
    const r = parseImport('id,status\nmfa,not compliant\nbackup,not done\npatch,non-compliant', sample());
    expect(r.updated[0].status).toBe('no');
    expect(r.updated[1].status).toBe('no');
    expect(r.updated[2].status).toBe('no');
  });
  it('unrecognised status wording is left unchanged, not guessed', () => {
    const before = sample();
    const r = parseImport('id,status\nmfa,mostly fine probably', before);
    expect(r.matched).toBe(1);
    expect(r.updated[0].status).toBe(before[0].status);
  });
  it('matches by exact name, not by id appearing in evidence text', () => {
    const r = parseImport(JSON.stringify([{ id: 'zzz', status: 'yes', evidence: 'mentions "mfa" here' }]), sample());
    expect(r.matched).toBe(0);
    const r2 = parseImport(JSON.stringify({ controls: [{ name: 'Incident response plan', status: 'partial' }] }), sample());
    expect(r2.matched).toBe(1);
    expect(r2.updated.find(c => c.id === 'incident')!.status).toBe('partial');
  });
});

describe('csv export', () => {
  it('formula guard and quoting', () => {
    expect(csvEscape('=cmd')).toBe("'=cmd");
    expect(csvEscape('  @SUM(A1)')).toContain("'  @SUM");
    expect(csvEscape('a,"b"')).toBe('"a,""b"""');
    expect(csvEscape('line1\nline2')).toBe('"line1\nline2"');
    const c = sample(); c[0].evidence = '=cmd';
    expect(toCsv(c)).toContain("'=cmd");
  });
});

describe('DMARC/SPF live-check states', () => {
  const ok = (txt: string[]) => ({ status: 0, txt });
  it('enforced DMARC = yes, p=none = partial, missing = no', () => {
    expect(dmarcVerdict(ok(['"v=DMARC1; p=reject; rua=mailto:d@example.com"'])).status).toBe('yes');
    expect(dmarcVerdict(ok(['v=DMARC1; p=quarantine'])).status).toBe('yes');
    expect(dmarcVerdict(ok(['v=DMARC1; p=none'])).status).toBe('partial');
    expect(dmarcVerdict(ok([])).status).toBe('no');
    expect(dmarcVerdict(ok(['v=spf1 -all'])).status).toBe('no'); // other TXT is not DMARC
    expect(dmarcVerdict({ status: 3, txt: [] }).status).toBe('no'); // NXDOMAIN = missing
  });
  it('lookup failure = unknown, never missing', () => {
    expect(dmarcVerdict({ status: 2, txt: [] }).status).toBe('unknown'); // SERVFAIL
    expect(dmarcVerdict({ status: -1, txt: [] }).status).toBe('unknown'); // truncated/transport
    expect(spfVerdict({ status: 2, txt: [] }).status).toBe('unknown');
    expect(emailVerdict({ status: 2, txt: [] }, ok(['v=spf1 -all'])).status).toBe('unknown');
  });
  it('combined: both enforced = yes, DMARC missing = no even with SPF', () => {
    expect(emailVerdict(ok(['v=DMARC1; p=reject']), ok(['v=spf1 include:_spf.google.com -all'])).status).toBe('yes');
    expect(emailVerdict(ok([]), ok(['v=spf1 -all'])).status).toBe('no');
    expect(emailVerdict(ok(['v=DMARC1; p=reject']), ok([])).status).toBe('partial');
    expect(emailVerdict(ok(['v=DMARC1; p=none']), ok(['v=spf1 -all'])).status).toBe('partial');
    expect(spfVerdict(ok(['v=spf1 +all'])).status).toBe('partial');
  });
  it('multiple DMARC/SPF records are invalid, pct<100 is partial', () => {
    expect(dmarcVerdict(ok(['v=DMARC1; p=reject', 'v=DMARC1; p=none'])).status).toBe('partial');
    expect(dmarcVerdict(ok(['v=DMARC1; p=reject; pct=50'])).status).toBe('partial');
    expect(dmarcVerdict(ok(['v=DMARC1; p=reject; pct=100'])).status).toBe('yes');
    expect(spfVerdict(ok(['v=spf1 -all', 'v=spf1 ~all'])).status).toBe('partial');
  });
  it('DMARC inherits from parent domain; failure stops as unknown', async () => {
    const fake = async (name: string) => name === '_dmarc.example.com'
      ? ok(['v=DMARC1; p=reject']) : { status: 3, txt: [] };
    const r = await resolveDmarc('mail.example.com', fake);
    expect(r.inheritedFrom).toBe('example.com');
    expect(dmarcVerdict(r.answer).status).toBe('yes');
    const none = await resolveDmarc('mail.example.com', async () => ({ status: 3, txt: [] }));
    expect(dmarcVerdict(none.answer).status).toBe('no'); // every parent checked: genuinely missing
    const failed = await resolveDmarc('mail.example.com', async () => ({ status: 2, txt: [] }));
    expect(dmarcVerdict(failed.answer).status).toBe('unknown'); // never claim missing on failure
  });
  it('domain validation strips scheme/path, rejects junk', () => {
    expect(validDomain('https://Example.com/login')).toBe('example.com');
    expect(validDomain('yourcompany.co.uk')).toBe('yourcompany.co.uk');
    expect(validDomain('not a domain')).toBeNull();
    expect(validDomain('localhost')).toBeNull();
    expect(validDomain('')).toBeNull();
    expect(validDomain('-bad.com')).toBeNull();
  });
});
