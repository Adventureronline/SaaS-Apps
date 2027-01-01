import { describe, expect, it } from 'vitest';
import { addOrUpdateEntry, anomalies, budgetIcs, budgetStatus, breakdown, convertTotals, convertTotalsPartial,
  exportCsv, exportReport, fingerprint, grossNet, importText, localToday, makeBackup, mergeBackup, parseBackup,
  parseDateValue, parseFrankfurter, parseNumber, periodCompare, previewImport, projection, purgeSample,
  purgeSampleBudgets, reconcile, sampleBudget, sampleEntries, topMovers, totalsByCurrency, trend,
  unitCostChanges, untagged, validateBudget, type CostEntry } from './lib';

const e = (p: Partial<CostEntry>): CostEntry => ({ id: Math.random().toString(36), date: '2027-01-10', provider: 'AWS', service: 'EC2', quantity: 10, unit: 'hours', cost: 10, currency: 'USD', owner: 'a', tag: 'prod', ...p });
const days = (n: number, cost: number, start = 1) => Array.from({ length: n }, (_, i) => e({ date: `2027-01-${String(start + i).padStart(2, '0')}`, cost }));

describe('import + dedupe + aggregation', () => {
  const csv = 'ChargePeriodStart,ProviderName,ServiceName,UsageQuantity,PricingUnit,BilledCost,BillingCurrency,owner\n2027-01-05,AWS,EC2,24,hours,30,USD,platform\n2027-01-05,AWS,EC2,24,hours,30,USD,platform\nbad,AWS,EC2,1,hours,5,USD,x\n2027-02-31,AWS,S3,1,GB,5,USD,x';
  it('aliases, dedupe within file, bad rows counted with reasons', () => {
    const r = importText(csv, [], 'test.csv');
    expect(r.added).toBe(1); expect(r.duplicates).toBe(1); expect(r.skipped).toBe(2);
    expect(r.skipReasons['bad-date']).toBe(2); expect(r.mapping.cost).toBe('BilledCost');
  });
  it('same bill twice never double-counts', () => {
    const first = importText(csv, [], 'a.csv');
    const second = importText(csv, first.entries, 'a.csv');
    expect(second.added).toBe(0); expect(totalsByCurrency([...first.entries, ...second.entries])).toEqual({ USD: 30 });
  });
  it('24 hourly rows aggregate to correct total, not dedupe-deleted', () => {
    const rows = Array.from({ length: 24 }, (_, h) =>
      `2027-01-05T${String(h).padStart(2, '0')}:00:00,AWS,EC2,1,hours,2,USD,platform`).join('\n');
    const r = importText(`date,provider,service,quantity,unit,cost,currency,owner\n${rows}`, [], 'hourly.csv');
    expect(r.added).toBe(24); expect(totalsByCurrency(r.entries)).toEqual({ USD: 48 });
    const again = importText(`date,provider,service,quantity,unit,cost,currency,owner\n${rows}`, r.entries, 'hourly.csv');
    expect(again.added).toBe(0);
  });
  it('24 identical date-only rows aggregate; per-resource rows kept', () => {
    const identical = Array.from({ length: 24 }, () => '2027-01-05,AWS,EC2,1,hours,2,USD,platform').join('\n');
    const r = importText(`date,provider,service,quantity,unit,cost,currency,owner\n${identical}`, [], 'h.csv');
    expect(r.aggregated).toBe(24); expect(totalsByCurrency(r.entries)).toEqual({ USD: 48 });
    const res = importText('date,provider,service,quantity,unit,cost,currency,resource\n2027-01-05,AWS,EC2,1,hours,2,USD,i-1\n2027-01-05,AWS,EC2,1,hours,2,USD,i-2', [], 'r.csv');
    expect(res.added).toBe(2); expect(totalsByCurrency(res.entries)).toEqual({ USD: 4 });
  });
  it('full precision: 10000 x $0.004 = $40, not $0', () => {
    const rows = Array.from({ length: 100 }, (_, i) =>
      `2027-01-05,OpenAI,gpt-x,100,tokens,0.004,USD,res-${i}`).join('\n');
    const r = importText(`date,provider,service,quantity,unit,cost,currency,resource\n${rows}`, [], 'micro.csv');
    expect(totalsByCurrency(r.entries).USD).toBeCloseTo(0.4, 9);
    expect(totalsByCurrency([e({ cost: 0.004, quantity: 1 })]).USD).toBe(0.004);
  });
  it('normalized fingerprint: unit/service synonyms + blank owner dedupe; near-duplicate warned', () => {
    const a = e({ provider: 'Amazon Web Services', service: 'Amazon Elastic Compute Cloud', unit: 'hrs', owner: 'unknown', tag: 'production' });
    const b = e({ provider: 'AWS', service: 'EC2', unit: 'hours', owner: '', tag: 'prod' });
    expect(fingerprint(a)).toBe(fingerprint(b));
    const r = importText('date,provider,service,quantity,unit,cost,currency\n2027-01-10,AWS,EC2,10,hours,10.05,USD', [e({})], 'near.csv');
    expect(r.added).toBe(1); expect(r.nearDuplicates.length).toBe(1);
  });
  it('secret columns dropped, secret values redacted, sample rows skipped on import', () => {
    const r = importText('date,provider,service,cost,api_key,owner,sample\n2027-01-05,AWS,EC2,10,sk-abcdefghijklmnop,sk-abcdefghijklmnop,\n2027-01-05,AWS,EC2,10,x,y,SAMPLE', [], 'x.csv');
    expect(r.secretFieldsDropped).toBe(1); expect(r.skipReasons['sample-row']).toBe(1);
    expect(JSON.stringify(r.entries)).not.toContain('sk-abcdefghijklmnop');
  });
});

