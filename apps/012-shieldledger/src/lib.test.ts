import { describe, it, expect } from 'vitest';
import {
  VERSION, CONTROLS, sample, blank, score, gaps, grade, counts, categoryScores, isOverdue,
  parseImport, toCsv, csvEscape, validDomain, dmarcVerdict, spfVerdict, emailVerdict,
  resolveDmarc, freshness, contribution, assessmentSummary, isSample, purgeSample,
  updateControl, makeBackup, parseBackup, addSnapshot, caaVerdict, mtaStsVerdict,
  dnssecVerdict, headersVerdict, tlsVerdict, attachSuggestion, confirmSuggestion,
  dismissSuggestion, Suggestion,
} from './lib';

const TODAY = '2027-01-01';
const fresh = (cs = blank()) => cs.map(c => ({ ...c, evidenceDate: '2026-12-15' }));

describe('score math', () => {
  it('weights sum to 100 and every control maps to both frameworks (indicative)', () => {
    expect(CONTROLS.reduce((a, c) => a + c.weight, 0)).toBe(100);
    expect(CONTROLS).toHaveLength(10);
    expect(CONTROLS.every(c => c.cyberEssentials.length > 3 && /^[A-Z]{2}\.[A-Z]{2}/.test(c.nistCsf))).toBe(true);
  });
  it('sample scores 51 (yes=full, partial=half, no/unknown=0, fresh evidence)', () => {
    expect(score(sample(new Date('2026-12-26T00:00:00Z')), '2026-12-26')).toBe(51);
    expect(grade(51)).toBe('At risk');
  });
  it('blank / all-unknown = not assessed (null), NEVER 0 / Exposed', () => {
    expect(score(blank(), TODAY)).toBeNull();
    expect(score([], TODAY)).toBeNull();
    expect(grade(score(blank(), TODAY))).toBe('Not assessed');
    expect(grade(null)).toBe('Not assessed');
    expect(categoryScores(blank(), TODAY).every(c => c.score === null)).toBe(true);
    expect(assessmentSummary(blank(), TODAY)).toMatchObject({ score: null, assessedWeight: 0, unknownWeight: 100 });
  });
  it('inverse: all-"no" is a real assessment and legitimately scores 0 / Exposed', () => {
    const allNo = fresh().map(c => ({ ...c, status: 'no' as const }));
    expect(score(allNo, TODAY)).toBe(0);
    expect(grade(score(allNo, TODAY))).toBe('Exposed');
    const oneNo = blank().map((c, i) => i === 0 ? { ...c, status: 'no' as const, evidenceDate: TODAY } : c);
    expect(score(oneNo, TODAY)).toBe(0); // assessed, floor score; rest unknown, not failed
    expect(assessmentSummary(oneNo, TODAY).unknownWeight).toBe(85);
  });
  it('all-yes fresh = 100; all-yes undated = 50 (freshness unknown, not fresh)', () => {
    expect(score(fresh().map(c => ({ ...c, status: 'yes' as const })), TODAY)).toBe(100);
    expect(score(blank().map(c => ({ ...c, status: 'yes' as const })), TODAY)).toBe(50);
  });
  it('gaps ranked by lost points; stale yes is a gap, fresh yes is not', () => {
    const g = gaps(sample(new Date('2026-12-26T00:00:00Z')), '2026-12-26');
    expect(g[0].lost).toBeGreaterThanOrEqual(g[1].lost);
    expect(g.map(c => c.id)).not.toContain('mfa');
    expect(g.find(c => c.id === 'backup')!.lost).toBe(7.5);
    const staleYes = fresh().map(c => c.id === 'mfa'
      ? { ...c, status: 'yes' as const, evidenceDate: '2020-01-01' } : c);
    expect(gaps(staleYes, TODAY).find(c => c.id === 'mfa')).toMatchObject({ lost: 7.5, freshness: 'stale' });
  });
  it('counts and overdue (yes is never overdue)', () => {
    expect(counts(sample())).toEqual({ yes: 3, partial: 3, no: 3, unknown: 1 });
    const c = { ...blank()[0], status: 'no' as const, due: '2026-01-01' };
    expect(isOverdue(c, '2026-12-26')).toBe(true);
    expect(isOverdue({ ...c, status: 'yes' as const }, '2026-12-26')).toBe(false);
    expect(isOverdue({ ...c, due: '' }, '2026-12-26')).toBe(false);
  });
});

