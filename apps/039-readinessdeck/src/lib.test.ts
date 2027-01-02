import { describe, expect, it } from 'vitest';
import { assess, compareReleases, exportBackup, freezeIcs, goNoGoBrief, importBackup,
  itemState, mergeImport, metrics, parseImport, sampleState, signoff, templateItems,
  type Item, type Release } from './lib';

const NOW = new Date('2027-01-02T10:00:00Z');
const mkItem = (p: Partial<Item>): Item => ({ id: 'i1', key: 'k', title: 'Check',
  critical: true, status: 'unknown', owner: 'o', evidenceUrl: '', evidenceAt: null,
  evidenceExpiresAt: null, dueAt: null, waiverReason: '', waiverApprover: '', notes: '',
  source: 'test', checkedAt: NOW.toISOString(), ...p });
const mkRel = (items: Item[], p: Partial<Release> = {}): Release => ({ id: 'r1', name: 'App', version: 'v1',
  owner: 'rm', freezeAt: null, targetAt: null, items, signoffs: [], source: 'test',
  checkedAt: NOW.toISOString(), ...p });
const allPass = (): Item[] => templateItems().map(i => ({ ...i, status: 'pass', owner: 'o' }));

describe('verdict', () => {
  it('all pass = GO 100%', () => {
    const a = assess(mkRel(allPass()), NOW);
    expect(a.verdict).toBe('GO'); expect(a.readiness).toBe(100);
  });
  it('critical fail = NO-GO', () => {
    const items = allPass(); items[0].status = 'fail';
    const a = assess(mkRel(items), NOW);
    expect(a.verdict).toBe('NO-GO'); expect(a.blockers.join()).toContain('critical');
  });
  it('unknown never ready, honest denominator 7/8=88', () => {
    const items = allPass(); items[1].status = 'unknown';
    const a = assess(mkRel(items), NOW);
    expect(a.verdict).toBe('INSUFFICIENT EVIDENCE'); expect(a.readiness).toBe(88);
  });
  it('empty checklist readiness unknown never GO', () => {
    const a = assess(mkRel([]), NOW);
    expect(a.readiness).toBeNull(); expect(a.verdict).toBe('INSUFFICIENT EVIDENCE');
  });
  it('waived with reason+approver inverse counts ready', () => {
    const items = allPass();
    items[2] = { ...items[2], status: 'waived', waiverReason: 'flag-off rollback', waiverApprover: 'rm' };
    const a = assess(mkRel(items), NOW);
    expect(a.verdict).toBe('GO'); expect(a.warnings.join()).toContain('waived by rm');
  });
  it('waiver without reason or approver invalid', () => {
    for (const p of [{ waiverReason: '', waiverApprover: 'rm' }, { waiverReason: 'x', waiverApprover: '' }]) {
      const items = allPass(); items[2] = { ...items[2], status: 'waived', ...p };
      expect(assess(mkRel(items), NOW).verdict).toBe('INSUFFICIENT EVIDENCE');
      expect(itemState(items[2], NOW).state).toBe('invalid-waiver');
    }
  });
  it('expired evidence pass stops counting', () => {
    const items = allPass();
    items[0] = { ...items[0], evidenceAt: '2026-12-01T00:00:00Z', evidenceExpiresAt: '2027-01-01T00:00:00Z' };
    const a = assess(mkRel(items), NOW);
    expect(a.verdict).toBe('INSUFFICIENT EVIDENCE');
    expect(a.blockers.join()).toContain('evidence expired');
  });
  it('future evidence unknown', () => {
    expect(itemState(mkItem({ status: 'pass', evidenceAt: '2027-02-01T00:00:00Z' }), NOW).state).toBe('unknown');
  });
});

