import { describe, it, expect } from 'vitest';
import { blankEntry, daysUntil, entryFromRow, isValidHfId, licenceClass, lintModel,
  nextId, parseCsv, parseHfModel, parseIdList, reviewAgenda, riskTier, samples, toCsv } from './lib';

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
  it('samples are labelled and lint catches S1/S3', () => {
    const s = samples('2026-12-24');
    expect(s.every(x => x.sample)).toBe(true);
    expect(lintModel(s[0], s, '2026-12-24').length).toBeGreaterThan(3);
    expect(lintModel(s[1], s, '2026-12-24')).toEqual([]);
    expect(nextId(s)).toBe('MDL-004');
  });
});
