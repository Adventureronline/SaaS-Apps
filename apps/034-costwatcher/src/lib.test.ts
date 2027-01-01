import { describe, expect, it } from 'vitest';
import { anomalies, budgetIcs, budgetStatus, convertTotals, exportCsv, exportReport, importText, makeBackup, parseBackup, projection, purgeSample, sampleEntries, topMovers, totalsByCurrency, unitCostChanges, untagged, type CostEntry } from './lib';

const e = (p: Partial<CostEntry>): CostEntry => ({ id: Math.random().toString(36), date: '2027-01-10', provider: 'AWS', service: 'EC2', quantity: 10, unit: 'hours', cost: 10, currency: 'USD', owner: 'a', tag: 'prod', ...p });
const days = (n: number, cost: number, start = 1) => Array.from({ length: n }, (_, i) => e({ date: `2027-01-${String(start + i).padStart(2, '0')}`, cost }));

describe('import + dedupe', () => {
  const csv = 'ChargePeriodStart,ProviderName,ServiceName,UsageQuantity,PricingUnit,BilledCost,BillingCurrency,owner\n2027-01-05,AWS,EC2,24,hours,30,USD,platform\n2027-01-05,AWS,EC2,24,hours,30,USD,platform\nbad,AWS,EC2,1,hours,5,USD,x\n2027-02-31,AWS,S3,1,GB,5,USD,x';
  it('aliases, dedupe within file, bad rows counted, impossible date skipped', () => {
    const r = importText(csv, [], 'test.csv');
    expect(r.added).toBe(1); expect(r.duplicates).toBe(1); expect(r.skipped).toBe(2);
  });
  it('same bill twice never double-counts', () => {
    const first = importText(csv, [], 'a.csv');
    const second = importText(csv, first.entries, 'a.csv');
    expect(second.added).toBe(0); expect(totalsByCurrency([...first.entries, ...second.entries])).toEqual({ USD: 30 });
  });
  it('JSON FOCUS-ish + API usage aliases; missing currency = UNKNOWN not USD', () => {
    const r = importText(JSON.stringify([{ date: '2027-01-06', provider: 'OpenAI', model: 'gpt-x', tokens: 5000, amount: 4.5 }]), [], 'api.json');
    expect(r.entries[0].currency).toBe('UNKNOWN'); expect(r.entries[0].quantity).toBe(5000);
  });
  it('secret columns dropped, secret values redacted', () => {
    const r = importText('date,provider,service,cost,api_key,owner\n2027-01-05,AWS,EC2,10,sk-abcdefghijklmnop,sk-abcdefghijklmnop', [], 'x.csv');
    expect(r.secretFieldsDropped).toBe(1);
    expect(JSON.stringify(r.entries)).not.toContain('sk-abcdefghijklmnop');
  });
});

describe('sample + unknown invariants', () => {
  it('sample excluded from totals, purge removes', () => {
    const s = sampleEntries(new Date('2027-01-15T00:00:00Z'));
    expect(totalsByCurrency(s)).toEqual({});
    expect(purgeSample(s)).toEqual([]);
    expect(exportReport(s, [], '2027-01-15')).toContain('SAMPLE data present');
  });
  it('currencies never summed; conversion unknown without rate', () => {
    const es = [e({ cost: 10, currency: 'USD' }), e({ cost: 20, currency: 'EUR', service: 'S3' })];
    expect(totalsByCurrency(es)).toEqual({ USD: 10, EUR: 20 });
    expect(convertTotals(totalsByCurrency(es), null, 'USD')).toBeNull();
    expect(convertTotals(totalsByCurrency(es), { EUR: 0.5 }, 'USD')).toBe(50); // 10 + 20/0.5
    expect(convertTotals(totalsByCurrency(es), { GBP: 0.8 }, 'USD')).toBeNull();
  });
});

describe('anomaly hand-checked', () => {
  it('median 10/day then 35 spike = 3.5x excess 25', () => {
    const es = [...days(10, 10), e({ date: '2027-01-11', cost: 35 })];
    const a = anomalies(es);
    expect(a).toHaveLength(1); expect(a[0]).toMatchObject({ kind: 'spike', baselineMedian: 10, ratio: 3.5, excess: 25 });
  });
  it('inverse: steady spend and drop are not anomalies; short history unknown', () => {
    expect(anomalies([...days(10, 10), e({ date: '2027-01-11', cost: 2 })])).toEqual([]);
    expect(anomalies(days(3, 100))).toEqual([]);
  });
});

