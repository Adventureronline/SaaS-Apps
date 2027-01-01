import { describe, it, expect } from 'vitest';
import {
  parseImport, parseDuration, validateDeps, gaps, drillScore, compareDrills, schedule,
  sampleState, mergeImport, purgeSample, exportBackup, importBackup, exportDrillReport,
  exportEvidenceReport, safeLink, num, isCompletedDrill, makeSnapshot, syncActions,
  predictedRto, githubRawUrl, fetchRunbookText, diffRunbooks, sanitizeState, criticalPath,
  type Runbook, type Drill, type State,
} from './lib';

const rb = (steps: Runbook['steps'], extra: Partial<Runbook> = {}): Runbook => ({
  id: 'r1', title: 'Failover', service: 'api', rtoMinutes: 60, rpoMinutes: null, cadenceDays: 90,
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
  it('blocked/fail verdict gaps; skip blocks clean pass', () => {
    const sc = drillScore(r, drill({ a: { status: 'pass', actualMinutes: 5, notes: '' }, b: { status: 'skip', actualMinutes: null, notes: '' } }));
    expect(sc.passRate).toBe(50);
    expect(sc.verdict).toContain('Incomplete');
    expect(sc.rto).toBe('unknown');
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

describe('v0.2 verdict integrity', () => {
  it('1 pass + 9 skip is NOT passed/100%', () => {
    const steps = Array.from({ length: 10 }, (_, i) => step(`s${i}`, `S${i}`));
    const results: Drill['results'] = { s0: { status: 'pass', actualMinutes: 5, notes: '' } };
    for (let i = 1; i < 10; i++) results[`s${i}`] = { status: 'skip', actualMinutes: null, notes: '' };
    const sc = drillScore(rb(steps), drill(results, { wallClockMinutes: 5 }));
    expect(sc.passRate).toBe(10);
    expect(sc.verdict).toContain('Incomplete');
    expect(sc.verdict).not.toContain('passed');
    expect(sc.rto).toBe('unknown');
    expect(sc.complete).toBe(false);
  });
  it('wall-clock judges RTO even if step sum differs; saved on drill', () => {
    const r = rb([step('a', 'A'), step('b', 'B', { dependsOn: ['a'] })]);
    const d = drill({ a: { status: 'pass', actualMinutes: 10, notes: '' }, b: { status: 'pass', actualMinutes: 10, notes: '' } }, { wallClockMinutes: 75 });
    const sc = drillScore(r, d);
    expect(sc.actualTotal).toBe(20);
    expect(sc.rtoBasisMinutes).toBe(75);
    expect(sc.rto).toBe('exceeded');
  });
  it('RPO verdict beside RTO; blank = unknown', () => {
    const r = rb([step('a', 'A')], { rpoMinutes: 15 });
    const res = { a: { status: 'pass' as const, actualMinutes: 10, notes: '' } };
    expect(drillScore(r, drill(res, { rpoActualMinutes: 10 })).rpo).toBe('met');
    expect(drillScore(r, drill(res, { rpoActualMinutes: 40 })).rpo).toBe('exceeded');
    expect(drillScore(r, drill(res)).rpo).toBe('unknown');
    expect(drillScore(rb([step('a', 'A')]), drill(res, { rpoActualMinutes: 10 })).rpo).toBe('unknown');
  });
  it('empty/all-pending/all-skip finish never counts as completed', () => {
    const r = rb([step('a', 'A'), step('b', 'B')]);
    expect(isCompletedDrill(r, drill({}))).toBe(false);
    expect(isCompletedDrill(r, drill({ a: { status: 'skip', actualMinutes: null, notes: '' }, b: { status: 'skip', actualMinutes: null, notes: '' } }))).toBe(false);
    expect(isCompletedDrill(rb([]), drill({}))).toBe(false);
    expect(isCompletedDrill(r, drill({ a: { status: 'pass', actualMinutes: 1, notes: '' } }))).toBe(false); // pending remains
    expect(isCompletedDrill(r, drill({ a: { status: 'pass', actualMinutes: 1, notes: '' }, b: { status: 'skip', actualMinutes: null, notes: '' } }))).toBe(true);
    // schedule not reset by incomplete finish
    const s = schedule(r, [drill({}, { finishedAt: '2026-12-31' })], new Date(2027, 0, 1));
    expect(s.status).toBe('never-drilled');
  });
  it('snapshot: past verdict immune to later edits', () => {
    const r = rb([step('a', 'A', { expectedMinutes: 10 })]);
    const d = drill({ a: { status: 'pass', actualMinutes: 50, notes: '' } }, { snapshot: makeSnapshot(r) });
    const edited = { ...r, rtoMinutes: 1000, steps: [step('a', 'A renamed', { expectedMinutes: 1 })] };
    expect(drillScore(edited, d).rto).toBe('met'); // snapshot RTO 60, 50<=60
    expect(drillScore(edited, { ...d, snapshot: undefined }).rto).toBe('met');
    const edited2 = { ...r, rtoMinutes: 5 };
    expect(drillScore(edited2, d).rto).toBe('met'); // not exceeded under new RTO
  });
  it('num unknown -> null never 0', () => {
    expect(num('unknown')).toBeNull(); expect(num('')).toBeNull(); expect(num('TBD')).toBeNull();
    expect(num('abc123')).toBeNull(); expect(num(-1)).toBeNull(); expect(num('0')).toBe(0); expect(num('45')).toBe(45);
  });
  it('crash guards: stale compare id, bad finishedAt, garbage localStorage', () => {
    const r = rb([step('a', 'A')]);
    expect(compareDrills(r, undefined, drill({})).improved).toEqual([]);
    expect(drillScore(r, undefined).verdict).toContain('unknown');
    const s = sanitizeState({ runbooks: [{ id: 'x', title: 'X', steps: [{ id: 'a', title: 'A' }, null, { noTitle: 1 }] }],
      drills: [{ id: 'd', runbookId: 'x', finishedAt: '2027-02-31', results: { a: { status: 'bogus', actualMinutes: 'soon' } } }, null, 42] });
    expect(s!.runbooks[0].steps).toHaveLength(1);
    expect(s!.drills[0].finishedAt).toBeNull();
    expect(s!.drills[0].results.a.status).toBe('pending');
    expect(s!.drills[0].results.a.actualMinutes).toBeNull();
    expect(sanitizeState('garbage')).toBeNull();
    expect(sanitizeState({ runbooks: 'no' })).toBeNull();
  });
});

describe('v0.2 critical path + readiness', () => {
  it('parallel branches do not add; chain does; expected>RTO flagged', () => {
    const parallel = rb([step('a', 'A', { expectedMinutes: 50 }), step('b', 'B', { expectedMinutes: 50 })], { rtoMinutes: 60 });
    expect(criticalPath(parallel.steps, s => s.expectedMinutes).minutes).toBe(50);
    expect(gaps(parallel).rtoFeasible).toBe(true);
    const chain = rb([step('a', 'A', { expectedMinutes: 50 }), step('b', 'B', { expectedMinutes: 50, dependsOn: ['a'] })], { rtoMinutes: 60 });
    const g = gaps(chain);
    expect(g.expectedCritical).toBe(100);
    expect(g.rtoFeasible).toBe(false);
    expect(g.deductions.join(' ')).toContain('exceeds RTO');
    expect(g.readiness).toBeLessThan(100);
  });
  it('placeholders TBD/none are gaps; readiness never 100 with a gap', () => {
    const many = Array.from({ length: 100 }, (_, i) => step(`s${i}`, `S${i}`, i === 0 ? { owner: 'TBD' } : {}));
    const g = gaps(rb(many));
    expect(g.noOwner).toEqual(['S0']);
    expect(g.readiness).toBeLessThanOrEqual(99);
    expect(gaps(rb([step('a', 'A', { verification: 'none', rollback: 'N/A' })])).noVerification).toEqual(['A']);
  });
  it('predicted RTO from measured times', () => {
    const r = rb([step('a', 'A', { expectedMinutes: 10 }), step('b', 'B', { expectedMinutes: 10, dependsOn: ['a'] })]);
    const d = drill({ a: { status: 'pass', actualMinutes: 30, notes: '' }, b: { status: 'pass', actualMinutes: 20, notes: '' } });
    const p = predictedRto(r, [d]);
    expect(p.minutes).toBe(50); expect(p.measuredSteps).toBe(2);
    expect(predictedRto(rb([step('a', 'A', { expectedMinutes: null })]), []).minutes).toBeNull();
  });
});

describe('v0.2 import formats', () => {
  it('duration formats', () => {
    expect(parseDuration('30 seconds')).toBe(0.5);
    expect(parseDuration('1d')).toBe(1440);
    expect(parseDuration('1h30')).toBe(90);
    expect(parseDuration('01:30')).toBe(90);
    expect(parseDuration('01:30:00')).toBe(90);
    expect(parseDuration('PT1H30M')).toBe(90);
    expect(parseDuration('P1DT2H')).toBe(1560);
    expect(parseDuration('PT30S')).toBe(0.5);
    expect(parseDuration('unknown')).toBeNull();
  });
  it('markdown: frontmatter, bold meta, fence skip, body preserved', () => {
    const md = ['---', 'title: Region failover', 'rto: 1h', 'rpo: 15m', 'service: orders', '---',
      '## Declare incident', '- **Owner:** Lead', '- **Expected:** 5m', 'Open the bridge and page on-call.',
      '```bash', '## not a step', 'kubectl rollout undo deploy/api --token=sk-1234567890abcdef', '```',
      '## Fail over DB', '**Owner**: DBA', '- Depends on: Step 1', '- Verify: writes ok'].join('\n');
    const r = parseImport(md);
    expect(r.runbooks[0].title).toBe('Region failover');
    expect(r.runbooks[0].rtoMinutes).toBe(60);
    expect(r.runbooks[0].rpoMinutes).toBe(15);
    expect(r.runbooks[0].steps).toHaveLength(2);
    expect(r.runbooks[0].steps[0].owner).toBe('Lead');
    expect(r.runbooks[0].steps[0].body).toContain('kubectl rollout undo');
    expect(r.runbooks[0].steps[0].body).not.toContain('sk-1234567890abcdef');
    expect(r.runbooks[0].steps[1].dependsOn).toEqual([r.runbooks[0].steps[0].id]);
  });
  it('markdown table parsing', () => {
    const md = '# Failover\n\n| Step | Owner | Expected | Verify | Rollback |\n|---|---|---|---|---|\n| Declare | Lead | 5m | channel | stand down |\n| Fail over | DBA | 30m | writes | fail back |\n';
    const r = parseImport(md);
    expect(r.runbooks[0].steps.map(s => s.title)).toEqual(['Declare', 'Fail over']);
    expect(r.runbooks[0].steps[1].expectedMinutes).toBe(30);
  });
  it('json string steps, null counted, aliases', () => {
    const r = parseImport(JSON.stringify({ title: 'X', recovery_time_objective: '2h', recovery_point_objective: '30m',
      steps: ['Declare incident', null, { title: 'Fail over', duration_minutes: 30, success_criteria: 'writes ok' }] }));
    expect(r.runbooks[0].rtoMinutes).toBe(120);
    expect(r.runbooks[0].rpoMinutes).toBe(30);
    expect(r.runbooks[0].steps.map(s => s.title)).toEqual(['Declare incident', 'Fail over']);
    expect(r.runbooks[0].steps[1].verification).toBe('writes ok');
    expect(r.skipped).toBe(1);
    expect(r.skipReasons.join(' ')).toContain('null');
  });
  it('csv semicolon + tsv + quotes; secrets redacted', () => {
    const semi = 'runbook;step;owner;expected;verify;rollback\nFailover;"Fail over; DB";DBA;30m;writes;back\nFailover;Declare sk-1234567890abcdef;Lead;5;channel;down\n';
    const r = parseImport(semi);
    expect(r.runbooks[0].steps.map(s => s.title)).toEqual(['Fail over; DB', 'Declare [REDACTED]']);
    const tsv = 'runbook\tstep\towner\texpected\nFailover\tDeclare\tLead\t5\n';
    const r2 = parseImport(tsv);
    expect(r2.format).toBe('tsv');
    expect(r2.runbooks[0].steps[0].expectedMinutes).toBe(5);
  });
  it('deps: missing -> order null; self-dep flagged', () => {
    const r = rb([step('a', 'A', { dependsOn: ['ghost'] })]);
    expect(validateDeps(r).order).toBeNull();
    expect(validateDeps(rb([step('a', 'A', { dependsOn: ['a'] })])).selfDeps).toEqual(['A']);
  });
  it('re-import preserves step identity + drill history', () => {
    const first = parseImport('# Real\n## Declare\n- Owner: Lead\n## Fail over\n- Owner: DBA\n').runbooks;
    let state: State = mergeImport({ runbooks: [], drills: [], actions: [] }, first);
    const idsBefore = state.runbooks[0].steps.map(s => s.id);
    const d: Drill = { id: 'd1', runbookId: state.runbooks[0].id, startedAt: '2027-01-01', finishedAt: '2027-01-01',
      results: { [idsBefore[0]]: { status: 'pass', actualMinutes: 4, notes: '' } }, source: 'test', checkedAt: '2027-01-01' };
    state = { ...state, drills: [d] };
    const second = parseImport('# Real\n## Declare\n- Owner: Lead2\n## Fail over renamed\n- Owner: DBA\n## New step\n').runbooks;
    const merged = mergeImport(state, second);
    expect(merged.runbooks).toHaveLength(1);
    expect(merged.runbooks[0].steps[0].id).toBe(idsBefore[0]);
    expect(merged.runbooks[0].steps[1].id).toBe(idsBefore[1]); // matched by position
    expect(merged.drills).toHaveLength(1);
    expect(merged.drills[0].results[idsBefore[0]].status).toBe('pass');
  });
});

describe('v0.2 schedule/actions/github/evidence', () => {
  it('schedule: newest drill wins, future flagged', () => {
    const r = rb([step('a', 'A')], { lastDrilledAt: '2026-01-01' });
    const d = drill({ a: { status: 'pass', actualMinutes: 5, notes: '' } }, { finishedAt: '2026-12-20' });
    const s = schedule(r, [d], new Date(2027, 0, 1));
    expect(s.lastDrilled).toBe('2026-12-20'); expect(s.status).toBe('ok');
    const f = schedule(rb([step('a', 'A')], { lastDrilledAt: '2027-06-01' }), [], new Date(2027, 0, 1));
    expect(f.future).toBe(true); expect(f.status).toBe('unknown');
  });
  it('action items: gap/fail owned+dated, close only on later pass', () => {
    const r = rb([step('a', 'A', { owner: '' }), step('b', 'B')]);
    const failDrill = drill({ a: { status: 'pass', actualMinutes: 5, notes: '' }, b: { status: 'fail', actualMinutes: 5, notes: '' } }, { finishedAt: '2027-01-01' });
    let state: State = { runbooks: [r], drills: [failDrill], actions: [] };
    let acts = syncActions(state, new Date(2027, 0, 2));
    expect(acts.some(a => a.kind === 'gap-owner' && a.owner === 'unassigned' && a.status === 'open')).toBe(true);
    expect(acts.some(a => a.kind === 'fail' && a.stepId === 'b' && a.dueAt === '2027-01-16')).toBe(true);
    // fixing the gap alone does not close fail item; later pass does
    const passDrill = drill({ a: { status: 'pass', actualMinutes: 5, notes: '' }, b: { status: 'pass', actualMinutes: 5, notes: '' } }, { id: 'd2', finishedAt: '2027-01-10' });
    state = { runbooks: [{ ...r, steps: [step('a', 'A', { owner: 'Ops' }), step('b', 'B')] }], drills: [failDrill, passDrill], actions: acts };
    acts = syncActions(state, new Date(2027, 0, 11));
    expect(acts.find(a => a.kind === 'fail')?.status).toBe('closed');
  });
  it('github raw url + fetch failure = unknown; diff stale', async () => {
    expect(githubRawUrl('https://github.com/o/r/blob/main/docs/rb.md')).toBe('https://raw.githubusercontent.com/o/r/main/docs/rb.md');
    expect(githubRawUrl('https://example.com/rb.md')).toBeNull();
    expect(githubRawUrl('javascript:alert(1)')).toBeNull();
    const bad = await fetchRunbookText('https://github.com/o/r/blob/main/rb.md', (async () => ({ ok: false, status: 404 })) as any);
    expect(bad.ok).toBe(false); expect(bad.error).toContain('unknown');
    const good = await fetchRunbookText('https://github.com/o/r/blob/main/rb.md',
      (async () => ({ ok: true, status: 200, text: async () => '# X\n## A\n' })) as any, new Date('2027-01-01T00:00:00Z'));
    expect(good.ok).toBe(true); expect(good.fetchedAt).toContain('2027-01-01');
    const oldRb = parseImport('# X\n## A\n- Owner: Ops\n').runbooks[0];
    const newRb = parseImport('# X\n## A\n- Owner: DBA\n## B\n').runbooks[0];
    const diff = diffRunbooks(oldRb, newRb);
    expect(diff.stale).toBe(true); expect(diff.added).toEqual(['B']); expect(diff.changed).toEqual(['A']);
  });
  it('evidence report: hash/version, http-only links, redacted', () => {
    const r = rb([step('a', 'A')]);
    const d = drill({ a: { status: 'pass', actualMinutes: 5, notes: '', evidenceNote: 'screenshot sk-1234567890abcdef',
      evidenceUrl: 'javascript:alert(1)', evidenceAt: '2027-01-01T10:00:00Z' } }, { snapshot: makeSnapshot(r) });
    const md = exportEvidenceReport(r, d);
    expect(md).toContain('content hash');
    expect(md).not.toContain('javascript:');
    expect(md).not.toContain('sk-1234567890abcdef');
  });
});