describe('provider-native imports', () => {
  it('provider-less import uses default provider/currency picker values', () => {
    const r = importText('date,service,cost\n2027-01-05,EC2,10', [], 'x.csv', new Date(), { defaultProvider: 'AWS', defaultCurrency: 'eur' });
    expect(r.entries[0]).toMatchObject({ provider: 'AWS', currency: 'EUR' });
    const none = importText('date,service,cost\n2027-01-05,EC2,10', [], 'x.csv');
    expect(none.skipReasons['no-provider']).toBe(1);
  });
  it('Azure aliases incl BillingCurrencyCode; EffectiveCost beats BilledCost', () => {
    const r = importText('Date,MeterCategory,MeterName,Quantity,UnitOfMeasure,CostInBillingCurrency,BillingCurrencyCode,ChargeType,ResourceGroup\n2027-01-05,Virtual Machines,D4s,24,Hours,31.5,EUR,Usage,rg1', [], 'azure.csv');
    expect(r.preset).toBe('azure'); expect(r.entries[0]).toMatchObject({ provider: 'Azure', currency: 'EUR', cost: 31.5 });
    const focus = importText('ChargePeriodStart,ProviderName,ServiceName,BilledCost,EffectiveCost,BillingCurrency,ChargeCategory\n2027-01-05,AWS,EC2,100,80,USD,Usage', [], 'focus.csv');
    expect(focus.entries[0].cost).toBe(80);
    const credit = importText('ChargePeriodStart,ProviderName,ServiceName,BilledCost,BillingCurrency,ChargeCategory\n2027-01-05,AWS,EC2,25,USD,Credit', [], 'focus.csv');
    expect(credit.entries[0]).toMatchObject({ cost: -25, chargeType: 'credit' });
  });
  it('GCP nested service.description + credits; AWS CUR lineItem/* aliases', () => {
    const gcp = importText(JSON.stringify([{ usage_start_time: '2027-01-05T00:00:00Z', service: { description: 'Compute Engine' },
      usage: { amount: 24, unit: 'hour' }, cost: 50, currency: 'USD', credits: [{ amount: -5 }], project: { id: 'p1' } }]), [], 'gcp.json');
    expect(gcp.entries).toHaveLength(2);
    expect(totalsByCurrency(gcp.entries)).toEqual({ USD: 45 });
    const cur = importText('lineItem/UsageStartDate,lineItem/ProductCode,lineItem/UsageAmount,pricing/unit,lineItem/UnblendedCost,lineItem/CurrencyCode,lineItem/ResourceId,identity/LineItemId\n2027-01-05T00:00:00Z,AmazonEC2,24,Hrs,30,USD,i-123,abc', [], 'cur.csv');
    expect(cur.preset).toBe('aws-cur');
    expect(cur.entries[0]).toMatchObject({ provider: 'AWS', service: 'AmazonEC2', cost: 30, resource: 'i-123', externalId: 'abc' });
  });
  it('Cost Explorer pivot JSON + wide CSV', () => {
    const ce = importText(JSON.stringify({ ResultsByTime: [{ TimePeriod: { Start: '2027-01-01', End: '2027-01-02' },
      Groups: [{ Keys: ['Amazon EC2'], Metrics: { UnblendedCost: { Amount: '12.5', Unit: 'USD' } } },
        { Keys: ['Amazon S3'], Metrics: { UnblendedCost: { Amount: '2.5', Unit: 'USD' } } }] }] }), [], 'ce.json');
    expect(ce.added).toBe(2); expect(totalsByCurrency(ce.entries)).toEqual({ USD: 15 });
    const wide = importText('date,EC2,S3\n2027-01-01,10,2\n2027-01-02,11,3', [], 'wide.csv', new Date(), { defaultProvider: 'AWS', defaultCurrency: 'USD' });
    expect(wide.added).toBe(4); expect(totalsByCurrency(wide.entries)).toEqual({ USD: 26 });
  });
  it('OpenAI/Anthropic nested buckets, epoch dates, tokens x dated price = estimate', () => {
    const openai = importText(JSON.stringify({ data: [{ start_time: 1767571200, end_time: 1767657600,
      results: [{ model: 'gpt-4o', input_tokens: 1000000, output_tokens: 100000 }] }] }), [], 'oa.json');
    // 1M in x $2.50 + 0.1M out x $10 = $3.50 estimate
    expect(openai.entries[0].cost).toBeCloseTo(3.5, 9);
    expect(openai.entries[0].estimate).toBe(true); expect(openai.entries[0].provider).toBe('OpenAI');
    const anthropic = importText(JSON.stringify({ data: [{ starting_at: '2027-01-05T00:00:00Z',
      results: [{ model: 'claude-sonnet-4-20250514', input_tokens: 1000000, output_tokens: 0 }] }] }), [], 'an.json', new Date(), { preset: 'anthropic' });
    expect(anthropic.entries[0]).toMatchObject({ provider: 'Anthropic', cost: 3, estimate: true });
    const unknownModel = importText(JSON.stringify({ data: [{ start_time: 1767571200,
      results: [{ model: 'mystery-9', input_tokens: 1000, output_tokens: 0 }] }] }), [], 'oa.json');
    expect(unknownModel.skipReasons['no-price-for-model']).toBe(1); // unknown, never $0
  });
  it('EU semicolon CSV + locale numbers', () => {
    const r = importText('date;provider;service;cost;currency\n05.01.2027;AWS;EC2;1.234,56;EUR', [], 'eu.csv');
    expect(r.entries[0]).toMatchObject({ date: '2027-01-05', cost: 1234.56 });
    expect(parseNumber('(1,234.56)')).toBe(-1234.56);
    expect(parseNumber('NaN')).toBeNull(); expect(parseNumber('')).toBeNull();
  });
  it('preview shows mapping + skip reasons without committing', () => {
    const p = previewImport('date,service,cost\n2027-01-05,EC2,10\nbad,EC2,5', [], 'x.csv', { defaultProvider: 'AWS' });
    expect(p.mapping.service).toBe('service'); expect(p.skipReasons['bad-date']).toBe(1); expect(p.added).toBe(1);
  });
});

