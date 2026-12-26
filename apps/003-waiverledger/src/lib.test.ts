import { describe, expect, it } from 'vitest';
import {
  approveAndSupersede, approveWaiver, bandFor, closeWaiver, daysUntil, dedupeWaivers,
  detectAndParseImport, effectiveStatus, expiryText, lintWaiver, newWaiver,
  nextRegisterId, normalizeDate, parseCsvImport, parseMarkdownTable, renewWaiver,
  renewalChainLength, residualScore, reviewAgenda, riskLevel, riskScore,
  sampleWaivers, sanitizeWaiver, toCsv, type Waiver,
} from './lib';

const FROM = '2026-12-23';
const base = (p: Partial<Waiver> = {}): Waiver => newWaiver({
  id: 'EXC-2026-001', title: 'Test exception', policyRef: 'POL-1 · MFA',
  assetScope: 'VPN gateway', reason: 'Vendor limit', riskOwner: 'Net Lead',
  requester: 'Req One', approver: 'CISO Office', grantedDate: '2026-12-01',
  expiryDate: '2027-03-01', compensatingControls: 'IP allowlist + jump host recording, reviewed weekly by Net Lead.',
  evidenceLinks: 'https://example.invalid/evidence', status: 'approved',
  inherentLikelihood: 4, inherentImpact: 4, residualLikelihood: 2, residualImpact: 3, ...p,
});
const codes = (w: Waiver, all: Waiver[] = [w]) => lintWaiver(w, all, FROM).map(f => f.code);

describe('expiry math', () => {
  it('exact days incl leap year and invalid dates', () => {
    expect(daysUntil('2026-12-23', FROM)).toBe(0);
    expect(daysUntil('2027-01-22', FROM)).toBe(30);
    expect(daysUntil('2026-12-11', FROM)).toBe(-12);
    expect(daysUntil('2028-02-29', '2028-02-28')).toBe(1);
    expect(daysUntil('2026-02-31', FROM)).toBeNull();
    expect(daysUntil('', FROM)).toBeNull();
  });
  it('effective status computes expired from dates', () => {
    expect(effectiveStatus(base({ expiryDate: '2026-12-01' }), FROM)).toBe('expired');
    expect(effectiveStatus(base(), FROM)).toBe('approved');
    expect(bandFor(base({ expiryDate: '2026-12-01' }), FROM)).toBe('overdue');
    expect(bandFor(base({ expiryDate: '' }), FROM)).toBe('nodate');
    expect(expiryText(base({ expiryDate: '2026-12-24' }), FROM)).toBe('expires tomorrow');
  });
});

describe('risk scoring', () => {
  it('score, clamping, bands', () => {
    expect(riskScore(4, 5)).toBe(20);
    expect(riskScore(9, 0)).toBe(5);
    expect(riskLevel(25)).toBe('critical');
    expect(riskLevel(12)).toBe('high');
    expect(riskLevel(6)).toBe('medium');
    expect(riskLevel(5)).toBe('low');
    expect(residualScore(base())).toBe(6);
  });
});