describe('evidence staleness', () => {
  const at = (evidenceDate: string) => freshness({ evidenceDate }, TODAY);
  it('boundary: 365 days old is fresh, 366 is stale', () => {
    expect(at('2026-01-01')).toBe('fresh'); // exactly 365 days before 2027-01-01
    expect(at('2025-12-31')).toBe('stale'); // 366 days
    expect(at(TODAY)).toBe('fresh');
  });
  it('unknown / invalid / future date = unknown freshness, never fresh', () => {
    expect(at('')).toBe('unknown');
    expect(at('not-a-date')).toBe('unknown');
    expect(at('2026-02-30')).toBe('unknown'); // impossible date
    expect(at('2027-06-01')).toBe('unknown'); // future-dated
  });
  it('stale and undated contributions halve; no/unknown stay 0', () => {
    const base = { ...blank()[0], status: 'yes' as const }; // weight 15
    expect(contribution({ ...base, evidenceDate: '2026-12-01' }, TODAY)).toBe(15);
    expect(contribution({ ...base, evidenceDate: '2025-01-01' }, TODAY)).toBe(7.5);
    expect(contribution({ ...base, evidenceDate: '' }, TODAY)).toBe(7.5);
    expect(contribution({ ...base, status: 'partial', evidenceDate: '2025-01-01' }, TODAY)).toBe(3.75);
    expect(contribution({ ...base, status: 'no', evidenceDate: '2026-12-01' }, TODAY)).toBe(0);
    expect(contribution({ ...base, status: 'unknown', evidenceDate: '2026-12-01' }, TODAY)).toBe(0);
  });
});

describe('sample data and purge', () => {
  it('every row labelled SAMPLE with fresh evidence dates relative to today', () => {
    const s = sample(new Date('2026-12-26T00:00:00Z'));
    expect(s.every(c => c.source === 'SAMPLE' && c.evidence.startsWith('SAMPLE'))).toBe(true);
    expect(s.every(c => c.due > '2026-12-26' && freshness(c, '2026-12-26') === 'fresh')).toBe(true);
    expect(isSample(s)).toBe(true);
    expect(isSample(blank())).toBe(false);
  });
  it('purgeSample blanks sample rows, keeps real rows untouched', () => {
    const mixed = sample().map((c, i) => i === 0
      ? { ...c, source: 'manual', status: 'yes' as const, evidence: 'real' } : c);
    const out = purgeSample(mixed);
    expect(isSample(out)).toBe(false);
    expect(out[0].evidence).toBe('real');
    expect(out.slice(1).every(c => c.status === 'unknown' && !c.evidence && !c.owner)).toBe(true);
    expect(score(out, TODAY)).toBe(15); // only the real mfa yes counts; sample points are gone
  });
  it('first real import purges SAMPLE instead of merging over it', () => {
    const r = parseImport('id,status,evidence,evidence_date\nmfa,yes,Okta 42/42,2026-12-20', sample());
    expect(r).toMatchObject({ matched: 1, purgedSample: true });
    expect(isSample(r.updated)).toBe(false);
    expect(r.updated.filter(c => c.id !== 'mfa').every(c => c.status === 'unknown' && !c.evidence)).toBe(true);
    expect(score(r.updated, TODAY)).toBe(15); // sample's other 36 points are gone
  });
  it('a no-match import changes nothing and does not purge', () => {
    const before = sample();
    const r = parseImport('id,status\nzzz,yes', before);
    expect(r.matched).toBe(0);
    expect(r.updated).toBe(before);
  });
  it('first real edit purges SAMPLE; sample text is never adopted as evidence', () => {
    const out = updateControl(sample(), 'dmarc', { status: 'partial' }, new Date('2027-01-01T10:00:00Z'));
    expect(isSample(out)).toBe(false);
    const d = out.find(c => c.id === 'dmarc')!;
    expect(d).toMatchObject({ status: 'partial', evidence: '', owner: '', source: 'manual', evidenceDate: TODAY });
    expect(out.filter(c => c.id !== 'dmarc').every(c => c.status === 'unknown')).toBe(true);
    // append-typing into a pre-filled sample field keeps only the new text
    const s = sample();
    const typed = updateControl(s, 'mfa', { evidence: s[0].evidence + ' verified by me' });
    expect(typed[0].evidence).toBe('verified by me');
    const pasted = updateControl(s, 'mfa', { evidence: 'SAMPLE — copied wholesale' });
    expect(pasted[0].evidence).toBe('');
  });
  it('edit-in-place on real data preserves other fields, stamps provenance', () => {
    const real = fresh().map(c => c.id === 'mfa'
      ? { ...c, status: 'yes' as const, evidence: 'Okta', owner: 'IT', source: 'manual' } : c);
    const out = updateControl(real, 'mfa', { owner: 'Security' }, new Date('2027-01-01T09:00:00Z'));
    expect(out[0]).toMatchObject({ owner: 'Security', evidence: 'Okta', status: 'yes', checkedAt: '2027-01-01T09:00:00.000Z' });
    expect(updateControl(real, 'nope', { owner: 'x' })).toBe(real);
  });
});

