import { describe, it, expect } from 'vitest';
import {
  Row, actionsToCSV, addRow, analyze, buildAzurePriceUrl, convert,
  createActionFromFinding, dedupeRows, guard, makeBackup, makeSample,
  mergeImport, migrateStorage, monthlyFromUnit, monthStart, parseAmount,
  parseAzurePrices, parseBackup, parseCSV, parseCSVWithReport, parseDate,
  parseFxV1, parseFxV2, rightsizingSaving, safeHttpUrl, sanitizeRates,
  savingsTotals, toCSV, updateAction, updateRow,
} from './lib';

const mkRow = (p: Partial<Row>): Row => ({
  id: Math.random().toString(36).slice(2), date: '2026-01-01', provider: 'AWS',
  service: 'EC2', resource: 'vm', amount: 100, currency: 'USD', team: 'core',
  product: 'api', env: 'prod', utilization: 80, tags: '', ...p,
});
const daily = (month: string, days: number, amount: number, p: Partial<Row> = {}) =>
  Array.from({ length: days }, (_, i) =>
    mkRow({ date: `${month}-${String(i + 1).padStart(2, '0')}`, amount, ref: `d${i}`, ...p }));

describe('cloudbill sample', () => {
  it('is 14 labelled rows over the last 3 relative months', () => {
    const rows = makeSample(new Date(2027, 0, 15)); // Jan 2027 -> Nov, Dec, Jan
    expect(rows).toHaveLength(14);
    expect(rows.every(r => r.sample)).toBe(true);
    expect([...new Set(rows.map(r => r.date))].sort()).toEqual(['2026-11-01', '2026-12-01', '2027-01-01']);
    expect(monthStart(new Date(2026, 0, 31), -1)).toBe('2025-12-01');
  });
  it('allocates and finds untagged/idle, growth is realistic', () => {
    const a = analyze(makeSample(new Date(2026, 11, 26)), 'USD', { USD: 1, EUR: 0.935 });
    expect(a.byTeam[0].name).toBe('Platform');
    expect(a.untagged).toBe(420);
    expect(a.idleCost).toBe(420);
    expect(a.findings[0].sev).toBe('HIGH');
    expect(a.findings.some(f => f.text.includes('old-worker'))).toBe(true);
    expect(a.monthly).toHaveLength(3);
    expect(a.growth).toBeGreaterThan(0);
    expect(a.growth).toBeLessThan(20);
    expect(a.forecast).toHaveLength(6);
  });
});

