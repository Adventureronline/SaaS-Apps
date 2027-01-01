import { describe, expect, it } from 'vitest';
import { addFlag, ageBuckets, assess, cleanupPlan, diffFlags, exportBackup, importBackup,
  mergeImport, metrics, ownerChase, parseDate, parseImport, sampleState, type Flag } from './lib';

const NOW = new Date('2027-01-01T12:00:00Z');
const ago = (d: number) => new Date(NOW.getTime() - d * 86400000).toISOString();
const mk = (p: Partial<Flag> = {}): Flag => ({
  id: 'x', key: 'flag-a', name: 'Flag A', kind: 'temporary', createdAt: ago(420),
  lastEvaluatedAt: ago(300), lastModifiedAt: ago(300), expiryAt: null, owner: '',
  tags: [], archived: false, description: '', source: 'test', checkedAt: NOW.toISOString(),
  checklist: { removeCode: false, removeConfig: false, verify: false }, ...p,
});

describe('scoring verdict integrity', () => {
  it('old idle ownerless temporary is cleanup-ready with transparent deductions', () => {
    const a = assess(mk(), NOW);
    expect(a.category).toBe('cleanup-ready');
    expect(a.score).toBe(35 + 40 + 15 + 10);
    expect(a.deductions.length).toBe(4);
  });
  it('permanent inverse: ancient idle permanent is never stale', () => {
    const a = assess(mk({ kind: 'permanent', createdAt: ago(2000), lastEvaluatedAt: ago(1000) }), NOW);
    expect(a.category).toBe('keep'); expect(a.score).toBe(0);
  });
  it('unknown last-evaluated is never safe-to-delete', () => {
    const a = assess(mk({ lastEvaluatedAt: null }), NOW);
    expect(a.category).toBe('unknown'); expect(a.score).toBeNull();
  });
  it('unknown kind / missing created / future dates are unknown', () => {
    expect(assess(mk({ kind: 'unknown' }), NOW).category).toBe('unknown');
    expect(assess(mk({ createdAt: null }), NOW).category).toBe('unknown');
    expect(assess(mk({ lastEvaluatedAt: ago(-30) }), NOW).category).toBe('unknown');
  });
  it('archived excluded even if ancient', () => {
    const a = assess(mk({ archived: true }), NOW);
    expect(a.category).toBe('archived'); expect(a.score).toBeNull();
  });
  it('recently evaluated caps at review despite high score', () => {
    const a = assess(mk({ lastEvaluatedAt: ago(10), expiryAt: ago(5) }), NOW);
    expect(a.category).toBe('review');
  });
  it('fresh owned flag with expiry is keep', () => {
    const a = assess(mk({ createdAt: ago(10), lastEvaluatedAt: ago(1), owner: 'priya', expiryAt: ago(-30) }), NOW);
    expect(a.category).toBe('keep'); expect(a.score).toBe(0);
  });
});

describe('import shapes', () => {
  it('LaunchDarkly-ish JSON: epoch ms, kind, maintainer object', () => {
    const r = parseImport(JSON.stringify({ items: [{ key: 'ld-flag', name: 'LD', kind: 'temporary',
      creationDate: NOW.getTime() - 400 * 86400000, lastEvaluated: ago(200),
      maintainer: { email: 'a@b.c' }, tags: ['checkout'], archived: false }] }));
    expect(r.flags).toHaveLength(1);
    expect(r.flags[0].owner).toBe('a@b.c');
    expect(assess(r.flags[0], NOW).category).toBe('cleanup-ready');
  });
  it('Unleash-ish features: type permanent, lastSeenAt, archivedAt', () => {
    const r = parseImport(JSON.stringify({ features: [
      { name: 'kill', type: 'kill-switch', createdAt: ago(900), lastSeenAt: ago(500) },
      { name: 'gone', type: 'release', createdAt: ago(900), lastSeenAt: ago(500), archivedAt: ago(10) }] }));
    expect(r.flags[0].kind).toBe('permanent');
    expect(assess(r.flags[0], NOW).category).toBe('keep');
    expect(r.flags[1].archived).toBe(true);
  });
  it('Flagsmith-ish + CSV with bad rows counted', () => {
    const csv = 'key,kind,created_at,last_evaluated,owner\n'
      + `a,temporary,${ago(400)},${ago(300)},\n`
      + ',temporary,2026-01-01,2026-01-02,x\n'
      + `b,permanent,${ago(400)},${ago(300)},ops\n`;
    const r = parseImport(csv);
    expect(r.flags).toHaveLength(2); expect(r.skipped).toBe(1);
    expect(r.reasons[0]).toMatch(/missing/);
  });
  it('secret fields dropped, secret values redacted, secret key refused', () => {
    const r = parseImport(JSON.stringify([
      { key: 'ok', kind: 'temporary', createdAt: ago(10), lastEvaluatedAt: ago(1),
        sdk_key: 'sdk-123456789', owner: 'bob api_key=supersecretvalue', description: 'token sk-abcdefgh12345678' },
      { key: 'sk-abcdefgh12345678', kind: 'temporary' },
    ]));
    expect(r.flags).toHaveLength(1); expect(r.skipped).toBe(1); expect(r.redacted).toBeGreaterThanOrEqual(3);
    const blob = JSON.stringify(r.flags);
    expect(blob).not.toContain('supersecretvalue'); expect(blob).not.toContain('sk-abcdefgh');
  });
  it('duplicate keys dedupe keeping newer; impossible dates unknown', () => {
    const r = parseImport(JSON.stringify([
      { key: 'dup', kind: 'temporary', createdAt: '2027-02-31', lastModifiedAt: ago(10) },
      { key: 'DUP', kind: 'temporary', createdAt: ago(100), lastEvaluatedAt: ago(90), lastModifiedAt: ago(1) },
    ]));
    expect(r.flags).toHaveLength(1); expect(r.duplicates).toBe(1);
    expect(r.flags[0].createdAt).toBe(ago(100));
    expect(parseDate('2027-02-31')).toBeNull();
    expect(parseDate('2027-01-01T00:30:00+05:30')).not.toBeNull();
  });
});