describe('dates', () => {
  it('offset dates land in correct local month; epoch + non-ISO handled', () => {
    const p = parseDateValue('2027-01-01T00:30:00+05:30');
    expect(p).not.toBeNull();
    // local date depends on TZ but must be Dec 31 or Jan 1, never shifted twice
    expect(['2026-12-31', '2027-01-01']).toContain(p!.date);
    expect(parseDateValue(1767571200)?.date).toMatch(/^2026-01-0[45]$/);
    expect(parseDateValue('5 Jan 2027')?.date).toBe('2027-01-05');
    expect(parseDateValue('13/01/2027')?.date).toBe('2027-01-13');
    expect(parseDateValue('01/13/2027')?.date).toBe('2027-01-13');
    expect(localToday(new Date(2027, 0, 5, 23, 30))).toBe('2027-01-05');
  });
});

describe('sample + unknown invariants', () => {
  it('sample excluded, sample budget purged, backup carries no sample', () => {
    const s = sampleEntries(new Date('2027-01-15T12:00:00'));
    expect(totalsByCurrency(s)).toEqual({});
    expect(purgeSample(s)).toEqual([]);
    expect(purgeSampleBudgets([sampleBudget()])).toEqual([]);
    expect(makeBackup(s, [sampleBudget()])).not.toContain('SAMPLE');
    expect(exportCsv(s).split('\n')).toHaveLength(1); // header only
    expect(exportReport(s, [sampleBudget()], '2027-01-15')).toContain('SAMPLE data present');
  });
  it('sample edit blocked; manual empty cost rejected; manual dedupe', () => {
    const s = sampleEntries(new Date('2027-01-15T12:00:00'));
    expect(addOrUpdateEntry(s, { ...s[0], cost: 1 }, s[0].id).error).toContain('SAMPLE');
    expect(addOrUpdateEntry([], e({ cost: '' as unknown as number }), null).error).toContain('empty is not zero');
    const first = addOrUpdateEntry([], e({}), null);
    expect(addOrUpdateEntry(first.entries, e({ id: 'other' }), null).error).toContain('Duplicate');
  });
  it('currencies never summed; partial FX conversion keeps unknown separate', () => {
    const es = [e({ cost: 10, currency: 'USD' }), e({ cost: 20, currency: 'EUR', service: 'S3' }), e({ cost: 5, currency: 'XYZ', service: 'X' })];
    expect(convertTotals(totalsByCurrency(es), { EUR: 0.5 }, 'USD')).toBeNull();
    const partial = convertTotalsPartial(totalsByCurrency(es), { EUR: 0.5 }, 'USD');
    expect(partial.converted).toBe(50); expect(partial.unconverted).toEqual([{ currency: 'XYZ', amount: 5 }]);
    const fx = parseFrankfurter({ base: 'USD', date: '2027-01-01', rates: { EUR: 0.92 } }, 'USD');
    expect(fx).toMatchObject({ base: 'USD', date: '2027-01-01' });
    expect(parseFrankfurter({ base: 'EUR', rates: { USD: 1.1 } }, 'USD')).toBeNull();
  });
  it('future rows excluded from totals when today given', () => {
    const es = [e({ date: '2027-01-05', cost: 10 }), e({ date: '2027-01-20', cost: 999 })];
    expect(totalsByCurrency(es, '2027-01-10')).toEqual({ USD: 10 });
  });
});