describe('cloudbill CSV import', () => {
  it('parses bill csv with tags', () => {
    const r = parseCSV('date,provider,service,resource,cost,currency,tags,utilization\n2026-12-01,AWS,EC2,vm1,100,USD,"team=core;env=prod",5');
    expect(r[0].team).toBe('core');
    expect(r[0].utilization).toBe(5);
  });
  it('handles quoted commas, escaped quotes and embedded newlines', () => {
    const csv = 'date,provider,service,resource,cost,currency,team,product,env\n' +
      '2026-12-01,AWS,EC2,"worker ""blue"", eu-west","$1,240.50",USD,Platform,"Core\nAPI",prod';
    const r = parseCSV(csv);
    expect(r).toHaveLength(1);
    expect(r[0].resource).toBe('worker "blue", eu-west');
    expect(r[0].amount).toBe(1240.5);
    expect(r[0].product).toBe('Core\nAPI');
  });
  it('handles BOM, semicolon delimiter, decimal commas and header aliases', () => {
    const r = parseCSV('\uFEFFBilling Date;Provider;Service;Resource ID;Cost;Currency\n2026-12-01;GCP;Compute;vm-9;980,50;EUR');
    expect(r).toHaveLength(1);
    expect(r[0].amount).toBe(980.5);
    expect(r[0].currency).toBe('EUR');
    expect(r[0].resource).toBe('vm-9');
  });
  it('dedupes exact duplicate lines and reports them', () => {
    const line = '2026-12-01,AWS,EC2,vm1,100,USD,Platform,Core,prod';
    const report = parseCSVWithReport(`date,provider,service,resource,cost,currency,team,product,env\n${line}\n${line}\n2026-12-01,AWS,EC2,vm2,100,USD,Platform,Core,prod`);
    expect(report.rows).toHaveLength(2);
    expect(report.duplicates).toBe(1);
    const again = dedupeRows([...report.rows, ...report.rows]);
    expect(again.rows).toHaveLength(2);
    expect(again.duplicates).toBe(2);
  });
  it('skips invalid amounts and dates, keeps valid rows', () => {
    const csv = [
      'date,provider,service,resource,cost,currency',
      '2026-12-01,AWS,EC2,good,100,USD',
      '2026-12-01,AWS,EC2,zero,0,USD',
      '2026-12-01,AWS,EC2,negative,-50,USD',
      '2026-12-01,AWS,EC2,credit,"(120.00)",USD',
      '2026-12-01,AWS,EC2,text,abc,USD',
      '2026-12-01,AWS,EC2,blank,,USD',
      'not-a-date,AWS,EC2,baddate,100,USD',
      '2026-13-01,AWS,EC2,badmonth,100,USD',
    ].join('\n');
    const report = parseCSVWithReport(csv);
    expect(report.rows.map(r => r.resource)).toEqual(['good']);
    expect(report.skipped).toBe(7);
  });
  it('amount/date parsers reject nonsense', () => {
    expect(parseAmount('$1,240.50')).toBe(1240.5);
    expect(parseAmount('1.240,50')).toBe(1240.5);
    expect(parseAmount('NaN')).toBeNull();
    expect(parseAmount('Infinity')).toBeNull();
    expect(parseAmount('-5')).toBeNull();
    expect(parseDate('12/01/2026')).toBe('2026-12-01');
    expect(parseDate('2026-02-30')).toBeNull();
    expect(parseDate('')).toBeNull();
  });
  it('invalid utilization becomes null, not NaN', () => {
    const r = parseCSV('date,provider,service,resource,cost,currency,utilization\n2026-12-01,AWS,EC2,vm1,100,USD,banana\n2026-12-01,AWS,EC2,vm2,100,USD,250');
    expect(r.map(x => x.utilization)).toEqual([null, null]);
  });
  it('formula guard covers leading whitespace', () => {
    expect(guard('=cmd')).toBe("'=cmd");
    expect(guard('  @cmd')).toBe("'  @cmd");
    const rows = makeSample();
    expect(toCSV([{ ...rows[0], resource: '=x' }])).toContain('"\'=x"');
    // exported CSV round-trips through the importer
    expect(parseCSV(toCSV(rows))).toHaveLength(14);
  });
});

describe('cloudbill FX', () => {
  it('unknown currency excluded, never guessed', () => {
    const rows = makeSample();
    const a = analyze([{ ...rows[0], currency: 'XYZ' }], 'USD', { USD: 1 });
    expect(a.excluded).toBe(1);
    expect(a.total).toBe(0);
  });
  it('sanitizes bad rates and always pins USD=1', () => {
    expect(sanitizeRates({ USD: 99, EUR: '0.9', GBP: -1, INR: NaN, JPY: Infinity, bad: 2 }))
      .toEqual({ USD: 1, EUR: 0.9 });
    expect(sanitizeRates(null)).toEqual({ USD: 1 });
    expect(sanitizeRates('junk')).toEqual({ USD: 1 });
  });
  it('convert validates rates but same-currency needs none', () => {
    const rows = makeSample();
    const eur = rows.find(r => r.currency === 'EUR')!;
    expect(convert(eur, 'USD', { USD: 1, EUR: 0 })).toBeNull();
    expect(convert(eur, 'EUR', {})).toBe(eur.amount);
    expect(convert(eur, 'INR', { USD: 1, EUR: 0.935, INR: 92.89 })).toBeCloseTo((210 / 0.935) * 92.89);
  });
});

describe('cloudbill storage migration', () => {
  it('moves cl-* keys to cloudbill-* and removes the old ones', () => {
    const m = new Map<string, string>([
      ['cl-rows', '[{"id":"1"}]'], ['cl-home', '"INR"'], ['cl-rates', '{"USD":1}'], ['cl-fxdate', '"2026-12-24"'],
    ]);
    migrateStorage({
      getItem: k => m.get(k) ?? null,
      setItem: (k, v) => { m.set(k, v); },
      removeItem: k => { m.delete(k); },
    });
    expect(m.get('cloudbill-rows')).toBe('[{"id":"1"}]');
    expect(m.get('cloudbill-home')).toBe('"INR"');
    expect([...m.keys()].some(k => k.startsWith('cl-'))).toBe(false);
  });
  it('never overwrites existing CloudBill data', () => {
    const m = new Map<string, string>([['cl-rows', 'old'], ['cloudbill-rows', 'new']]);
    migrateStorage({
      getItem: k => m.get(k) ?? null,
      setItem: (k, v) => { m.set(k, v); },
      removeItem: k => { m.delete(k); },
    });
    expect(m.get('cloudbill-rows')).toBe('new');
    expect(m.has('cl-rows')).toBe(false);
  });
});

