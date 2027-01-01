import { describe, it, expect } from 'vitest';
import { blankEntry, daysUntil, entryFromRow, isHighRiskUse, isValidHfId, isValidISODate, licenceClass,
  lintModel, nextId, normalizeEntry, parseCsv, parseHfModel, parseIdList, reviewAgenda, reviewText,
  riskTier, samples, toCsv, todayISO } from './lib';

const m = (patch: Partial<ReturnType<typeof blankEntry>>) => ({ ...blankEntry(), id: 'MDL-001', name: 'X', ...patch });

describe('review expiry math', () => {
  it('counts exact days incl leap year', () => {
    expect(daysUntil('2028-03-01', '2028-02-28')).toBe(2);
    expect(daysUntil('2026-12-01', '2026-12-24')).toBe(-23);
    expect(daysUntil('junk', '2026-12-24')).toBeNull();
  });
});
describe('risk tier heuristic', () => {
  it('grades by data x autonomy x use', () => {
    expect(riskTier(m({ dataSensitivity: 'public', autonomy: 'assistive', purpose: 'tagging' }))).toBe('low');
    expect(riskTier(m({ dataSensitivity: 'personal', autonomy: 'supervised', purpose: 'support' }))).toBe('moderate');
    expect(riskTier(m({ dataSensitivity: 'sensitive', autonomy: 'autonomous', purpose: 'hiring screening' }))).toBe('critical');
    expect(riskTier(m({ dataSensitivity: 'confidential', autonomy: 'autonomous', purpose: 'summaries' }))).toBe('moderate');
  });
});
describe('licence class', () => {
  it('classifies permissive/restrictive/unknown', () => {
    expect(licenceClass('apache-2.0')).toBe('permissive');
    expect(licenceClass('mit')).toBe('permissive');
    expect(licenceClass('cc-by-nc-4.0')).toBe('non-commercial');
    expect(licenceClass('')).toBe('unknown');
    expect(licenceClass('unknown')).toBe('unknown');
  });
});
describe('governance lint', () => {
  const rules = (e: ReturnType<typeof m>, all = [e]) => lintModel(e, all, '2026-12-24').map(f => f.rule);
  it('flags the forgotten chatbot pattern', () => {
    const e = m({ owner: '', approvalStatus: 'proposed', dataSensitivity: 'personal', licence: 'unknown', version: 'latest', reviewDate: '2026-12-01' });
    expect(rules(e)).toEqual(expect.arrayContaining(['no-owner', 'unapproved-sensitive-data', 'licence-unknown', 'unpinned-version', 'review-overdue']));
  });
  it('flags high-risk use without oversight + restrictive licence', () => {
    const e = m({ owner: 'HR', purpose: 'credit scoring', humanOversight: '', licence: 'cc-by-nc-4.0', version: '1.0', reviewDate: '2027-06-01', deployment: 'api' });
    expect(rules(e)).toEqual(expect.arrayContaining(['high-risk-no-oversight', 'licence-non-commercial']));
  });
  it('clean approved model has no flags; retired never flags', () => {
    const e = m({ owner: 'Team', approvalStatus: 'approved', approver: 'Board', licence: 'mit', version: '2.0', reviewDate: '2027-06-01', deployment: 'api', purpose: 'search' });
    expect(rules(e)).toEqual([]);
    expect(rules(m({ approvalStatus: 'retired' }))).toEqual([]);
  });
  it('flags duplicates and stale upstream', () => {
    const a = m({ id: 'MDL-001', hfId: 'org/model', owner: 'T', licence: 'mit', version: '1', reviewDate: '2027-01-01', deployment: 'api', lastModified: '2023-01-01T00:00:00Z' });
    const b = m({ id: 'MDL-002', hfId: 'Org/Model' });
    expect(rules(a, [a, b])).toEqual(expect.arrayContaining(['duplicate', 'stale-upstream']));
  });
  it('agenda orders critical first', () => {
    const crit = m({ id: 'MDL-001', dataSensitivity: 'sensitive', approvalStatus: 'proposed' });
    const low = m({ id: 'MDL-002', owner: 'T', licence: 'mit', version: '1', reviewDate: '2027-01-10', deployment: 'api' });
    const agenda = reviewAgenda([low, crit], '2026-12-24');
    expect(agenda[0].model.id).toBe('MDL-001');
  });
});
describe('HF parsing (real response shape)', () => {
  it('parses licence/downloads/lastModified from cardData + tags', () => {
    const meta = parseHfModel({ id: 'sentence-transformers/all-MiniLM-L6-v2', pipeline_tag: 'sentence-similarity',
      library_name: 'sentence-transformers', downloads: 137589996, likes: 5970,
      lastModified: '2026-06-01T06:29:13.000Z', gated: false,
      cardData: { license: 'apache-2.0' }, tags: ['license:apache-2.0'] });
    expect(meta).toMatchObject({ licence: 'apache-2.0', downloads: 137589996, provider: 'sentence-transformers', gated: false });
  });
  it('falls back to tag licence, unknown when absent, null on junk', () => {
    expect(parseHfModel({ id: 'a/b', tags: ['license:mit'] })?.licence).toBe('mit');
    expect(parseHfModel({ id: 'a/b' })?.licence).toBe('unknown');
    expect(parseHfModel({ error: 'not found' })).toBeNull();
    expect(parseHfModel(null)).toBeNull();
  });
  it('validates ids and parses pasted lists incl URLs', () => {
    expect(isValidHfId('org/model-name.v2')).toBe(true);
    expect(isValidHfId('https://x')).toBe(false);
    expect(parseIdList('org/a\nhttps://huggingface.co/org/b, org/a\n- gpt2')).toEqual(['org/a', 'org/b', 'gpt2']);
  });
});
describe('CSV round-trip', () => {
  it('exports and re-imports, neutralizing formulas', () => {
    const e = m({ name: '=HYPERLINK("x")', provider: 'P, Inc', owner: 'T', licence: 'mit', version: '1' });
    const csv = toCsv([e]);
    expect(csv).toContain("'=HYPERLINK");
    const back = entryFromRow(parseCsv(csv)[0]);
    expect(back?.provider).toBe('P, Inc');
    expect(back?.licence).toBe('mit');
  });
  it('tolerant headers, missing fields stay missing', () => {
    const rows = parseCsv('Model Name,Owner,License\nChat X,,apache-2.0\n,,\n');
    const e = entryFromRow(rows[0]);
    expect(e?.name).toBe('Chat X'); expect(e?.owner).toBe(''); expect(e?.approvalStatus).toBe('proposed');
  });
});
describe('samples + ids', () => {
  it('samples are labelled, realistic, relative-dated; clean one has no flags', () => {
    const s = samples('2026-12-26');
    expect(s).toHaveLength(8);
    expect(s.every(x => x.sample && x.notes.includes('SAMPLE'))).toBe(true);
    expect(s.every(x => x.downloads === null)).toBe(true); // no stale counts
    expect(lintModel(s[0], s, '2026-12-26')).toEqual([]);
    const rules = (i: number) => lintModel(s[i], s, '2026-12-26').map(f => f.rule);
    expect(rules(2)).toEqual(expect.arrayContaining(['no-owner', 'unapproved-sensitive-data', 'review-overdue', 'unpinned-version']));
    expect(rules(3)).toContain('licence-restrictive');       // OpenRAIL
    expect(rules(4)).toContain('licence-proprietary');       // Llama community terms
    expect(rules(5)).toEqual(expect.arrayContaining(['review-overdue', 'stale-upstream']));
    expect(rules(6)).toEqual(expect.arrayContaining(['unapproved-sensitive-data', 'licence-proprietary', 'deprecation-soon'])); // proprietary API + EOL
    expect(rules(7)).toEqual(expect.arrayContaining(['high-risk-no-oversight', 'licence-non-commercial']));
    // review dates move with "today", never hard-coded stale
    expect(samples('2027-06-01')[2].reviewDate).toBe('2027-05-18');
    expect(nextId(s)).toBe('MDL-001'); // sample ids do not consume register numbers
    expect(nextId([m({ id: 'MDL-009' })])).toBe('MDL-010');
  });
});
describe('audit regressions', () => {
  it('rejects impossible dates; local todayISO', () => {
    expect(isValidISODate('2026-02-30')).toBe(false);
    expect(isValidISODate('2028-02-29')).toBe(true);
    expect(daysUntil('2026-02-30', '2026-01-01')).toBeNull();
    expect(reviewText({ reviewDate: '2026-13-01' }, '2026-12-26')).toBe('invalid review date');
    expect(todayISO(new Date(2026, 11, 26, 23, 59))).toBe('2026-12-26');
  });
  it('licence: proprietary/llama proprietary, unrecognised unknown, cc-by permissive', () => {
    expect(licenceClass('proprietary')).toBe('proprietary');
    expect(licenceClass('llama3.1')).toBe('proprietary');
    expect(licenceClass('openrail++')).toBe('restrictive');
    expect(licenceClass('cc-by-4.0')).toBe('permissive');
    expect(licenceClass('cc-by-sa-4.0')).toBe('copyleft');
    expect(licenceClass('some-custom-terms')).toBe('unknown');
    expect(licenceClass('custom')).toBe('unknown');
  });
  it('high-risk use catches healthcare / candidate screening, not plain support', () => {
    expect(isHighRiskUse('Healthcare triage assistant')).toBe(true);
    expect(isHighRiskUse('Candidate screening for roles')).toBe(true);
    expect(isHighRiskUse('Customer support replies')).toBe(false);
  });
  it('lint: invalid review date, unverified imported approval, no purpose', () => {
    const e = m({ owner: 'T', purpose: '', approvalStatus: 'approved', approver: 'Board',
      approvalVerified: false, licence: 'mit', version: '1', reviewDate: 'next spring', deployment: 'api' });
    expect(lintModel(e, [e], '2026-12-26').map(f => f.rule))
      .toEqual(expect.arrayContaining(['review-date-invalid', 'approval-unverified', 'no-purpose']));
  });
  it('duplicate needs hfId or name+provider; rejected ignored', () => {
    const a = m({ id: 'MDL-001', name: 'Bot', provider: '', owner: 'T', licence: 'mit', version: '1', reviewDate: '2027-06-01', deployment: 'api', purpose: 'x' });
    const b = m({ id: 'MDL-002', name: 'Bot', provider: '' });
    expect(lintModel(a, [a, b], '2026-12-26').map(f => f.rule)).not.toContain('duplicate');
  });
  it('CSV round-trip keeps downloads/likes/sample/approvalVerified', () => {
    const e = m({ name: 'Embedder', downloads: 1234567, likes: 42, sample: true,
      approvalStatus: 'approved', approver: 'Board', approvalVerified: false, licence: 'mit' });
    expect(toCsv([e])).not.toContain('Embedder'); // samples excluded from exports by default
    const back = entryFromRow(parseCsv(toCsv([e], { includeSamples: true }))[0]);
    expect(back?.downloads).toBe(1234567); expect(back?.likes).toBe(42);
    expect(back?.sample).toBe(true); expect(back?.approvalVerified).toBe(false);
  });
  it('imported approval defaults to unverified; formula with leading space neutralized', () => {
    const e = entryFromRow({ name: 'X', approvalstatus: 'approved', approver: 'Someone' });
    expect(e?.approvalVerified).toBe(false);
    expect(toCsv([m({ name: ' =cmd' })])).toContain("' =cmd");
    expect(parseCsv('\uFEFFname,owner\nBot,Team')[0].name).toBe('Bot');
  });
  it('parseIdList dedupes case-insensitively and skips datasets/spaces URLs', () => {
    expect(parseIdList('Org/Model\norg/model\nhttps://huggingface.co/datasets/org/data\nhttps://huggingface.co/spaces/org/app'))
      .toEqual(['Org/Model']);
    expect(isValidHfId('org/model..x')).toBe(false);
    expect(isValidHfId('org/model-')).toBe(false);
  });
  it('parseHfModel handles licence arrays and bad numbers', () => {
    expect(parseHfModel({ id: 'a/b', cardData: { license: ['mit', 'apache-2.0'] } })?.licence).toBe('mit, apache-2.0');
    expect(parseHfModel({ id: 'a/b', downloads: -5, likes: 'many' })).toMatchObject({ downloads: null, likes: null });
    expect(parseHfModel({ id: 'a/b', gated: 'manual' })?.gated).toBe(true);
  });
  it('normalizeEntry coerces junk safely and rejects nameless rows', () => {
    const e = normalizeEntry({ name: 'Bot', dataSensitivity: 'TOP-SECRET', autonomy: 7,
      approvalStatus: 'maybe', downloads: 'lots', history: 'nope', sample: 'yes' });
    expect(e).toMatchObject({ dataSensitivity: 'internal', autonomy: 'supervised',
      approvalStatus: 'proposed', downloads: null, history: [] });
    expect(e?.sample).toBeUndefined();
    expect(normalizeEntry({ owner: 'T' })).toBeNull();
    expect(normalizeEntry(null)).toBeNull();
    expect(riskTier(e!)).toBe('low');
  });
});
describe('live lookup input + licence honesty', () => {
  it('normalizeLookupInput accepts IDs and URLs users actually paste', async () => {
    const { normalizeLookupInput } = await import('./lib');
    expect(normalizeLookupInput('Qwen/Qwen3-8B')).toBe('Qwen/Qwen3-8B');
    expect(normalizeLookupInput('https://huggingface.co/Qwen/Qwen2.5-7B-Instruct')).toBe('Qwen/Qwen2.5-7B-Instruct');
    expect(normalizeLookupInput('https://hf.co/openai/whisper-large-v3')).toBe('openai/whisper-large-v3');
    expect(normalizeLookupInput('meta-llama/Llama-3.1-8B-Instruct/')).toBe('meta-llama/Llama-3.1-8B-Instruct');
    expect(normalizeLookupInput('gpt2')).toBe('gpt2');
    expect(normalizeLookupInput('llama 3.1 8b')).toBe('');
    expect(normalizeLookupInput('https://huggingface.co/datasets/squad')).toBe('');
  });
  it("licence 'other' surfaces license_name (FLUX.1-dev shape)", () => {
    const meta = parseHfModel({ id: 'black-forest-labs/FLUX.1-dev', gated: 'manual',
      downloads: 235614, downloadsAllTime: 9000000,
      cardData: { license: 'other', license_name: 'flux-1-dev-non-commercial-license' },
      tags: ['license:other'] });
    expect(meta?.licence).toBe('flux-1-dev-non-commercial-license');
    expect(licenceClass(meta!.licence)).toBe('non-commercial');
    expect(meta?.downloadsAllTime).toBe(9000000);
    expect(meta?.gated).toBe(true);
  });
});
describe('hf api url', () => {
  it('requests downloadsAllTime via expand and encodes segments', async () => {
    const { hfApiUrl } = await import('./lib');
    const u = hfApiUrl('Qwen/Qwen2.5-7B-Instruct');
    expect(u).toContain('/api/models/Qwen/Qwen2.5-7B-Instruct?');
    expect(u).toContain('expand[]=downloadsAllTime');
    expect(u).toContain('expand[]=cardData');
  });
});