describe('merge, diff, sample', () => {
  it('sample excluded from metrics/exports and purged on first real import/add', () => {
    const s = sampleState(NOW);
    expect(metrics(s, NOW)).toBeNull();
    expect(cleanupPlan(s, NOW)).not.toContain('SAMPLE-old-checkout');
    expect(exportBackup(s)).not.toContain('SAMPLE');
    const imp = parseImport(JSON.stringify([{ key: 'real', kind: 'temporary', createdAt: ago(5), lastEvaluatedAt: ago(1) }]));
    const merged = mergeImport(s, imp.flags);
    expect(merged.state.flags.every(f => !f.sample)).toBe(true);
    expect(addFlag(s, mk()).flags.every(f => !f.sample)).toBe(true);
  });
  it('re-import diff new/removed/changed; partial keeps removed, full snapshot drops', () => {
    const cur = { flags: [mk({ key: 'a' }), mk({ key: 'b' }), mk({ key: 'c', owner: 'x' })] };
    const inc = [mk({ key: 'a' }), mk({ key: 'c', owner: 'y' }), mk({ key: 'd' })];
    const d = diffFlags(cur.flags, inc);
    expect(d.added).toEqual(['d']); expect(d.removed).toEqual(['b']); expect(d.changed).toEqual(['c']);
    expect(mergeImport(cur, inc).state.flags.map(f => f.key).sort()).toEqual(['a', 'b', 'c', 'd']);
    expect(mergeImport(cur, inc, true).state.flags.map(f => f.key).sort()).toEqual(['a', 'c', 'd']);
  });
  it('checklist preserved across re-import; backup round-trip strips secrets', () => {
    const cur = { flags: [mk({ key: 'a', checklist: { removeCode: true, removeConfig: false, verify: false } })] };
    const merged = mergeImport(cur, [mk({ key: 'a', owner: 'new' })]);
    expect(merged.state.flags[0].checklist.removeCode).toBe(true);
    const restored = importBackup(exportBackup(cur));
    expect(restored?.flags[0].checklist.removeCode).toBe(true);
    const hostile = importBackup(JSON.stringify({ flags: [{ key: 'z', kind: 'temporary',
      owner: 'x sk-abcdefgh12345678', api_key: 'nope' }] }));
    expect(JSON.stringify(hostile)).not.toContain('sk-abcdefgh');
  });
  it('age buckets + owner chase ownerless first; plan escaped', () => {
    const s = { flags: [mk({ key: 'old|pipe', owner: '' }), mk({ key: 'mid', owner: 'sam', createdAt: ago(160), lastEvaluatedAt: ago(100) }),
      mk({ key: 'arch', archived: true })] };
    expect(ageBuckets(s, NOW)['365d+']).toBe(1);
    expect(ownerChase(s, NOW)[0].owner).toBe('(ownerless)');
    expect(cleanupPlan(s, NOW)).toContain('old\\|pipe');
  });
});