describe('import', () => {
  it('csv with quoted commas; evidence_date honoured, missing date stays undated', () => {
    const r = parseImport('id,status,evidence,evidence_date\nmfa,yes,"Okta enforced, 42/42",2026-12-20\ndmarc,no,missing,', blank());
    expect(r.matched).toBe(2);
    expect(r.updated[0]).toMatchObject({ evidence: 'Okta enforced, 42/42', evidenceDate: '2026-12-20', source: 'imported' });
    expect(r.updated.find(c => c.id === 'dmarc')!.evidenceDate).toBe('');
    expect(r.updated[0].checkedAt).not.toBe(''); // provenance
  });
  it('duplicate rows dedupe (last wins, counted once); re-import is idempotent', () => {
    const csv = 'id,status,evidence_date\nmfa,no,2026-12-01\nmfa,yes,2026-12-20\nbackup,partial,2026-12-20';
    const r = parseImport(csv, blank());
    expect(r).toMatchObject({ matched: 2, duplicates: 1 });
    expect(r.updated[0].status).toBe('yes');
    const again = parseImport(csv, r.updated);
    expect(score(again.updated, TODAY)).toBe(score(r.updated, TODAY));
    expect(again.updated.map(c => c.status)).toEqual(r.updated.map(c => c.status));
  });
  it('negations are not read as passes; unrecognised wording never guessed', () => {
    const r = parseImport('id,status\nmfa,not compliant\nbackup,not done\npatch,non-compliant', blank());
    expect(r.updated.slice(0, 3).map(c => c.status)).toEqual(['no', 'no', 'no']);
    const r2 = parseImport('id,status\nmfa,mostly fine probably', blank());
    expect(r2.updated[0].status).toBe('unknown'); // stays unassessed, not a pass/fail
  });
  it('matches by exact name, not by id appearing in evidence text', () => {
    const r = parseImport(JSON.stringify([{ id: 'zzz', status: 'yes', evidence: 'mentions "mfa" here' }]), blank());
    expect(r.matched).toBe(0);
    const r2 = parseImport(JSON.stringify({ controls: [{ name: 'Incident response plan', status: 'partial' }] }), blank());
    expect(r2.matched).toBe(1);
    expect(r2.updated.find(c => c.id === 'incident')!.status).toBe('partial');
  });
  it('invalid evidence dates in import become undated, never fresh', () => {
    const r = parseImport('id,status,evidence_date\nmfa,yes,2026-02-30', blank());
    expect(r.updated[0].evidenceDate).toBe('');
    expect(freshness(r.updated[0], TODAY)).toBe('unknown');
  });
});

