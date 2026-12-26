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
    expect(licenceClass('cc-by-nc-4.0')).toBe('restrictive');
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
    expect(rules(e)).toEqual(expect.arrayContaining(['high-risk-no-oversight', 'licence-restrictive']));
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
    expect(rules(4)).toContain('licence-restrictive');       // Llama community licence
    expect(rules(5)).toEqual(expect.arrayContaining(['review-overdue', 'stale-upstream']));
    expect(rules(6)).toEqual(expect.arrayContaining(['unapproved-sensitive-data', 'licence-restrictive'])); // proprietary API
    expect(rules(7)).toEqual(expect.arrayContaining(['high-risk-no-oversight', 'licence-restrictive']));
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
  it('licence: proprietary/llama restrictive, unrecognised unknown, cc-by permissive', () => {
    expect(licenceClass('proprietary')).toBe('restrictive');
    expect(licenceClass('llama3.1')).toBe('restrictive');
    expect(licenceClass('openrail++')).toBe('restrictive');
    expect(licenceClass('cc-by-4.0')).toBe('permissive');
    expect(licenceClass('cc-by-sa-4.0')).toBe('restrictive');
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
    const back = entryFromRow(parseCsv(toCsv([e]))[0]);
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
    expect(licenceClass(meta!.licence)).toBe('restrictive');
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
