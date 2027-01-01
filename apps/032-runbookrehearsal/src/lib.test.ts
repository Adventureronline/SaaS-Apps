import { describe, it, expect } from 'vitest';
import {
  parseImport, parseDuration, validateDeps, gaps, drillScore, compareDrills, schedule,
  sampleState, mergeImport, purgeSample, exportBackup, importBackup, exportDrillReport,
  safeLink, type Runbook, type Drill,
} from './lib';

const rb = (steps: Runbook['steps'], extra: Partial<Runbook> = {}): Runbook => ({
  id: 'r1', title: 'Failover', service: 'api', rtoMinutes: 60, cadenceDays: 90,
  lastDrilledAt: null, steps, source: 'test', checkedAt: '2027-01-01', ...extra,
});
const step = (id: string, title: string, extra: Partial<Runbook['steps'][0]> = {}) => ({
  id, title, owner: 'Ops', expectedMinutes: 10, dependsOn: [], verification: 'check', rollback: 'undo', ...extra,
});
const drill = (results: Drill['results'], extra: Partial<Drill> = {}): Drill => ({
  id: 'd1', runbookId: 'r1', startedAt: '2027-01-01', finishedAt: '2027-01-01',
  results, source: 'test', checkedAt: '2027-01-01', ...extra,
});

describe('parseDuration', () => {
  it('parses minutes/hours, unknown stays null', () => {
    expect(parseDuration('45')).toBe(45);
    expect(parseDuration('1h30m')).toBe(90);
    expect(parseDuration('2 hours')).toBe(120);
    expect(parseDuration('')).toBeNull();
    expect(parseDuration('soon')).toBeNull();
    expect(parseDuration(-5)).toBeNull();
  });
});

describe('import', () => {
  it('markdown headings + metadata', () => {
    const md = `# DB failover\nRTO: 1h\nService: orders\n\n## Step 1: Declare incident\n- Owner: Lead\n- Expected: 5m\n- Verify: channel up\n- Rollback: stand down\n\n## Fail over DB\n- Owner: DBA\n- Expected: 30m\n- Depends on: Declare incident\n`;
    const r = parseImport(md);
    expect(r.format).toBe('markdown');
    expect(r.runbooks[0].title).toBe('DB failover');
    expect(r.runbooks[0].rtoMinutes).toBe(60);
    expect(r.runbooks[0].steps).toHaveLength(2);
    expect(r.runbooks[0].steps[1].dependsOn).toEqual([r.runbooks[0].steps[0].id]);
    expect(r.runbooks[0].steps[0].owner).toBe('Lead');
  });
  it('csv with aliases, dedupe, bad rows counted', () => {
    const csv = 'runbook,step,owner,expected,verify,rollback\nFailover,Declare,Lead,5,channel,stand down\nFailover,Declare,Lead,5,channel,stand down\nFailover,,X,5,,\nFailover,"Fail over, DB",DBA,30m,writes,back\n';
    const r = parseImport(csv);
    expect(r.format).toBe('csv');
    expect(r.runbooks[0].steps.map(s => s.title)).toEqual(['Declare', 'Fail over, DB']);
    expect(r.skipped).toBe(2);
  });
  it('json strips secret fields and values', () => {
    const r = parseImport(JSON.stringify({ title: 'X', api_key: 'sk-1234567890abcdef', steps: [{ title: 'A sk-1234567890abcdef', owner: 'o' }] }));
    expect(JSON.stringify(r)).not.toContain('sk-1234567890abcdef');
  });
  it('invalid json counted, not crash', () => {
    expect(parseImport('{nope').runbooks).toEqual([]);
  });
});

describe('dependencies', () => {
  it('missing, self, cycle flagged; order null on cycle', () => {
    const r = rb([step('a', 'A', { dependsOn: ['b'] }), step('b', 'B', { dependsOn: ['a', 'ghost'] }), step('c', 'C', { dependsOn: ['c'] })]);
    const d = validateDeps(r);
    expect(d.missing).toEqual([{ step: 'B', dep: 'ghost' }]);
    expect(d.selfDeps).toEqual(['C']);
    expect(d.cycles.length).toBeGreaterThan(0);
    expect(d.order).toBeNull();
  });
  it('valid chain orders deps first', () => {
    const r = rb([step('b', 'B', { dependsOn: ['a'] }), step('a', 'A')]);
    expect(validateDeps(r).order).toEqual(['a', 'b']);
  });
});

describe('gaps/readiness', () => {
  it('empty runbook readiness unknown, never 0', () => {
    expect(gaps(rb([])).readiness).toBeNull();
  });
  it('deductions listed, expected total unknown if any unknown', () => {
    const r = rb([step('a', 'A', { owner: '', verification: '', expectedMinutes: null }), step('b', 'B')]);
    const g = gaps(r);
    expect(g.noOwner).toEqual(['A']);
    expect(g.expectedTotal).toBeNull();
    expect(g.readiness).toBeLessThan(100);
    expect(g.deductions.join(' ')).toContain('without owner');
  });
  it('complete runbook scores 100', () => {
    expect(gaps(rb([step('a', 'A')])).readiness).toBe(100);
  });
});