describe('governance lint', () => {
  it('clean record triggers no rules', () => {
    expect(codes(base())).toEqual([]);
  });
  it('expired-but-open and expiring soon', () => {
    expect(codes(base({ expiryDate: '2026-12-11' }))).toContain('expired-open');
    expect(codes(base({ expiryDate: '2027-01-10' }))).toContain('expiring-soon');
  });
  it('missing approver, four-eyes, self-approval owner', () => {
    expect(codes(base({ approver: '' }))).toContain('missing-approver');
    expect(codes(base({ approver: 'req one' }))).toContain('four-eyes');
    expect(codes(base({ approver: 'Net Lead' }))).toContain('self-approval-owner');
  });
  it('missing compensating controls, missing expiry, missing owner', () => {
    expect(codes(base({ compensatingControls: '' }))).toContain('missing-compensating');
    expect(codes(base({ expiryDate: '' }))).toContain('missing-expiry');
    expect(codes(base({ riskOwner: '' }))).toContain('missing-owner');
  });
  it('residual high + authority check', () => {
    const w = base({ residualLikelihood: 4, residualImpact: 4, approver: 'Team Lead' });
    expect(codes(w)).toContain('residual-high');
    expect(codes(w)).toContain('authority-check');
    expect(codes(base({ residualLikelihood: 4, residualImpact: 4 }))).not.toContain('authority-check');
  });
  it('implausible scoring both ways', () => {
    expect(codes(base({ residualLikelihood: 5, residualImpact: 5 }))).toContain('implausible-scoring');
    expect(codes(base({ compensatingControls: '' }))).toContain('implausible-scoring');
  });
  it('unproven controls, unbounded scope, duplicate, future grant, reapproval', () => {
    expect(codes(base({ compensatingControls: 'monitoring' }))).toContain('unproven-controls');
    expect(codes(base({ assetScope: 'all systems' }))).toContain('unbounded-scope');
    const dup = base({ id: 'EXC-2026-002' });
    expect(codes(base(), [base(), dup])).toContain('duplicate-overlap');
    expect(codes(base({ grantedDate: '2027-01-15', expiryDate: '2027-04-15' }))).toContain('future-grant');
    expect(codes(base({ needsReapproval: true }))).toContain('reapproval-needed');
  });
  it('effectively permanent: long term for risk tier', () => {
    const w = base({ grantedDate: '2026-01-01', expiryDate: '2027-06-01',
      residualLikelihood: 4, residualImpact: 4 });
    expect(codes(w)).toContain('effectively-permanent');
  });
  it('expiry before granted', () => {
    expect(codes(base({ grantedDate: '2026-12-10', expiryDate: '2026-12-01' })))
      .toContain('expiry-before-granted');
  });
});

describe('renewal chain', () => {
  it('chain length, renewal creates pending linked record, old stays in force', () => {
    const a = base({ id: 'EXC-2026-001' });
    const [oldA, b] = renewWaiver(a, [a], 'CISO Office', '2027-06-01', FROM);
    // A pending renewal must not end coverage: original stays approved
    // until the renewal itself is approved.
    expect(oldA.status).toBe('approved');
    expect(oldA.outcome).toBe('');
    expect(b.status).toBe('pending');
    expect(b.renewalOf).toBe('EXC-2026-001');
    expect(b.approver).toBe('');
    expect(renewalChainLength(b, [oldA, b])).toBe(1);
    const approvedB = approveAndSupersede(b, [oldA, b], 'CISO Office', FROM);
    expect(approvedB.find(x => x.id === 'EXC-2026-001')?.status).toBe('closed');
    expect(approvedB.find(x => x.id === 'EXC-2026-001')?.outcome).toBe('superseded');
    expect(approvedB.find(x => x.id === b.id)?.status).toBe('approved');
    const [, c] = renewWaiver({ ...b, status: 'approved' }, [oldA, b], 'CISO Office', '2027-09-01', FROM);
    expect(renewalChainLength(c, [oldA, b, c])).toBe(2);
    expect(codes({ ...c, status: 'approved', approver: 'CISO Office' }, [oldA, b, c]))
      .toContain('repeat-renewal');
  });
  it('renewal gap flagged when granted after lapse', () => {
    const a = base({ id: 'EXC-2026-001', expiryDate: '2026-11-01', status: 'closed', outcome: 'superseded' });
    const b = base({ id: 'EXC-2026-002', renewalOf: 'EXC-2026-001',
      grantedDate: '2026-12-01', expiryDate: '2027-03-01' });
    expect(codes(b, [a, b])).toContain('renewal-gap');
  });
  it('next register id increments', () => {
    expect(nextRegisterId([base()], 2026)).toBe('EXC-2026-002');
    expect(nextRegisterId([], 2026)).toBe('EXC-2026-001');
  });
});

