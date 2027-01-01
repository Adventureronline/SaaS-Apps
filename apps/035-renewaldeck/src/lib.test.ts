import { describe, expect, it } from 'vitest';
import { Contract, contractState, decisionDeadline, duplicateWarnings, exportBackup, exposure,
  mergeContracts, negotiationBrief, parseDateInput, parseImport, renewalIcs, restoreBackup,
  sampleContracts, sanitizeState, upliftCheck } from './lib';
const TODAY = '2027-01-01';
const mk = (p: Partial<Contract> = {}): Contract => ({ id: 'x1', counterparty: 'Acme', type: 'SaaS',
  startDate: '2026-02-01', endDate: '2027-03-02', noticeDays: 60, autoRenew: true, autoRenewTermMonths: 12,
  annualValue: 12000, currency: 'USD', upliftCapPct: 5, proposedAnnualValue: null, owner: 'Ops',
  status: 'active', link: '', notes: '', source: 'manual', checkedAt: '2027-01-01T00:00:00Z', ...p });
describe('decision deadline + states', () => {
  it('deadline = end - notice (hand-checked)', () => {
    expect(decisionDeadline(mk())).toBe('2027-01-01'); // Mar 2 - 60d
    expect(contractState(mk(), TODAY)).toBe('decide-now'); // deadline today
  });
  it('safe / missed / expired', () => {
    expect(contractState(mk({ endDate: '2027-12-31' }), TODAY)).toBe('safe');
    expect(contractState(mk({ endDate: '2027-01-20', noticeDays: 30 }), TODAY)).toBe('notice-window-missed');
    expect(contractState(mk({ endDate: '2026-12-31' }), TODAY)).toBe('expired');
  });
  it('inverse: terminated / notice-given never alert, even past deadline', () => {
    const past = { endDate: '2027-01-10', noticeDays: 60 };
    expect(contractState(mk({ ...past, status: 'terminated' }), TODAY)).toBe('terminated');
    expect(contractState(mk({ ...past, status: 'notice-given' }), TODAY)).toBe('notice-given');
    expect(exposure([mk({ ...past, status: 'terminated' })], TODAY).byCurrency).toEqual({});
  });
  it('unknown notice/end/auto-renew is unknown, never safe', () => {
    expect(contractState(mk({ noticeDays: null }), TODAY)).toBe('unknown');
    expect(contractState(mk({ endDate: null }), TODAY)).toBe('unknown');
    expect(contractState(mk({ endDate: '2027-01-20', noticeDays: 30, autoRenew: null }), TODAY)).toBe('unknown');
    expect(contractState(mk({ endDate: '2027-01-20', noticeDays: 30, autoRenew: false }), TODAY)).toBe('decide-now');
  });
});
describe('uplift + exposure', () => {
  it('breach / ok at cap / unknown', () => {
    expect(upliftCheck(mk({ proposedAnnualValue: 13800 })).verdict).toBe('breach'); // +15% vs 5%
    expect(upliftCheck(mk({ proposedAnnualValue: 12600 })).verdict).toBe('ok'); // exactly +5%
    expect(upliftCheck(mk({ proposedAnnualValue: 11000 })).verdict).toBe('ok'); // price drop inverse
    expect(upliftCheck(mk({ upliftCapPct: null, proposedAnnualValue: 99999 })).verdict).toBe('unknown');
    expect(upliftCheck(mk()).verdict).toBe('unknown');
  });
  it('exposure per currency, unknown counted not zeroed, sample excluded', () => {
    const e = exposure([mk(), mk({ id: 'x2', currency: 'INR', annualValue: 500000 }),
      mk({ id: 'x3', annualValue: null }), mk({ id: 'x4', autoRenew: false }),
      ...sampleContracts(TODAY)], TODAY);
    expect(e.byCurrency).toEqual({ USD: 12000, INR: 500000 });
    expect(e.unknownCount).toBe(1);
  });
});
describe('import', () => {
  const csv = 'Vendor,Type,Renewal Date,Notice Period,Auto-Renew,Annual Value,Currency,Uplift Cap,Owner,Status,URL,api_key\n' +
    'Acme,SaaS,2027-03-02,2 months,yes,"12,000",USD,5%,Ops,active,javascript:alert(1),sk-1234567890abcdef\n' +
    ',SaaS,2027-03-02,60,yes,100,USD,5,Ops,active,,\n' +
    'BadDate,SaaS,2027-02-31,60,yes,100,USD,5,Ops,active,,\n' +
    'Neg,SaaS,2027-03-02,-5,yes,100,USD,5,Ops,active,,';
  it('aliases, notice months, skip reasons, secret column + unsafe link dropped', () => {
    const r = parseImport(csv, 'import:test.csv');
    expect(r.contracts).toHaveLength(1);
    expect(r.contracts[0].noticeDays).toBe(60);
    expect(r.contracts[0].link).toBe('');
    expect(JSON.stringify(r)).not.toContain('sk-1234567890');
    expect(r.skipped.map(s => s.reason).join()).toMatch(/counterparty/);
    expect(r.skipped.map(s => s.reason).join()).toMatch(/invalid end date/);
    expect(r.skipped.map(s => s.reason).join()).toMatch(/negative notice/);
    expect(r.warnings.join()).toMatch(/secret-named/);
  });
  it('re-import dedupes; changed field updates in place', () => {
    const first = parseImport(csv, 'a').contracts;
    const again = parseImport(csv, 'a').contracts;
    const m1 = mergeContracts(first, again);
    expect(m1.added).toBe(0); expect(m1.contracts).toHaveLength(1);
    const changed = [{ ...again[0], owner: 'Legal' }];
    const m2 = mergeContracts(first, changed);
    expect(m2.updated).toBe(1); expect(m2.contracts[0].owner).toBe('Legal'); expect(m2.contracts[0].id).toBe(first[0].id);
  });
  it('JSON envelope, sample rows refused, secret values redacted', () => {
    const r = parseImport(JSON.stringify({ contracts: [
      { counterparty: 'Beta', endDate: '2027-06-01', noticeDays: 30, notes: 'token=supersecretvalue' },
      { counterparty: 'Sneaky', sample: true, endDate: '2027-06-01' }] }), 'import:x.json');
    expect(r.contracts).toHaveLength(1);
    expect(r.contracts[0].notes).not.toContain('supersecretvalue');
    expect(r.skipped[0].reason).toMatch(/sample/);
  });
  it('timezone offset dates convert to local calendar date; impossible rejected', () => {
    const d = parseDateInput('2027-01-01T00:30:00+05:30');
    expect(d).toBe(new Date('2027-01-01T00:30:00+05:30').toLocaleDateString('en-CA'));
    expect(parseDateInput('2027-02-31')).toBeNull();
    expect(parseDateInput('31/12/2027')).toBe('2027-12-31');
  });
});
describe('duplicates, backup, exports', () => {
  it('duplicate counterparty+type warning (case-insensitive)', () => {
    expect(duplicateWarnings([mk(), mk({ id: 'x2', counterparty: 'ACME ' })])).toHaveLength(1);
    expect(duplicateWarnings([mk(), mk({ id: 'x2', type: 'Lease' })])).toHaveLength(0);
  });
  it('backup round-trip; sample + secret fields never exported/restored', () => {
    const backup = exportBackup([mk(), ...sampleContracts(TODAY)]);
    expect(backup).not.toContain('SAMPLE');
    const restored = restoreBackup(backup);
    expect(restored).toHaveLength(1); expect(restored[0].counterparty).toBe('Acme');
    const hostile = restoreBackup(JSON.stringify({ contracts: [{ ...mk(), api_key: 'sk-1234567890abcdef' }, { ...mk({ id: 's' }), sample: true }] }));
    expect(hostile).toHaveLength(1); expect(JSON.stringify(hostile)).not.toContain('sk-1234');
  });
  it('sanitizeState: mixed sample+real keeps real only; garbage -> sample', () => {
    expect(sanitizeState([mk(), ...sampleContracts(TODAY)], TODAY)).toHaveLength(1);
    expect(sanitizeState('junk', TODAY).every(c => c.sample)).toBe(true);
  });
  it('brief escaped, sample excluded, unknown labelled; ics excludes terminated/unknown', () => {
    const brief = negotiationBrief([mk({ counterparty: 'Evil [x](javascript:1)', noticeDays: null }), ...sampleContracts(TODAY)], TODAY);
    expect(brief).not.toContain('SAMPLE'); expect(brief).toContain('unknown'); expect(brief).toContain('\\[');
    const { ics, included, unknownDeadline } = renewalIcs([mk(), mk({ id: 't', status: 'terminated' }), mk({ id: 'u', noticeDays: null })], TODAY);
    expect(included).toBe(1); expect(unknownDeadline).toBe(1); expect(ics).toContain('DTSTART;VALUE=DATE:20270101');
  });
});