describe('anomaly hand-checked', () => {
  it('median 10/day then 35 spike = 3.5x excess 25, price/quantity split', () => {
    const es = [...days(10, 10), e({ date: '2027-01-11', cost: 35, quantity: 10 })];
    const a = anomalies(es, 2, { today: '2027-01-12' });
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ kind: 'spike', baselineMedian: 10, ratio: 3.5, excess: 25 });
    // same quantity, unit price 1 -> 3.5: all price effect
    expect(a[0].priceEffect).toBeCloseTo(25, 6); expect(a[0].quantityEffect).toBeCloseTo(0, 6);
    expect(a[0].entryIds).toHaveLength(1);
  });
  it('drop-to-zero detected once; steady + short history clean; credits do not lower baseline', () => {
    const dropped = anomalies(days(10, 10), 2, { today: '2027-01-14' });
    expect(dropped.filter(a => a.kind === 'drop-to-zero')).toHaveLength(1);
    expect(anomalies([...days(10, 10), e({ date: '2027-01-11', cost: 2 })], 2, { today: '2027-01-12' })).toEqual([]);
    expect(anomalies(days(3, 100), 2, { today: '2027-01-05' })).toEqual([]);
    const withCredit = [...days(10, 10), e({ date: '2027-01-05', cost: -50, chargeType: 'credit', service: 'EC2' }),
      e({ date: '2027-01-11', cost: 35 })];
    const a = anomalies(withCredit, 2, { today: '2027-01-12' });
    expect(a.find(x => x.date === '2027-01-11')?.baselineMedian).toBe(10);
  });
  it('case-insensitive groups + separator-safe service names', () => {
    const es = [...days(10, 10).map(x => ({ ...x, provider: 'aws', service: 'EC|2' })),
      e({ date: '2027-01-11', cost: 40, provider: 'AWS', service: 'ec|2' })];
    const a = anomalies(es, 2, { today: '2027-01-12' });
    expect(a).toHaveLength(1); expect(a[0].service).toBe('EC|2');
  });
});