describe('drill scoring', () => {
  const r = rb([step('a', 'A'), step('b', 'B')]);
  it('not drilled = unknown pass rate and RTO', () => {
    const sc = drillScore(r, drill({}));
    expect(sc.passRate).toBeNull();
    expect(sc.rto).toBe('unknown');
    expect(sc.verdict).toContain('unknown');
  });
  it('pass within RTO; inverse: over RTO exceeded', () => {
    const ok = drillScore(r, drill({ a: { status: 'pass', actualMinutes: 20, notes: '' }, b: { status: 'pass', actualMinutes: 20, notes: '' } }));
    expect(ok.rto).toBe('met'); expect(ok.passRate).toBe(100);
    const over = drillScore(r, drill({ a: { status: 'pass', actualMinutes: 50, notes: '' }, b: { status: 'pass', actualMinutes: 20, notes: '' } }));
    expect(over.rto).toBe('exceeded');
  });
  it('unknown actual never counts as 0 / met', () => {
    const sc = drillScore(r, drill({ a: { status: 'pass', actualMinutes: null, notes: '' }, b: { status: 'pass', actualMinutes: 1, notes: '' } }));
    expect(sc.actualTotal).toBeNull();
    expect(sc.rto).toBe('unknown');
  });
  it('blocked/fail verdict gaps; skip excluded from pass rate', () => {
    const sc = drillScore(r, drill({ a: { status: 'pass', actualMinutes: 5, notes: '' }, b: { status: 'skip', actualMinutes: null, notes: '' } }));
    expect(sc.passRate).toBe(100);
    const bad = drillScore(r, drill({ a: { status: 'blocked', actualMinutes: null, notes: '' }, b: { status: 'pass', actualMinutes: 5, notes: '' } }));
    expect(bad.verdict).toContain('Gaps');
    expect(bad.passRate).toBe(50);
  });
  it('compare improved/regressed + duration delta', () => {
    const a = drill({ a: { status: 'fail', actualMinutes: 30, notes: '' }, b: { status: 'pass', actualMinutes: 30, notes: '' } });
    const b = drill({ a: { status: 'pass', actualMinutes: 10, notes: '' }, b: { status: 'blocked', actualMinutes: null, notes: '' } }, { id: 'd2' });
    const c = compareDrills(r, a, b);
    expect(c.improved).toEqual(['A']);
    expect(c.regressed).toEqual(['B']);
    expect(c.durationDelta).toBeNull(); // b incomplete -> unknown
  });
});

describe('schedule', () => {
  it('overdue, never-drilled, unknown cadence', () => {
    const now = new Date('2027-01-01T00:00:00Z');
    expect(schedule(rb([], { lastDrilledAt: '2026-09-01' }), [], now).status).toBe('overdue');
    expect(schedule(rb([]), [], now).status).toBe('never-drilled');
    expect(schedule(rb([], { lastDrilledAt: '2026-12-01', cadenceDays: null }), [], now).status).toBe('unknown');
    expect(schedule(rb([], { lastDrilledAt: '2026-12-20' }), [], now).status).toBe('ok');
  });
  it('sample drill never counts as drilled', () => {
    const s = sampleState(new Date('2027-01-01T00:00:00Z'));
    const real = { ...s.runbooks[0], sample: false, lastDrilledAt: null };
    expect(schedule(real, s.drills, new Date('2027-01-01T00:00:00Z')).status).toBe('never-drilled');
  });
});

describe('sample + merge + backup', () => {
  it('sample labelled, overdue schedule, purged on import', () => {
    const s = sampleState(new Date('2027-01-01T00:00:00Z'));
    expect(s.runbooks[0].sample).toBe(true);
    expect(s.runbooks[0].title).toContain('SAMPLE');
    const imported = parseImport('# Real\n## Step one\n- Owner: Ops\n').runbooks;
    const merged = mergeImport(s, imported);
    expect(merged.runbooks.some(r => r.sample)).toBe(false);
    expect(merged.drills).toEqual([]);
    expect(purgeSample(s).runbooks).toEqual([]);
  });
  it('re-import same title upserts, no duplicate', () => {
    const s = mergeImport({ runbooks: [], drills: [] }, parseImport('# Real\n## A\n').runbooks);
    const s2 = mergeImport(s, parseImport('# Real\n## A\n## B\n').runbooks);
    expect(s2.runbooks).toHaveLength(1);
    expect(s2.runbooks[0].steps).toHaveLength(2);
  });
  it('backup round-trip; secrets stripped', () => {
    const s = sampleState();
    (s.runbooks[0] as any).api_key = 'sk-1234567890abcdef';
    const text = exportBackup(s);
    expect(text).not.toContain('sk-1234567890abcdef');
    const back = importBackup(text);
    expect(back.runbooks[0].steps).toHaveLength(4);
    expect(back.drills[0].results.s3.status).toBe('blocked');
    expect(() => importBackup('{"x":1}')).toThrow();
  });
});

describe('export safety', () => {
  it('report escapes markdown, redacts secrets, labels sample', () => {
    const s = sampleState();
    s.drills[0].results.s1.notes = 'token sk-1234567890abcdef | pipe [x](javascript:alert(1))';
    const md = exportDrillReport(s.runbooks[0], s.drills[0]);
    expect(md).toContain('(SAMPLE)');
    expect(md).not.toContain('sk-1234567890abcdef');
    expect(md).toContain('\\|');
  });
  it('safeLink only http/https', () => {
    expect(safeLink('https://example.com/x')).toContain('https://');
    expect(safeLink('javascript:alert(1)')).toBeNull();
    expect(safeLink('data:text/html,x')).toBeNull();
  });
});