describe('cloudbill real bill export variants', () => {
  it('AWS CUR legacy headers with per-tag columns', () => {
    const csv = [
      'bill/BillingPeriodStartDate,lineItem/UsageStartDate,lineItem/ProductCode,product/ProductName,lineItem/ResourceId,lineItem/UsageType,lineItem/UnblendedCost,lineItem/CurrencyCode,resourceTags/user:team,resourceTags/user:env',
      '2026-12-01T00:00:00Z,2026-12-01T00:00:00Z,AmazonEC2,Amazon Elastic Compute Cloud,i-0abc,BoxUsage:t3.large,12.40,USD,platform,prod',
      '2026-12-01T00:00:00Z,2026-12-01T01:00:00Z,AmazonEC2,Amazon Elastic Compute Cloud,i-0abc,BoxUsage:t3.large,12.40,USD,platform,prod',
    ].join('\n');
    const r = parseCSVWithReport(csv);
    // identical hourly lines are legit charges, not duplicates
    expect(r.rows).toHaveLength(2);
    expect(r.duplicates).toBe(0);
    expect(r.rows[0]).toMatchObject({ provider: 'AWS', service: 'Amazon Elastic Compute Cloud', resource: 'i-0abc', amount: 12.4, currency: 'USD', team: 'platform', env: 'prod', date: '2026-12-01' });
    // re-importing the same file dedupes against itself
    expect(dedupeRows([...r.rows, ...r.rows]).duplicates).toBe(2);
  });
  it('AWS CUR snake_case (Data Exports) headers + tiny exponent amounts', () => {
    const csv = [
      'line_item_usage_start_date,product_product_name,line_item_resource_id,line_item_unblended_cost,line_item_currency_code,cost_category_team',
      '2026-12-01T00:00:00Z,Amazon Simple Storage Service,my-bucket,1.23E-4,USD,web',
    ].join('\n');
    const r = parseCSV(csv);
    expect(r[0]).toMatchObject({ provider: 'AWS', team: 'web', currency: 'USD' });
    expect(r[0].amount).toBeCloseTo(0.000123);
  });
  it('GCP BigQuery billing export: dotted headers, invoice.month, credits netted', () => {
    const csv = [
      'invoice.month,usage_start_time,service.description,sku.description,project.id,cost,currency,credits_total,labels',
      '202612,2026-12-01 00:00:00 UTC,Compute Engine,N2 Instance Core,core-api-prod,980.50,USD,-120.50,"[{""key"":""team"",""value"":""data""},{""key"":""env"",""value"":""dev""}]"',
    ].join('\n');
    const r = parseCSV(csv);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ provider: 'GCP', service: 'Compute Engine', date: '2026-12-01', team: 'data', env: 'dev', product: 'core-api-prod' });
    expect(r[0].amount).toBe(860); // 980.50 cost - 120.50 credits
  });
  it('Azure Cost Management: CamelCase headers, JSON tags, billing currency', () => {
    const csv = [
      'Date,MeterCategory,ResourceName,ResourceId,CostInBillingCurrency,BillingCurrency,CostCenter,Tags',
      '12/01/2026,Storage,backups,/subscriptions/x/resourceGroups/rg/providers/Microsoft.Storage/storageAccounts/backups,210.25,EUR,ops,"{""team"":""ops"",""env"":""prod"",""product"":""backup""}"',
    ].join('\n');
    const r = parseCSV(csv);
    expect(r[0]).toMatchObject({ provider: 'Azure', service: 'Storage', resource: 'backups', amount: 210.25, currency: 'EUR', team: 'ops', env: 'prod', product: 'backup', date: '2026-12-01' });
  });
  it('FOCUS-style headers', () => {
    const csv = [
      'ProviderName,ChargePeriodStart,ServiceName,ResourceName,BilledCost,BillingCurrency,Tags',
      'Microsoft Azure,2026-12-01T00:00:00Z,Virtual Machines,vm-1,55.10,GBP,"{""team"":""platform""}"',
    ].join('\n');
    const r = parseCSV(csv);
    expect(r[0]).toMatchObject({ provider: 'Azure', service: 'Virtual Machines', amount: 55.1, currency: 'GBP', team: 'platform' });
  });
  it('Frankfurter v2 payload: core required, oldest date wins, junk dropped', () => {
    const rows = [
      { date: '2026-12-27', base: 'USD', quote: 'EUR', rate: 0.93527 },
      { date: '2026-12-27', base: 'USD', quote: 'GBP', rate: 0.78211 },
      { date: '2026-12-27', base: 'USD', quote: 'INR', rate: 92.79 },
      { date: '2026-12-27', base: 'USD', quote: 'JPY', rate: 161.95 },
      { date: '2026-12-26', base: 'USD', quote: 'BRL', rate: 5.653 },
      { date: '2026-12-27', base: 'USD', quote: 'BTC', rate: 0.00002 },
      { date: '2026-12-27', base: 'EUR', quote: 'AUD', rate: 1.64 },
    ];
    const fx = parseFxV2(rows);
    expect(fx?.date).toBe('2026-12-26'); // oldest of the set, honestly labelled
    expect(fx?.rates).toMatchObject({ USD: 1, INR: 92.79, BRL: 5.653 });
    expect(fx?.rates.BTC).toBeUndefined();
    expect(fx?.rates.AUD).toBeUndefined();
    // missing / bad core currency or impossible date rejects the payload
    expect(parseFxV2(rows.slice(0, 3))).toBeNull();
    expect(parseFxV2(rows.map(r => r.quote === 'JPY' ? { ...r, rate: -1 } : r))).toBeNull();
    expect(parseFxV2(rows.map(r => r.quote === 'INR' ? { ...r, date: '2026-02-30' } : r))).toBeNull();
    expect(parseFxV2({ rates: {} })).toBeNull();
    expect(parseFxV2([])).toBeNull();
  });
  it('Frankfurter v1 fallback payload validation', () => {
    const good = { amount: 1.0, base: 'USD', date: '2026-12-24',
      rates: { EUR: 0.93502, GBP: 0.78278, INR: 92.89, JPY: 161.95, AUD: 1.5345 } };
    expect(parseFxV1(good)).toMatchObject({ date: '2026-12-24', rates: { USD: 1, AUD: 1.5345 } });
    expect(parseFxV1({ ...good, base: 'EUR' })).toBeNull();
    expect(parseFxV1({ ...good, amount: 100 })).toBeNull();
    expect(parseFxV1({ ...good, date: '2026-13-01' })).toBeNull();
    expect(parseFxV1({ ...good, rates: { EUR: 0.93502 } })).toBeNull();
  });
  it('JPY conversion with Frankfurter-shaped rates (USD absent = base)', () => {
    const rates = sanitizeRates({ EUR: 0.93502, GBP: 0.78278, INR: 92.89, JPY: 161.95 });
    expect(rates.USD).toBe(1);
    const rows = makeSample();
    expect(convert({ ...rows[0], amount: 100, currency: 'USD' }, 'JPY', rates)).toBeCloseTo(16195);
    expect(convert({ ...rows[0], amount: 16195, currency: 'JPY' }, 'INR', rates)).toBeCloseTo(9289);
    expect(convert({ ...rows[0], amount: 100, currency: 'GBP' }, 'EUR', rates)).toBeCloseTo(100 / 0.78278 * 0.93502);
  });
});