describe('projection + budget honesty', () => {
  it('Jan 1-10 at 10/day: MTD 100, distinct covered 10, projected 310', () => {
    const p = projection(days(10, 10), 'USD', '2027-01-10');
    expect(p).toMatchObject({ monthToDate: 100, coveredDays: 10, dailyRate: 10, projected: 310, confidence: 'ok' });
  });
  it('distinct days: two rows same day cover 1 day; single monthly row not x31', () => {
    const p = projection([e({ date: '2027-01-01', cost: 10 }), e({ date: '2027-01-01', cost: 10, service: 'S3' })], 'USD', '2027-01-01');
    expect(p.coveredDays).toBe(1);
    const monthly = projection([e({ date: '2027-01-01', cost: 310, granularity: 'month' })], 'USD', '2027-01-10');
    expect(monthly.projected).toBe(310); expect(monthly.monthlyRow).toBe(true);
  });
  it('stale data projection unknown; one-offs/credits excluded from run-rate', () => {
    const stale = projection(days(5, 10), 'USD', '2027-01-20');
    expect(stale.stale).toBe(true); expect(stale.projected).toBeNull();
    const es = [...days(10, 10), e({ date: '2027-01-03', cost: 500, chargeType: 'oneoff', service: 'Setup' }),
      e({ date: '2027-01-04', cost: -20, chargeType: 'credit', service: 'Credit' })];
    const p = projection(es, 'USD', '2027-01-10');
    expect(p.monthToDate).toBe(580); expect(p.dailyRate).toBe(10);
    expect(p.projected).toBe(580 + 10 * 21); expect(p.excludedFromRunRate).toBe(480);
  });
  it('no data = unknown; future excluded+counted', () => {
    expect(projection([], 'USD', '2027-01-10').projected).toBeNull();
    const p = projection([e({ date: '2027-01-20', cost: 999 })], 'USD', '2027-01-10');
    expect(p.monthToDate).toBe(0); expect(p.futureDated).toBe(1);
  });
  it('budget: no matching data = unknown never ok; currency mismatch flagged; stale unknown', () => {
    const b = { id: 'b1', provider: 'AWS', service: '', monthlyLimit: 200, currency: 'USD', alertPct: 80 };
    expect(budgetStatus([], b, '2027-01-10').status).toBe('unknown');
    const mismatch = budgetStatus([e({ currency: 'EUR', date: '2027-01-05' })], b, '2027-01-10');
    expect(mismatch.status).toBe('unknown'); expect(mismatch.currencyMismatch).toEqual(['EUR']);
    expect(budgetStatus(days(5, 10), b, '2027-01-20').status).toBe('unknown');
    expect(budgetStatus(days(10, 10), b, '2027-01-10').status).toBe('projected-over');
    expect(budgetStatus(days(10, 1), b, '2027-01-10').status).toBe('ok');
    expect(budgetStatus(days(10, 25), b, '2027-01-10').status).toBe('over');
    expect(validateBudget({ provider: 'AWS', monthlyLimit: -1, currency: 'USD', alertPct: 80 })).not.toBeNull();
    expect(validateBudget({ provider: 'AWS', monthlyLimit: 10, currency: 'US', alertPct: 80 })).not.toBeNull();
  });
});