describe('approval flow', () => {
  it('approve records actor/date and clears reapproval; close records outcome', () => {
    const w = approveWaiver(base({ status: 'pending', approver: '', needsReapproval: true }),
      'CISO Office', FROM);
    expect(w.status).toBe('approved');
    expect(w.needsReapproval).toBe(false);
    expect(w.history.at(-1)?.note).toContain('identity not verified');
    const closed = closeWaiver(w, 'CISO Office', FROM, 'Remediated.', 'remediated');
    expect(closed.outcome).toBe('remediated');
  });
  it('review agenda ordered by severity', () => {
    const bad = base({ id: 'EXC-2026-009', expiryDate: '2026-12-01', assetScope: 'Old VPN' });
    const mild = base({ id: 'EXC-2026-010', riskOwner: '', assetScope: 'Lab rigs' });
    const agenda = reviewAgenda([mild, bad, base()], FROM);
    expect(agenda[0].waiver.id).toBe('EXC-2026-009');
    expect(agenda).toHaveLength(2);
  });
});

describe('import parsing', () => {
  it('CSV with aliases, quoted cells, date formats', () => {
    const csv = 'ID,Policy,Reason,Owner,Requester,Approver,Granted,Expires,Compensating Controls\n'
      + 'EXC-1,"POL-9, MFA","Vendor, slow",Net Lead,Req,CISO,01/12/2026,2027-03-01,"Allowlist, recording"\n';
    const rows = parseCsvImport(csv);
    expect(rows).toHaveLength(1);
    expect(rows[0].policyRef).toBe('POL-9, MFA');
    expect(rows[0].grantedDate).toBe('2026-12-01');
    expect(rows[0].expiryDate).toBe('2027-03-01');
    expect(rows[0].compensatingControls).toBe('Allowlist, recording');
  });
  it('markdown pipe table', () => {
    const md = '| id | control | owner | expires |\n|---|---|---|---|\n| EXC-2 | CIS 5.4 | IAM Lead | 2027-02-01 |\n';
    const rows = parseMarkdownTable(md);
    expect(rows).toHaveLength(1);
    expect(rows[0].policyRef).toBe('CIS 5.4');
    expect(detectAndParseImport(md).kind).toBe('markdown');
    expect(detectAndParseImport('id,policy\nEXC-3,POL-1\n').kind).toBe('csv');
  });
  it('normalizeDate rejects impossible, accepts ISO', () => {
    expect(normalizeDate('2027-02-01')).toBe('2027-02-01');
    expect(normalizeDate('2026-02-31')).toBe('');
    expect(normalizeDate('31/12/2026')).toBe('2026-12-31');
    expect(normalizeDate('nonsense')).toBe('');
  });
  it('export neutralizes formula injection and round-trips', () => {
    const w = base({ title: '=HYPERLINK("x")', reason: 'a,b' });
    const csv = toCsv([w]);
    expect(csv).toContain("'=HYPERLINK");
    const rows = parseCsvImport(csv);
    expect(rows[0].id).toBe('EXC-2026-001');
    expect(rows[0].reason).toBe('a,b');
  });
});