describe('cloudbill partial-month maths (hand-checked)', () => {
  it('10 days into Feb vs full Jan: daily run-rate growth, not a crash', () => {
    // Jan: 31 days x $100 = $3,100. Feb 1-10: 10 days x $120 = $1,200.
    // Raw totals would read -61%; like-for-like daily rate is +20%.
    const rows = [...daily('2026-01', 31, 100), ...daily('2026-02', 10, 120)];
    const a = analyze(rows, 'USD', { USD: 1 });
    expect(a.coverage).toMatchObject({ coveredDays: 10, daysInMonth: 28, partial: true });
    expect(a.growth).toBeCloseTo(20);
    expect(a.comparablePrevious).toBe(1000); // Jan 1-10 actual sum
    expect(a.projectedMonth).toBe(3360);     // $120/day x 28 days
    expect(a.confidence).toBe('medium');
    expect(a.forecast[0]).toEqual({ month: '2026-03', total: 120 * 31 * 1.2 });
  });
  it('single partial month: growth unknown (null), flat run-rate forecast', () => {
    const a = analyze(daily('2026-02', 10, 120), 'USD', { USD: 1 });
    expect(a.growth).toBeNull();
    expect(a.confidence).toBe('low');
    expect(a.forecast[0]).toEqual({ month: '2026-03', total: 120 * 31 });
  });
  it('monthly totals dated the 1st cover the whole month', () => {
    const rows = [mkRow({ date: '2026-01-01', amount: 3100 }), mkRow({ date: '2026-02-01', amount: 2800 })];
    const a = analyze(rows, 'USD', { USD: 1 });
    expect(a.coverage.partial).toBe(false);
    expect(a.growth).toBeCloseTo(0); // 3100/31 = 2800/28 = $100/day
    expect(a.confidence).toBe('high');
  });
});