describe('import', () => {
  it('CSV grouped, aliases, bad rows counted', () => {
    const r = parseImport('release,version,check,critical,status,owner,evidence\n'
      + 'Checkout,v2,Tests,yes,pass,priya,https://ci.example/1\n'
      + 'Checkout,v2,Docs,no,waived,docs,\nCheckout,v2,,yes,pass,x,\n');
    expect(r.releases).toHaveLength(1); expect(r.releases[0].items).toHaveLength(2);
    expect(r.skipped).toBe(1); expect(r.releases[0].items[0].critical).toBe(true);
  });
  it('nested JSON, unsafe evidence refused, secrets redacted', () => {
    const r = parseImport(JSON.stringify({ releases: [{ name: 'API', version: 'v3', items: [
      { title: 'Tests', status: 'passed', critical: true, evidence: 'javascript:alert(1)', api_key: 'sk-1234567890' },
      { title: 'Rollback', status: 'waived', waiver_reason: 'flag', approver: 'rm' }] }] }));
    expect(r.releases[0].items[0].evidenceUrl).toBe('');
    expect(JSON.stringify(r.releases)).not.toContain('sk-1234567890');
    expect(assess(r.releases[0], NOW).verdict).toBe('GO');
  });
  it('dedupe + merge preserves signoffs', () => {
    const a = parseImport('release,check,status\nApp,Tests,pass\nApp,Tests,fail\n');
    expect(a.duplicates).toBe(1); expect(a.releases[0].items[0].status).toBe('fail');
    const state = { releases: [{ ...a.releases[0], signoffs: [signoff(a.releases[0], 'rm', 'RM', 'NO-GO', '', NOW)] }] };
    const merged = mergeImport(state, parseImport('release,check,status\nApp,Tests,pass\n').releases);
    expect(merged.updated).toBe(1);
    expect(merged.state.releases[0].items[0].status).toBe('pass');
    expect(merged.state.releases[0].signoffs).toHaveLength(1);
  });
  it('impossible dates null', () => {
    expect(parseImport('release,check,status,due\nApp,Tests,pass,2027-02-31\n').releases[0].items[0].dueAt).toBeNull();
  });
});

describe('sample/backup/export', () => {
  it('sample excluded, verdict NO-GO, not in backup', () => {
    const s = sampleState(NOW);
    expect(metrics(s, NOW)).toBeNull();
    expect(assess(s.releases[0], NOW).verdict).toBe('NO-GO');
    expect(exportBackup(s)).not.toContain('SAMPLE');
  });
  it('first real import purges sample', () => {
    const merged = mergeImport(sampleState(NOW), parseImport('release,check,status\nReal,Tests,pass\n').releases);
    expect(merged.state.releases.every(x => !x.sample)).toBe(true);
  });
  it('backup round-trip + hostile sanitized', () => {
    const restored = importBackup(exportBackup({ releases: [mkRel(allPass())] }))!;
    expect(restored.releases[0].items).toHaveLength(8);
    const hostile = importBackup(JSON.stringify({ releases: [
      { name: 'X', version: 'v1', sample: true, items: [] },
      { name: 'Y', version: 'v1', items: [{ title: 'Tests', status: 'pass', notes: 'sk-abcdefgh1234', evidenceUrl: 'https://user:pw@example.com' }] }] }))!;
    expect(hostile.releases).toHaveLength(1);
    expect(JSON.stringify(hostile)).not.toContain('sk-abcdefgh');
    expect(hostile.releases[0].items[0].evidenceUrl).toBe('');
  });
  it('brief escaped, signoff snapshot frozen', () => {
    const rel = mkRel([mkItem({ title: 'Tests | <b>', status: 'fail' })]);
    expect(goNoGoBrief(rel, NOW)).toContain('NO-GO');
    expect(goNoGoBrief(rel, NOW)).not.toContain('<b>');
    const so = signoff(rel, 'rm', 'RM', 'NO-GO', '', NOW);
    rel.items[0].status = 'pass';
    expect(so.verdict).toBe('NO-GO'); expect(so.blockers.length).toBe(1);
  });
  it('ics freeze, sample excluded', () => {
    const ics = freezeIcs({ releases: [mkRel(allPass(), { freezeAt: '2027-01-05T09:00:00Z' }), ...sampleState(NOW).releases] }, NOW);
    expect(ics).toContain('Code freeze: App v1'); expect(ics).not.toContain('SAMPLE');
    expect(ics).toContain('TRIGGER:-P1D');
  });
  it('compare delta + changes', () => {
    const items = allPass(); items[0].status = 'fail';
    const c = compareReleases(mkRel(allPass()), mkRel(items, { version: 'v2' }), NOW);
    expect(c.readinessDelta).toBe(-12);
    expect(c.changes.join()).toContain('pass → fail');
  });
});