describe('audit fixes 2026-12-26', () => {
  it('closed/rejected records are not linted', () => {
    const closed = base({ status: 'closed', outcome: 'remediated', approver: 'Req One',
      compensatingControls: '', expiryDate: '2026-01-01' });
    expect(codes(closed)).toEqual([]);
    expect(reviewAgenda([closed], FROM)).toHaveLength(0);
  });
  it('pending/draft past expiry is flagged expired-open', () => {
    expect(codes(base({ status: 'pending', expiryDate: '2026-12-01' }))).toContain('expired-open');
    expect(codes(base({ status: 'draft', expiryDate: '2026-12-01' }))).toContain('expired-open');
    expect(codes(base({ status: 'pending', expiryDate: '2027-01-10' }))).toContain('expiring-soon');
  });
  it('incomplete and unscored records are flagged, not silently defaulted', () => {
    expect(codes(base({ policyRef: '', reason: '' }))).toContain('incomplete-record');
    expect(codes(base({ riskScored: false }))).toContain('unscored-risk');
    expect(codes(base())).not.toContain('unscored-risk');
  });
  it('pending renewal overlapping its original is not a duplicate', () => {
    const a = base();
    const [, b] = renewWaiver(a, [a], 'CISO Office', '2027-06-01', FROM);
    expect(codes(b, [a, b])).not.toContain('duplicate-overlap');
    expect(codes(a, [a, b])).not.toContain('duplicate-overlap');
  });
  it('normalizeDate reads unambiguous mm/dd and month names, no TZ shift', () => {
    expect(normalizeDate('12/31/2026')).toBe('2026-12-31');
    expect(normalizeDate('31/12/2026')).toBe('2026-12-31');
    expect(normalizeDate('01/12/2026')).toBe('2026-12-01'); // ambiguous: day-first, documented
    expect(normalizeDate('1 Dec 2026')).toBe('2026-12-01');
    expect(normalizeDate('Dec 1, 2026')).toBe('2026-12-01');
    expect(normalizeDate('2026-13-01')).toBe('');
  });
  it('CSV: BOM, underscore headers, mid-cell quotes, risk round-trip', () => {
    const csv = '\uFEFFid,policy_ref,expires,inherent_likelihood,inherent_impact,residual_likelihood,residual_impact,evidence\n'
      + 'EXC-9,POL-1,2027-03-01,4,5,2,5,https://example.invalid/e\n';
    const rows = parseCsvImport(csv);
    expect(rows).toHaveLength(1);
    expect(rows[0].policyRef).toBe('POL-1');
    expect(rows[0].residualImpact).toBe(5);
    expect(rows[0].evidenceLinks).toContain('example.invalid');
    const quoted = parseCsvImport('id,title\nEXC-10,say "hi" there\n');
    expect(quoted[0].title).toBe('say "hi" there');
    const round = parseCsvImport(toCsv([base()]));
    expect(round[0].inherentLikelihood).toBe(4);
    expect(round[0].residualLikelihood).toBe(2);
    expect(round[0].evidenceLinks).toContain('example.invalid');
  });
  it('formula injection with leading spaces is neutralized', () => {
    expect(toCsv([base({ title: ' =SUM(A1:A9)' })])).toContain("' =SUM");
  });
  it('sanitize + dedupe survive corrupt/legacy records', () => {
    expect(sanitizeWaiver(null)).toBeNull();
    expect(sanitizeWaiver({ title: 'no id' })).toBeNull();
    const w = sanitizeWaiver({ id: 'EXC-1', status: 'bogus', inherentImpact: 99,
      history: [{ at: 'x', note: 'y' }, 'junk', { note: 3 }] });
    expect(w?.status).toBe('draft');
    expect(w?.inherentImpact).toBe(5);
    expect(w?.history).toHaveLength(1);
    const { items, dropped } = dedupeWaivers([base(), base(), base({ id: 'EXC-2026-002' })]);
    expect(items).toHaveLength(2);
    expect(dropped).toBe(1);
  });
  it('samples: labelled, relative-dated, cover the teaching cases', () => {
    const samples = sampleWaivers(FROM);
    expect(samples.length).toBeGreaterThanOrEqual(8);
    expect(samples.every(w => w.sample && w.title.startsWith('Sample:'))).toBe(true);
    const byId = new Map(samples.map(w => [w.id, w]));
    expect(effectiveStatus(byId.get('EXC-SAMPLE-1')!, FROM)).toBe('expired');
    expect(codes(byId.get('EXC-SAMPLE-2')!, samples)).toContain('four-eyes');
    expect(codes(byId.get('EXC-SAMPLE-3')!, samples)).toEqual([]); // healthy example
    expect(codes(byId.get('EXC-SAMPLE-4')!, samples)).toContain('missing-approver');
    expect(codes(byId.get('EXC-SAMPLE-5')!, samples)).toContain('authority-check');
    expect(renewalChainLength(byId.get('EXC-SAMPLE-8')!, samples)).toBe(2);
    expect(codes(byId.get('EXC-SAMPLE-8')!, samples)).toContain('repeat-renewal');
    expect(codes(byId.get('EXC-SAMPLE-10')!, samples)).toEqual([]); // closed history
    // Relative dates: a year later the same shapes hold.
    const later = sampleWaivers('2027-12-23');
    expect(effectiveStatus(later[0], '2027-12-23')).toBe('expired');
  });
});