describe('export and backup', () => {
  it('csv: formula guard, unsafe schemes, secret redaction, sample + framework labelled', () => {
    expect(csvEscape('=cmd')).toBe("'=cmd");
    expect(csvEscape('javascript:alert(1)')).toBe("'javascript:alert(1)");
    expect(csvEscape('api_key=supersecret123')).not.toContain('supersecret123');
    expect(csvEscape('Bearer abcdefgh12345678')).not.toContain('abcdefgh12345678');
    const c = fresh().map(x => x.id === 'mfa'
      ? { ...x, status: 'yes' as const, evidence: '=cmd password=hunter2secret' } : x);
    const csv = toCsv(c, TODAY);
    expect(csv).toContain("'=cmd");
    expect(csv).not.toContain('hunter2secret');
    expect(csv).toContain('cyber_essentials_indicative');
    expect(csv).toContain('PR.AA');
    const sampleCsv = toCsv(sample(), TODAY);
    expect(sampleCsv).toContain('SAMPLE');
    expect(sampleCsv.split('\n')[1]).toContain(',SAMPLE,'); // source column labels every row
  });
  it('backup round-trip restores controls, dates, suggestion and snapshots exactly', () => {
    const sug: Suggestion = {
      status: 'partial', detail: 'DMARC p=none', source: 'live DNS via Cloudflare DNS-over-HTTPS (x.com)',
      checkedAt: '2027-01-01T08:00:00.000Z',
      items: [{ id: 'caa', label: 'CAA', status: 'no', detail: 'none', source: 'DoH', checkedAt: '2027-01-01T08:00:00.000Z' }],
    };
    let cs = fresh().map(c => c.id === 'mfa' ? { ...c, status: 'yes' as const, evidence: 'Okta', owner: 'IT' } : c);
    cs = attachSuggestion(cs, 'dmarc', sug);
    const snaps = addSnapshot([], TODAY, score(cs, TODAY));
    const backup = makeBackup(cs, snaps, new Date('2027-01-01T09:00:00Z'));
    expect(backup).toMatchObject({ app: 'ShieldScore', version: VERSION, sample: false });
    const restored = parseBackup(JSON.stringify(backup))!;
    expect(restored.cs).toEqual(cs);
    expect(restored.snaps).toEqual(snaps);
    expect(score(restored.cs, TODAY)).toBe(score(cs, TODAY));
  });
  it('restore dedupes controls/snapshots, drops junk, rejects non-backups', () => {
    const dup = JSON.stringify({
      app: 'ShieldScore',
      cs: [
        { id: 'mfa', status: 'no' }, { id: 'mfa', status: 'yes', evidenceDate: '2026-12-20' },
        { id: 'evil', status: 'yes' }, { id: 'backup', status: 'mostly' },
      ],
      snaps: [{ date: TODAY, score: 10 }, { date: TODAY, score: 42 }, { date: 'junk', score: 5 }],
    });
    const r = parseBackup(dup)!;
    expect(r.cs).toHaveLength(10);
    expect(r.cs[0].status).toBe('yes');
    expect(r.cs.find(c => c.id === 'backup')!.status).toBe('unknown'); // invalid -> unknown, not guessed
    expect(r.snaps).toEqual([{ date: TODAY, score: 42 }]);
    expect(parseBackup('not json')).toBeNull();
    expect(parseBackup(JSON.stringify({ app: 'OtherApp', cs: [{ id: 'mfa' }] }))).toBeNull();
    expect(parseBackup(JSON.stringify({ cs: [] }))).toBeNull();
    // sample backup stays labelled sample after restore
    expect(parseBackup(JSON.stringify(makeBackup(sample(), [])))!.sample).toBe(true);
  });
  it('snapshots: null score records nothing; same day replaces', () => {
    expect(addSnapshot([], TODAY, null)).toEqual([]);
    const s1 = addSnapshot([], TODAY, 40);
    expect(addSnapshot(s1, TODAY, 55)).toEqual([{ date: TODAY, score: 55 }]);
  });
});

describe('DMARC/SPF live-check states', () => {
  const ok = (txt: string[]) => ({ status: 0, txt });
  it('enforced DMARC = yes, p=none = partial, missing = no', () => {
    expect(dmarcVerdict(ok(['"v=DMARC1; p=reject; rua=mailto:d@example.com"'])).status).toBe('yes');
    expect(dmarcVerdict(ok(['v=DMARC1; p=none'])).status).toBe('partial');
    expect(dmarcVerdict(ok([])).status).toBe('no');
    expect(dmarcVerdict({ status: 3, txt: [] }).status).toBe('no');
  });
  it('lookup failure = unknown, never missing', () => {
    expect(dmarcVerdict({ status: 2, txt: [] }).status).toBe('unknown');
    expect(spfVerdict({ status: -1, txt: [] }).status).toBe('unknown');
    expect(emailVerdict({ status: 2, txt: [] }, ok(['v=spf1 -all'])).status).toBe('unknown');
  });
  it('combined verdicts and record-count traps', () => {
    expect(emailVerdict(ok(['v=DMARC1; p=reject']), ok(['v=spf1 -all'])).status).toBe('yes');
    expect(emailVerdict(ok([]), ok(['v=spf1 -all'])).status).toBe('no');
    expect(dmarcVerdict(ok(['v=DMARC1; p=reject', 'v=DMARC1; p=none'])).status).toBe('partial');
    expect(dmarcVerdict(ok(['v=DMARC1; p=reject; pct=50'])).status).toBe('partial');
    expect(spfVerdict(ok(['v=spf1 +all'])).status).toBe('partial');
  });
  it('DMARC inherits from parent; failure stops as unknown', async () => {
    const fake = async (name: string) => name === '_dmarc.example.com'
      ? ok(['v=DMARC1; p=reject']) : { status: 3, txt: [] };
    const r = await resolveDmarc('mail.example.com', fake);
    expect(r.inheritedFrom).toBe('example.com');
    const failed = await resolveDmarc('mail.example.com', async () => ({ status: 2, txt: [] }));
    expect(dmarcVerdict(failed.answer).status).toBe('unknown');
  });
  it('domain validation strips scheme/path, rejects junk', () => {
    expect(validDomain('https://Example.com/login')).toBe('example.com');
    expect(validDomain('not a domain')).toBeNull();
    expect(validDomain('localhost')).toBeNull();
  });
});