describe('projection + budget partial-month honest', () => {
  it('Jan 1-10 at 10/day: MTD 100, rate 10, projected 310', () => {
    const p = projection(days(10, 10), 'USD', '2027-01-10');
    expect(p).toMatchObject({ monthToDate: 100, coveredDays: 10, dailyRate: 10, projected: 310, confidence: 'ok' });
  });
  it('no data = unknown projection, future-dated excluded+counted', () => {
    expect(projection([], 'USD', '2027-01-10').projected).toBeNull();
    const p = projection([e({ date: '2027-01-20', cost: 999 })], 'USD', '2027-01-10');
    expect(p.monthToDate).toBe(0); expect(p.futureDated).toBe(1);
  });
  it('budget projected-over before actual over', () => {
    const b = { id: 'b1', provider: 'AWS', service: '', monthlyLimit: 200, currency: 'USD', alertPct: 80 };
    expect(budgetStatus(days(10, 10), b, '2027-01-10').status).toBe('projected-over');
    expect(budgetStatus(days(10, 1), b, '2027-01-10').status).toBe('ok');
    expect(budgetStatus(days(10, 25), b, '2027-01-10').status).toBe('over');
  });
});

describe('movers, unit cost, untagged', () => {
  it('movers 7d vs prior, new service pct null', () => {
    const es = [e({ date: '2027-01-05', cost: 70 }), e({ date: '2027-01-12', cost: 140 }), e({ date: '2027-01-12', service: 'NewAPI', provider: 'OpenAI', cost: 50 })];
    const mv = topMovers(es, '2027-01-14');
    expect(mv[0]).toMatchObject({ service: 'EC2', delta: 70, pct: 100 });
    expect(mv.find(m => m.service === 'NewAPI')!.pct).toBeNull();
  });
  it('unit cost doubling flagged; unknown quantity excluded', () => {
    const es = [...days(4, 10), ...Array.from({ length: 4 }, (_, i) => e({ date: `2027-01-${10 + i}`, cost: 20 })),
      e({ date: '2027-01-20', quantity: null, cost: 9999 })];
    const uc = unitCostChanges(es);
    expect(uc).toHaveLength(1); expect(uc[0].pct).toBe(100);
  });
  it('untagged share', () => {
    expect(untagged([e({ cost: 30, owner: '', tag: '' }), e({ cost: 70 })])[0]).toMatchObject({ untaggedCost: 30, pct: 30 });
  });
});

describe('backup + export hostile', () => {
  it('backup round-trip, secret field in backup dropped', () => {
    const es = [e({ cost: 42 })]; const budgets = [{ id: 'b', provider: 'AWS', service: '', monthlyLimit: 100, currency: 'USD', alertPct: 80 }];
    const back = parseBackup(makeBackup(es, budgets))!;
    expect(back.entries[0].cost).toBe(42); expect(back.budgets).toHaveLength(1);
    const hostile = JSON.stringify({ format: 'costwatcher-backup', version: 1, entries: [{ ...e({}), api_key: 'sk-abcdefghijklmnop' }], budgets: [] });
    expect(JSON.stringify(parseBackup(hostile))).not.toContain('sk-abcdefghijklmnop');
    expect(parseBackup('{"nope":1}')).toBeNull();
  });
  it('CSV formula guard + sample label; report escapes markdown', () => {
    const es = [e({ provider: '=cmd', sample: true }), e({ provider: 'A|B', cost: 5 })];
    const csv = exportCsv(es);
    expect(csv).toContain("'=cmd"); expect(csv).toContain('SAMPLE');
    expect(exportReport(es, [], '2027-01-15')).toContain('A\\|B');
  });
  it('ics has monthly rrule and escaped summary', () => {
    const ics = budgetIcs([{ id: 'b', provider: 'AWS; x', service: '', monthlyLimit: 100, currency: 'USD', alertPct: 80 }], '2027-01-15');
    expect(ics).toContain('RRULE:FREQ=MONTHLY'); expect(ics).toContain('AWS\\; x');
  });
});