describe('cloudbill grouped findings', () => {
  it('240 hourly CUR rows for one idle VM make ONE finding over the period', () => {
    const rows: Row[] = [];
    for (let d = 1; d <= 10; d++) for (let h = 0; h < 24; h++) {
      rows.push(mkRow({
        date: `2026-02-${String(d).padStart(2, '0')}`, resource: 'idle-vm',
        amount: 1, utilization: 3, team: '', product: '', env: '', ref: `${d}-${h}`,
      }));
    }
    const a = analyze(rows, 'USD', { USD: 1 });
    const idle = a.findings.filter(f => f.kind === 'idle');
    expect(idle).toHaveLength(1);
    expect(idle[0].lines).toBe(240);
    expect(idle[0].cost).toBe(240);
    expect(idle[0].monthlyEquivalent).toBe(672); // 240/10 days x 28
    expect(idle[0].text).toContain('over 10 days');
    expect(idle[0].text).not.toContain('240/mo');
    expect(a.findings.filter(f => f.kind === 'untagged')).toHaveLength(1);
  });
  it('unknown utilisation is never claimed idle', () => {
    const rows = [
      mkRow({ date: '2026-02-01', resource: 'mystery', utilization: null, ref: 'a' }),
      mkRow({ date: '2026-02-02', resource: 'mystery', utilization: 3, ref: 'b' }),
    ];
    const a = analyze(rows, 'USD', { USD: 1 });
    expect(a.findings.some(f => f.kind === 'idle')).toBe(false);
  });
});

describe('cloudbill MoM anomalies', () => {
  it('spike, ok and unknown (no prior data) are distinct', () => {
    const rows = [
      mkRow({ date: '2026-01-01', resource: 'a', amount: 1000 }),
      mkRow({ date: '2026-01-01', resource: 'b', amount: 1000 }),
      mkRow({ date: '2026-01-01', resource: 'tiny', amount: 10 }),
      mkRow({ date: '2026-02-01', resource: 'a', amount: 2000 }),
      mkRow({ date: '2026-02-01', resource: 'b', amount: 1000 }),
      mkRow({ date: '2026-02-01', resource: 'tiny', amount: 30 }),
      mkRow({ date: '2026-02-01', resource: 'new', amount: 500 }),
    ];
    const a = analyze(rows, 'USD', { USD: 1 });
    expect(a.spikes.map(x => x.resource)).toEqual(['a']);
    const byRes = Object.fromEntries(a.anomalies.map(x => [x.resource, x]));
    expect(byRes.b.status).toBe('ok');
    expect(byRes.tiny.status).toBe('ok'); // % spike but under the $50/mo floor
    expect(byRes.new.status).toBe('unknown');
    expect(byRes.new.pct).toBeNull();
    expect(a.anomalyUnknown).toBe(1);
  });
});

describe('cloudbill savings tracker', () => {
  it('finding -> action -> done with realised; blank realised stays unknown', () => {
    const a = analyze(makeSample(new Date(2026, 11, 26)), 'USD', { USD: 1, EUR: 0.935 });
    const f = a.findings.find(x => x.resource === 'old-worker' && x.kind === 'idle')!;
    let actions = [createActionFromFinding(f, 'platform')];
    expect(actions[0]).toMatchObject({ owner: 'platform', status: 'open', expectedMonthly: 420, realisedMonthly: null });
    actions = updateAction(actions, actions[0].id, { status: 'done' });
    expect(savingsTotals(actions)).toMatchObject({ realisedMonthly: 0, realisedUnknown: 1, doneCount: 1 });
    actions = updateAction(actions, actions[0].id, { realisedMonthly: 400, expectedMonthly: -5 });
    expect(savingsTotals(actions).realisedMonthly).toBe(400);
    expect(actions[0].expectedMonthly).toBe(420); // invalid patch ignored
    expect(actionsToCSV([{ ...actions[0], title: '=cmd' }])).toContain('"\'=cmd"');
  });
});