describe('auto-evidence signals and suggestion flow', () => {
  const ok = (records: string[], ad = false) => ({ status: 0, txt: records, records, ad });
  it('CAA / MTA-STS / DNSSEC: present, missing, and failed=unknown', () => {
    expect(caaVerdict(ok(['0 issue "letsencrypt.org"'])).status).toBe('yes');
    expect(caaVerdict(ok([])).status).toBe('no');
    expect(caaVerdict({ status: 2, txt: [] }).status).toBe('unknown');
    expect(mtaStsVerdict(ok(['v=STSv1; id=20270101'])).status).toBe('yes');
    expect(mtaStsVerdict(ok([])).status).toBe('no');
    expect(mtaStsVerdict({ status: -1, txt: [] }).status).toBe('unknown');
    expect(dnssecVerdict(ok(['256 3 13 abc'], true)).status).toBe('yes');
    expect(dnssecVerdict(ok(['256 3 13 abc'], false)).status).toBe('partial');
    expect(dnssecVerdict(ok([], false)).status).toBe('no');
    expect(dnssecVerdict({ status: 2, txt: [] }).status).toBe('unknown');
  });
  it('headers/TLS: failed fetch = unknown never fail; unreadable headers not claimed missing', () => {
    expect(headersVerdict({ ok: false }).status).toBe('unknown');
    expect(tlsVerdict({ ok: false }).status).toBe('unknown');
    expect(tlsVerdict({ ok: true }).status).toBe('yes');
    expect(headersVerdict({ ok: true, headers: {} }).status).toBe('unknown');
    expect(headersVerdict({ ok: true, headers: { 'Strict-Transport-Security': 'max-age=31536000' } }).status).toBe('partial');
    expect(headersVerdict({
      ok: true,
      headers: {
        'strict-transport-security': 'max-age=1', 'content-security-policy': "default-src 'self'",
        'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY',
      },
    }).status).toBe('yes');
  });
  it('suggestion never overwrites human attestation until confirmed; dismiss keeps it', () => {
    const human = fresh().map(c => c.id === 'dmarc'
      ? { ...c, status: 'yes' as const, evidence: 'Verified in registrar console', source: 'manual' } : c);
    const sug: Suggestion = {
      status: 'no', detail: 'No DMARC record', source: 'live DNS via Cloudflare DNS-over-HTTPS (x.com)',
      checkedAt: '2027-01-01T08:00:00.000Z',
      items: [{ id: 'caa', label: 'CAA', status: 'yes', detail: 'restricted', source: 'DoH', checkedAt: '2027-01-01T08:00:00.000Z' }],
    };
    const attached = attachSuggestion(human, 'dmarc', sug);
    expect(attached.find(c => c.id === 'dmarc')).toMatchObject({ status: 'yes', evidence: 'Verified in registrar console' });
    expect(dismissSuggestion(attached, 'dmarc').find(c => c.id === 'dmarc'))
      .toMatchObject({ status: 'yes', suggestion: null });
    const confirmed = confirmSuggestion(attached, 'dmarc', new Date('2027-01-01T09:00:00Z'));
    const d = confirmed.find(c => c.id === 'dmarc')!;
    expect(d.status).toBe('no');
    expect(d.evidence).toContain('No DMARC record');
    expect(d.evidence).toContain('CAA: yes');
    expect(d).toMatchObject({ evidenceDate: TODAY, checkedAt: sug.checkedAt, suggestion: null });
    expect(d.source).toContain('Cloudflare');
  });
  it('first live check purges SAMPLE; suggestion lands on a blank control', () => {
    const sug: Suggestion = { status: 'unknown', detail: 'lookup failed', source: 'DoH', checkedAt: '2027-01-01T08:00:00.000Z', items: [] };
    const out = attachSuggestion(sample(), 'dmarc', sug);
    expect(isSample(out)).toBe(false);
    expect(out.find(c => c.id === 'dmarc')).toMatchObject({ status: 'unknown', evidence: '', suggestion: sug });
    expect(score(out, TODAY)).toBeNull(); // unknown suggestion is not an assessment
  });
});