describe('advance pass: licence classes are not inverses of each other', () => {
  it('GPL/MPL/CC-BY-SA are copyleft, never non-commercial or proprietary', () => {
    for (const l of ['gpl-3.0', 'agpl-3.0', 'lgpl-2.1', 'mpl-2.0', 'cc-by-sa-4.0', 'epl-2.0'])
      expect(licenceClass(l), l).toBe('copyleft');
    for (const l of ['cc-by-nc-4.0', 'cc-by-nc-sa-4.0', 'flux-1-dev-non-commercial-license', 'research-only'])
      expect(licenceClass(l), l).toBe('non-commercial');
    for (const l of ['proprietary', 'llama3.1', 'gemma', 'commercial'])
      expect(licenceClass(l), l).toBe('proprietary');
    for (const l of ['apache-2.0', 'mit', 'bsd-3-clause', 'cc-by-4.0', 'cc0-1.0'])
      expect(licenceClass(l), l).toBe('permissive');
    expect(licenceClass('cc-by-nd-4.0')).toBe('restrictive');
    // copyleft lint says commercial use is generally allowed, not banned
    const e = m({ owner: 'T', purpose: 'search', licence: 'gpl-3.0', version: '1',
      reviewDate: '2027-06-01', deployment: 'api' });
    const flags = lintModel(e, [e], '2026-12-26');
    expect(flags.map(f => f.rule)).toContain('licence-copyleft');
    expect(flags.map(f => f.rule)).not.toContain('licence-non-commercial');
    expect(flags.find(f => f.rule === 'licence-copyleft')!.message).toContain('commercial use is generally allowed');
  });
  it('unknown licence never passes', () => {
    for (const l of ['', 'unknown', 'other', 'some-custom-terms']) {
      const e = m({ owner: 'T', purpose: 'x', licence: l, version: '1', reviewDate: '2027-06-01', deployment: 'api' });
      expect(lintModel(e, [e], '2026-12-26').map(f => f.rule), l).toContain('licence-unknown');
    }
  });
});
describe('advance pass: OpenRouter live catalogue', () => {
  it('parses pricing per 1M, expiration, source+checked-at; junk = empty/unknown', async () => {
    const { parseOpenRouterModels, entryFromOpenRouter, searchOpenRouter, formatPricePer1M } = await import('./lib');
    const models = parseOpenRouterModels({ data: [
      { id: 'openai/gpt-4o', name: 'OpenAI: GPT-4o', context_length: 128000,
        pricing: { prompt: '0.0000025', completion: '0.00001' }, expiration_date: null, hugging_face_id: null },
      { id: 'vendor/old-model', name: 'Old', pricing: { prompt: '0', completion: 'junk' },
        expiration_date: '2027-03-01T00:00:00Z' },
      { id: 'no-slash' }, null, { name: 'x' },
    ] }, '2027-01-01T00:00:00Z');
    expect(models).toHaveLength(2);
    expect(models[0]).toMatchObject({ pricePromptPer1M: 2.5, priceCompletionPer1M: 10,
      source: 'OpenRouter', checkedAt: '2027-01-01T00:00:00Z', provider: 'openai' });
    expect(models[1].pricePromptPer1M).toBe(0);            // genuinely free
    expect(models[1].priceCompletionPer1M).toBeNull();     // junk = unknown, not 0
    expect(models[1].expirationDate).toBe('2027-03-01');
    expect(formatPricePer1M(null)).toBe('unknown');
    expect(parseOpenRouterModels(null)).toEqual([]);
    expect(parseOpenRouterModels({ error: 'down' })).toEqual([]);
    expect(searchOpenRouter(models, 'GPT')).toHaveLength(1);
    const e = entryFromOpenRouter(models[1]);
    expect(e).toMatchObject({ providerModelId: 'vendor/old-model', deployment: 'api',
      licence: 'unknown', deprecationDate: '2027-03-01', priceSource: 'OpenRouter' });
    // unknown licence on a provider card is flagged, never a pass
    expect(lintModel(e, [e], '2027-01-01').map(f => f.rule))
      .toEqual(expect.arrayContaining(['licence-unknown', 'deprecation-soon']));
  });
});
describe('advance pass: deprecation/EOL warnings', () => {
  const base = { owner: 'T', purpose: 'x', licence: 'mit', version: '1', reviewDate: '2027-12-01', deployment: 'api' as const };
  it('approaching, past, invalid, and far-off dates', () => {
    const rules = (d: string) => lintModel(m({ ...base, deprecationDate: d }), [m({})], '2027-01-01').map(f => f.rule);
    expect(rules('2027-02-15')).toContain('deprecation-soon');
    expect(rules('2026-12-01')).toContain('deprecation-passed');
    expect(rules('next year')).toContain('deprecation-date-invalid');
    expect(rules('2028-06-01')).not.toContain('deprecation-soon');
    expect(rules('')).toEqual([]);
  });
});
describe('advance pass: live re-check diff + failure honesty', () => {
  it('diff shows licence/gated/downloads/price changes; unknowns claim nothing', async () => {
    const { diffLiveCheck, applyLiveCheck, markCheckFailed } = await import('./lib');
    const e = m({ hfId: 'org/model', licence: 'mit', gated: false, downloads: 100,
      pricePromptPer1M: 2.5, deprecationDate: '' });
    const diff = diffLiveCheck(e, { licence: 'apache-2.0', gated: true, downloads: 250,
      pricePromptPer1M: 3, deprecationDate: '2027-05-01', likes: null });
    expect(diff.join(' ')).toContain('licence: mit → apache-2.0');
    expect(diff.join(' ')).toContain('gated: no → yes');
    expect(diff.join(' ')).toContain('downloads (30d): 100 → 250');
    expect(diff.join(' ')).toContain('prompt price');
    expect(diff.join(' ')).not.toContain('likes');
    const { entry } = applyLiveCheck(e, { licence: 'unknown', downloads: null, source: 'Hugging Face' }, '2027-01-02T00:00:00Z');
    expect(entry.licence).toBe('mit');        // unknown never overwrites a known fact
    expect(entry.downloads).toBe(100);
    expect(entry.liveCheckedAt).toBe('2027-01-02T00:00:00Z');
    expect(entry.checkDiff).toEqual([]);
    const changed = applyLiveCheck(e, { licence: 'gpl-3.0', source: 'Hugging Face' }).entry;
    expect(lintModel(changed, [changed], '2027-01-01').map(f => f.rule)).toContain('upstream-changed');
    const failed = markCheckFailed(e, 'offline');
    expect(failed.licence).toBe('mit'); expect(failed.downloads).toBe(100);
    expect(failed.liveCheckError).toBe('offline');
  });
});
describe('advance pass: samples, dedupe, totals, backup, hostile export', () => {
  it('first real entry auto-clears samples; re-import dedupes; totals exclude samples', async () => {
    const { mergeEntries, registerStats } = await import('./lib');
    const real = m({ id: 'MDL-001', name: 'Real', hfId: 'org/real', owner: 'T', licence: 'mit',
      version: '1', reviewDate: '2027-06-01', deployment: 'api', purpose: 'x' });
    const r1 = mergeEntries(samples('2027-01-01'), [real]);
    expect(r1.samplesCleared).toBe(8); expect(r1.items).toHaveLength(1);
    const r2 = mergeEntries(r1.items, [real, { ...real, id: 'MDL-999' }]); // re-import same file
    expect(r2.added).toBe(0); expect(r2.skipped).toBe(2); expect(r2.items).toHaveLength(1);
    const stats = registerStats([...samples('2027-01-01'), real], '2027-01-01');
    expect(stats.catalogued).toBe(1); expect(stats.samples).toBe(8);
    expect(stats.unowned).toBe(0); // sample unowned card not in totals
  });
  it('backup round-trips real entries, drops samples/secrets/unsafe links; old format restores', async () => {
    const { makeBackup, parseBackup, safeUrl, redactSecrets } = await import('./lib');
    const real = m({ id: 'MDL-001', name: 'Real', provider: 'P', licence: 'mpl-2.0',
      deprecationDate: '2027-09-01', providerModelId: 'vendor/model', pricePromptPer1M: 1.25,
      priceSource: 'OpenRouter', priceCheckedAt: '2027-01-01T00:00:00Z',
      sourceUrl: 'javascript:alert(1)', notes: 'key sk-or-v1-abcdefgh12345678 and hf_abcdefgh12345678' });
    const backup = makeBackup([real, ...samples('2027-01-01')]);
    expect(backup).not.toContain('SAMPLE scenario');
    expect(backup).not.toContain('sk-or-v1-');
    expect(backup).not.toContain('hf_abcdefgh');
    expect(backup).not.toContain('javascript:');
    const restored = parseBackup(backup);
    expect(restored).toHaveLength(1);
    expect(restored[0]).toMatchObject({ name: 'Real', licence: 'mpl-2.0',
      deprecationDate: '2027-09-01', providerModelId: 'vendor/model', pricePromptPer1M: 1.25 });
    expect(parseBackup(JSON.stringify([real, real]))).toHaveLength(1); // old array + dedupe
    expect(safeUrl('https://example.com/x')).toBe('https://example.com/x');
    expect(safeUrl('data:text/html;base64,x')).toBe('');
    expect(redactSecrets('api_key=supersecretvalue')).toBe('api_key=[redacted]');
    const csv = toCsv([m({ name: 'X', sourceUrl: 'javascript:alert(1)', notes: 'Bearer abcdefgh12345678' })]);
    expect(csv).not.toContain('javascript:'); expect(csv).not.toContain('abcdefgh12345678');
  });
  it('CSV round-trips new advance fields', () => {
    const e = m({ name: 'Priced', licence: 'gpl-3.0', deprecationDate: '2027-09-01', gated: true,
      providerModelId: 'vendor/model', pricePromptPer1M: 2.5, priceCompletionPer1M: 10,
      priceSource: 'OpenRouter', priceCheckedAt: '2027-01-01T00:00:00Z' });
    const back = entryFromRow(parseCsv(toCsv([e]))[0]);
    expect(back).toMatchObject({ licence: 'gpl-3.0', deprecationDate: '2027-09-01', gated: true,
      providerModelId: 'vendor/model', pricePromptPer1M: 2.5, priceCompletionPer1M: 10,
      priceSource: 'OpenRouter' });
    expect(normalizeEntry({ name: 'X', sourceUrl: 'javascript:alert(1)' })?.sourceUrl).toBe('');
  });
});