describe('cloudbill record hygiene', () => {
  it('manual add clears sample; duplicate add rejected', () => {
    const sampleRows = makeSample();
    const res = addRow(sampleRows, mkRow({ resource: 'real-vm' }));
    expect(res.added).toBe(true);
    expect(res.clearedSample).toBe(14);
    expect(res.rows).toHaveLength(1);
    expect(addRow(res.rows, mkRow({ resource: 'real-vm' })).duplicate).toBe(true);
    expect(addRow(res.rows, { date: '2026-02-30', amount: 10, currency: 'USD' }).added).toBe(false);
  });
  it('edit in place; editing a sample row adopts it and clears the rest', () => {
    const sampleRows = makeSample();
    const target = sampleRows[0];
    const res = updateRow(sampleRows, target.id, { amount: 999 });
    expect(res.ok).toBe(true);
    expect(res.rows).toHaveLength(1);
    expect(res.rows[0]).toMatchObject({ amount: 999, sample: undefined });
    const real = [mkRow({ id: '1', resource: 'x' }), mkRow({ id: '2', resource: 'y' })];
    expect(updateRow(real, '2', { resource: 'x' }).ok).toBe(false); // would duplicate
    expect(updateRow(real, '1', { team: 'new-team' }).rows.find(r => r.id === '1')?.team).toBe('new-team');
  });
  it('re-import dedupes; sample rows never merge into a real bill', () => {
    const imported = parseCSV('date,provider,service,resource,cost,currency\n2026-12-01,AWS,EC2,vm1,100,USD');
    const first = mergeImport(makeSample(), imported);
    expect(first.clearedSample).toBe(14);
    const second = mergeImport(first.rows, imported);
    expect(second.added).toBe(0);
    expect(second.rows).toHaveLength(1);
    const sampleImport = mergeImport(first.rows, makeSample());
    expect(sampleImport.droppedSample).toBe(14);
    expect(sampleImport.rows).toHaveLength(1);
  });
  it('CSV export labels sample rows and round-trips the label', () => {
    const csv = toCSV(makeSample());
    expect(csv.split('\n')[0]).toContain('sample');
    const back = parseCSV(csv);
    expect(back).toHaveLength(14);
    expect(back.every(r => r.sample)).toBe(true);
  });
});

describe('cloudbill backup round-trip + hostile input', () => {
  it('backup restores rows, actions, home and FX provenance', () => {
    const rows = [mkRow({ id: 'r1', resource: '=formula-vm' })];
    const actions = [createActionFromFinding(
      { key: 'idle|aws|ec2|vm', kind: 'idle', sev: 'HIGH', provider: 'AWS', service: 'EC2', resource: 'vm', lines: 1, cost: 100, monthlyEquivalent: 100, periodDays: 31, partial: false, text: 'Idle vm' }, 'ops')];
    const text = makeBackup(rows, actions, 'INR', { source: 'Frankfurter v2', date: '2026-12-27' });
    const back = parseBackup(text)!;
    expect(back.rows).toHaveLength(1);
    expect(back.rows[0].resource).toBe('=formula-vm'); // stored verbatim, guarded on CSV export
    expect(back.actions).toHaveLength(1);
    expect(back.home).toBe('INR');
    expect(back.fx).toEqual({ source: 'Frankfurter v2', date: '2026-12-27' });
    expect(text).not.toMatch(/api[_-]?key|secret|token/i);
  });
  it('legacy bare-array backup restores; junk and mixed sample are dropped', () => {
    expect(parseBackup(JSON.stringify([mkRow({})]))?.rows).toHaveLength(1);
    expect(parseBackup('not json')).toBeNull();
    expect(parseBackup('{"app":"other","rows":[]}')).toBeNull();
    const mixed = parseBackup(JSON.stringify({
      app: 'cloudbill',
      rows: [mkRow({ resource: 'real' }), { ...mkRow({ resource: 'fake' }), sample: true },
        { ...mkRow({ resource: 'bad' }), currency: 'dollars' }],
      actions: [{ title: 'x', expectedMonthly: -1 }, { title: 'ok', expectedMonthly: 10, realisedMonthly: 'lots' }],
    }))!;
    expect(mixed.rows.map(r => r.resource)).toEqual(['real']);
    expect(mixed.droppedSample).toBe(1);
    expect(mixed.skipped).toBe(1);
    expect(mixed.actions).toHaveLength(1);
    expect(mixed.actions[0].realisedMonthly).toBeNull();
  });
  it('only plain http(s) links without credentials are safe', () => {
    expect(safeHttpUrl('https://prices.azure.com/api/retail/prices')).toContain('https://');
    expect(safeHttpUrl('javascript:alert(1)')).toBeNull();
    expect(safeHttpUrl('data:text/html;base64,x')).toBeNull();
    expect(safeHttpUrl('//evil.example/x')).toBeNull();
    expect(safeHttpUrl('https://user:pass@evil.example/')).toBeNull();
  });
});