describe('movers, unit cost, untagged, gross/net, breakdown, periods, reconcile', () => {
  it('movers incl negatives; new service pct null', () => {
    const es = [e({ date: '2027-01-05', cost: 70 }), e({ date: '2027-01-12', cost: 140 }),
      e({ date: '2027-01-12', service: 'NewAPI', provider: 'OpenAI', cost: 50 }),
      e({ date: '2027-01-05', service: 'Credit', cost: -30 }), e({ date: '2027-01-12', service: 'Credit', cost: -10 })];
    const mv = topMovers(es, '2027-01-14');
    expect(mv[0]).toMatchObject({ service: 'EC2', delta: 70, pct: 100 });
    expect(mv.find(m => m.service === 'NewAPI')!.pct).toBeNull();
    expect(mv.find(m => m.service === 'Credit')).toMatchObject({ delta: 20, pct: null });
  });
  it('unit cost full precision; unknown quantity excluded', () => {
    const es = [...days(4, 0.04).map(x => ({ ...x, quantity: 100 })),
      ...Array.from({ length: 4 }, (_, i) => e({ date: `2027-01-${10 + i}`, cost: 0.08, quantity: 100 })),
      e({ date: '2027-01-20', quantity: null, cost: 9999 })];
    const uc = unitCostChanges(es);
    expect(uc).toHaveLength(1); expect(uc[0].earlyUnitCost).toBeCloseTo(0.0004, 10); expect(uc[0].pct).toBe(100);
  });
  it('untagged share of gross; gross vs net; trend negatives kept', () => {
    const es = [e({ cost: 30, owner: '', tag: '' }), e({ cost: 70 }), e({ cost: -20, service: 'Credit' })];
    expect(untagged(es)[0]).toMatchObject({ untaggedCost: 30, gross: 100, pct: 30 });
    expect(grossNet(es)[0]).toMatchObject({ gross: 100, credits: -20, net: 80 });
    expect(trend(es, 'day')[0].cost).toBe(80);
  });
  it('breakdown search + period compare + reconcile', () => {
    const es = [e({ date: '2027-01-05', cost: 100 }), e({ date: '2027-01-12', cost: 150 }),
      e({ date: '2027-01-12', service: 'S3', cost: 50 })];
    expect(breakdown(es, 'service', '2027-01-14', 's3')).toHaveLength(1);
    const pc = periodCompare(es, '2027-01-08', '2027-01-14');
    expect(pc[0]).toMatchObject({ current: 200, previous: 100, delta: 100, pct: 100 });
    expect(reconcile(es, { provider: 'AWS', currency: 'USD', start: '2027-01-01', end: '2027-01-31', total: 300 }).status).toBe('match');
    expect(reconcile(es, { provider: 'AWS', currency: 'USD', start: '2027-01-01', end: '2027-01-31', total: 250 }).diff).toBe(50);
    expect(reconcile(es, { provider: 'GCP', currency: 'USD', start: '2027-01-01', end: '2027-01-31', total: 1 }).status).toBe('unknown');
  });
});

describe('backup + export hostile', () => {
  it('backup round-trip, secret dropped, duplicate ids regenerated, merge dedupes', () => {
    const es = [e({ id: 'x', cost: 42 })];
    const budgets = [{ id: 'b', provider: 'AWS', service: '', monthlyLimit: 100, currency: 'USD', alertPct: 80 }];
    const back = parseBackup(makeBackup(es, budgets))!;
    expect(back.entries[0].cost).toBe(42); expect(back.budgets).toHaveLength(1);
    const hostile = JSON.stringify({ format: 'costwatcher-backup', version: 2,
      entries: [{ ...e({ id: 'dup' }), api_key: 'sk-abcdefghijklmnop' }, e({ id: 'dup', cost: 11, service: 'S3' }),
        { ...e({ id: 's' }), sample: true }], budgets: [{ ...budgets[0], id: 'sample-budget', sample: true }] });
    const parsed = parseBackup(hostile)!;
    expect(JSON.stringify(parsed)).not.toContain('sk-abcdefghijklmnop');
    expect(parsed.entries).toHaveLength(2); expect(new Set(parsed.entries.map(x => x.id)).size).toBe(2);
    expect(parsed.budgets).toHaveLength(0);
    const merged = mergeBackup(es, budgets, back);
    expect(merged.addedEntries).toBe(0); expect(merged.addedBudgets).toBe(0);
    expect(parseBackup('{"nope":1}')).toBeNull();
  });
  it('CSV formula guard reimportable; report escapes markdown', () => {
    const es = [e({ provider: '=cmd', cost: 5 }), e({ provider: 'A|B', cost: 5, service: 'S3' })];
    const csv = exportCsv(es);
    expect(csv).toContain("'=cmd");
    const back = importText(csv, [], 'export.csv');
    expect(back.entries.find(x => x.provider === '=cmd')).toBeTruthy();
    expect(exportReport(es, [], '2027-01-15')).toContain('A\\|B');
  });
  it('ics monthly rrule, escaped, sample budget excluded', () => {
    const ics = budgetIcs([{ id: 'b', provider: 'AWS; x', service: '', monthlyLimit: 100, currency: 'USD', alertPct: 80 }, sampleBudget()], '2027-01-15');
    expect(ics).toContain('RRULE:FREQ=MONTHLY'); expect(ics).toContain('AWS\\; x');
    expect(ics.match(/BEGIN:VEVENT/g)).toHaveLength(1);
  });
});