describe('cloudbill Azure rightsizing prices', () => {
  it('builds an encoded, injection-proof query or refuses', () => {
    const url = buildAzurePriceUrl('Standard_D2s_v3', 'eastus', 'USD')!;
    expect(url.startsWith('https://prices.azure.com/api/retail/prices?')).toBe(true);
    const filter = new URL(url).searchParams.get('$filter');
    expect(filter).toContain("armSkuName eq 'Standard_D2s_v3'");
    expect(filter).toContain("priceType eq 'Consumption'");
    expect(buildAzurePriceUrl("x' or 1 eq 1", 'eastus')).toBeNull();
    expect(buildAzurePriceUrl('Standard_D2s_v3', 'east us')).toBeNull();
    expect(buildAzurePriceUrl('Standard_D2s_v3', 'eastus', 'US')).toBeNull();
    expect(buildAzurePriceUrl('', 'eastus')).toBeNull();
  });
  it('parses live-shaped payload; unknown units stay unknown', () => {
    const prices = parseAzurePrices({ Items: [
      { armSkuName: 'Standard_D2s_v3', armRegionName: 'eastus', meterName: 'D2s v3', productName: 'Virtual Machines Dsv3 Series', serviceName: 'Virtual Machines', retailPrice: 0.096, unitOfMeasure: '1 Hour', currencyCode: 'USD', type: 'Consumption', effectiveStartDate: '2026-01-01T00:00:00Z' },
      { armSkuName: 'Standard_D2s_v3', armRegionName: 'eastus', meterName: 'D2s v3 Reserved', retailPrice: 500, unitOfMeasure: '1 Year', currencyCode: 'USD', type: 'Reservation' },
      { armSkuName: 'Standard_D2s_v3', armRegionName: 'eastus', meterName: 'Disk', retailPrice: 0.05, unitOfMeasure: '1 GB/Month', currencyCode: 'USD', type: 'Consumption' },
      { armSkuName: 'Standard_D2s_v3', armRegionName: 'eastus', meterName: 'EUR meter', retailPrice: 0.09, unitOfMeasure: '1 Hour', currencyCode: 'EUR', type: 'Consumption' },
      { armSkuName: 'Standard_D2s_v3', armRegionName: 'eastus', meterName: 'Free?', retailPrice: 0, unitOfMeasure: '1 Hour', currencyCode: 'USD', type: 'Consumption' },
    ] }, '2027-01-01T00:00:00.000Z', 'USD');
    expect(prices).toHaveLength(2);
    expect(prices[0].monthlyEstimate).toBeCloseTo(0.096 * 730);
    expect(prices[0].source).toContain('Azure Retail Prices');
    expect(prices[0].checkedAt).toBe('2027-01-01T00:00:00.000Z');
    expect(prices[1].monthlyEstimate).toBeNull();
    expect(parseAzurePrices({ Items: 'junk' }, 'x')).toEqual([]);
    expect(monthlyFromUnit(10, '10 Hours')).toBe(730);
    expect(monthlyFromUnit(10, '1 Month')).toBe(10);
  });
  it('saving is unknown unless both sides are real', () => {
    expect(rightsizingSaving(420, 70)).toBe(350);
    expect(rightsizingSaving(null, 70)).toBeNull();
    expect(rightsizingSaving(420, null)).toBeNull();
    expect(rightsizingSaving(420, NaN)).toBeNull();
  });
});
