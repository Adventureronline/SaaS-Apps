import { describe, expect, it } from 'vitest';
import { addGrant, assess, auditCsv, auditMarkdown, csvCell, diffGrants, expiryIcs,
  exportBackup, extendGrant, importBackup, mergeImport, metrics, parseDate, parseImport,
  people, revokeGrant, sampleState, sponsorChase, type Grant, type State } from './lib';

const NOW = new Date('2027-01-01T12:00:00');
const at = (d: number) => new Date(NOW.getTime() + d * 86400000).toISOString();
const mk = (p: Partial<Grant> = {}): Grant => ({
  id: 'x', person: 'Alex', company: 'VendorCo', sponsor: 'priya', systems: ['VPN'],
  accessLevel: 'write', startAt: at(-90), endAt: at(90), endState: 'dated',
  lastUsedAt: at(-2), status: 'active', closedAt: null, extensions: [],
  source: 'test', checkedAt: NOW.toISOString(), ...p,
});
const codes = (g: Grant) => assess(g, NOW).findings.map(f => f.code);

describe('findings verdict integrity', () => {
  it('expired-but-still-active is critical, admin called out', () => {
    const a = assess(mk({ endAt: at(-12), accessLevel: 'admin' }), NOW);
    expect(a.category).toBe('critical');
    expect(a.findings[0].code).toBe('expired-active');
    expect(a.findings[0].label).toContain('ADMIN');
    expect(a.daysToExpiry).toBe(-12);
  });
  it('revoked inverse: ancient expired sponsorless revoked never alerts', () => {
    const a = assess(mk({ status: 'revoked', endAt: at(-400), sponsor: '', lastUsedAt: at(-500) }), NOW);
    expect(a.category).toBe('closed');
    expect(a.findings).toHaveLength(1);
    expect(a.findings[0].severity).toBe('info');
    expect(assess(mk({ status: 'expired', endAt: at(-400) }), NOW).category).toBe('closed');
  });
  it('expiring boundaries: today and 7d high, 8-30 medium, 31 ok', () => {
    expect(codes(mk({ endAt: at(0) }))).toContain('expiring-7');
    expect(codes(mk({ endAt: at(7) }))).toContain('expiring-7');
    expect(codes(mk({ endAt: at(8) }))).toContain('expiring-30');
    expect(codes(mk({ endAt: at(30) }))).toContain('expiring-30');
    expect(assess(mk({ endAt: at(31) }), NOW).category).toBe('ok');
  });
  it('no-expiry and unknown-end are distinct and never safe', () => {
    const none = assess(mk({ endAt: null, endState: 'none' }), NOW);
    const unk = assess(mk({ endAt: null, endState: 'unknown' }), NOW);
    expect(none.findings.map(f => f.code)).toContain('no-expiry');
    expect(unk.findings.map(f => f.code)).toContain('unknown-end');
    expect(none.category).toBe('attention'); expect(unk.category).toBe('attention');
    expect(none.daysToExpiry).toBeNull(); expect(unk.daysToExpiry).toBeNull();
  });
  it('sponsorless, dormant 30d+, unknown last-used, unknown status flagged', () => {
    expect(codes(mk({ sponsor: '' }))).toContain('sponsorless');
    expect(codes(mk({ lastUsedAt: at(-30) }))).toContain('dormant');
    expect(codes(mk({ lastUsedAt: at(-29) }))).not.toContain('dormant');
    expect(codes(mk({ lastUsedAt: null }))).toContain('unknown-last-used');
    const u = assess(mk({ status: 'unknown' }), NOW);
    expect(u.findings.map(f => f.code)).toContain('unknown-status');
    expect(u.category).not.toBe('ok');
  });
  it('pending never critical even past end; clean grant ok', () => {
    expect(assess(mk({ status: 'pending', endAt: at(-5) }), NOW).category).toBe('pending');
    expect(assess(mk(), NOW).category).toBe('ok');
    expect(assess(mk(), NOW).findings).toHaveLength(0);
  });
});

describe('extension re-approval workflow', () => {
  const state: State = { grants: [mk({ endAt: at(-3) })], checklists: {} };
  it('extension without approver refused; with approver clears critical and records', () => {
    expect(extendGrant(state, 'x', { newEndAt: at(60), approvedBy: ' ' }, NOW).error).toMatch(/re-approval/);
    const { state: next, error } = extendGrant(state, 'x',
      { newEndAt: at(60), approvedBy: 'priya', reason: 'project extended' }, NOW);
    expect(error).toBeUndefined();
    expect(assess(next.grants[0], NOW).category).toBe('ok');
    expect(next.grants[0].extensions).toHaveLength(1);
    expect(next.grants[0].extensions[0].approvedBy).toBe('priya');
    expect(next.grants[0].extensions[0].previousEndAt).toBe(at(-3));
  });
  it('past/shorter new end and closed grants refused', () => {
    expect(extendGrant(state, 'x', { newEndAt: at(-1), approvedBy: 'p' }, NOW).error).toMatch(/past/);
    const okState: State = { grants: [mk({ endAt: at(90) })], checklists: {} };
    expect(extendGrant(okState, 'x', { newEndAt: at(30), approvedBy: 'p' }, NOW).error).toMatch(/after/);
    const closed: State = { grants: [mk({ status: 'revoked' })], checklists: {} };
    expect(extendGrant(closed, 'x', { newEndAt: at(30), approvedBy: 'p' }, NOW).error).toMatch(/Closed/);
  });
  it('revoke closes and never alerts after', () => {
    const next = revokeGrant(state, 'x', NOW);
    expect(assess(next.grants[0], NOW).category).toBe('closed');
    expect(next.grants[0].closedAt).toBe(NOW.toISOString());
  });
});

describe('import shapes', () => {
  it('IdP/HR CSV aliases; blank end column = no-expiry, missing column = unknown', () => {
    const csv = 'Contractor,Vendor,Manager,Application,Role,Start Date,End Date,Last Login,Enabled\n'
      + `Alex,VendorCo,priya,VPN; GitHub,Admin,2026-10-01,2026-12-20,2026-12-31,true\n`
      + `Beth,AgencyCo,,Jira,Viewer,2026-10-01,,2026-11-01,true\n`
      + ',,,,,,,,true\n';
    const r = parseImport(csv);
    expect(r.grants).toHaveLength(2); expect(r.skipped).toBe(1);
    expect(r.grants[0].accessLevel).toBe('admin');
    expect(r.grants[0].systems).toEqual(['VPN', 'GitHub']);
    expect(assess(r.grants[0], NOW).category).toBe('critical');
    expect(r.grants[1].endState).toBe('none');
    expect(r.grants[1].accessLevel).toBe('read');
    const noCol = parseImport(JSON.stringify([{ person: 'Cid', status: 'active' }]));
    expect(noCol.grants[0].endState).toBe('unknown');
    expect(assess(noCol.grants[0], NOW).category).toBe('attention');
    const explicit = parseImport(JSON.stringify([{ person: 'Dee', status: 'active', end_date: 'never' }]));
    expect(explicit.grants[0].endState).toBe('none');
    const garbage = parseImport(JSON.stringify([{ person: 'Eli', status: 'active', end_date: 'soon-ish' }]));
    expect(garbage.grants[0].endState).toBe('unknown');
  });
  it('status/level mapping incl disabled inverse and unknown', () => {
    const r = parseImport(JSON.stringify([
      { person: 'A', enabled: false, end_date: '2026-01-01' },
      { person: 'B', status: 'deprovisioned', end_date: '2026-01-01' },
      { person: 'C', status: 'weird-state', end_date: '2027-06-01' },
      { person: 'D', status: 'pending', role: 'read-write', end_date: '2027-06-01' },
    ]));
    expect(r.grants.map(g => g.status)).toEqual(['revoked', 'revoked', 'unknown', 'pending']);
    expect(assess(r.grants[0], NOW).category).toBe('closed');
    expect(r.grants[3].accessLevel).toBe('write');
  });
  it('secret fields dropped, values redacted, secret person refused', () => {
    const r = parseImport(JSON.stringify([
      { person: 'Ok Person', status: 'active', end_date: '2027-06-01',
        api_key: 'supersecretvalue', sponsor: 'bob api_key=supersecretvalue' },
      { person: 'sk-abcdefgh12345678', status: 'active' },
    ]));
    expect(r.grants).toHaveLength(1); expect(r.skipped).toBe(1);
    expect(r.redacted).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(r.grants)).not.toContain('supersecretvalue');
    expect(JSON.stringify(r.grants)).not.toContain('sk-abcdefgh');
  });
  it('duplicates dedupe; impossible dates unknown; offset dates parse', () => {
    const row = { person: 'Dup', systems: 'VPN', start_date: '2026-10-01', status: 'active', end_date: '2027-06-01' };
    const r = parseImport(JSON.stringify([row, { ...row, last_login: '2026-12-30' }]));
    expect(r.grants).toHaveLength(1); expect(r.duplicates).toBe(1);
    expect(parseDate('2027-02-31')).toBeNull();
    expect(parseDate('2027-01-01T00:30:00+05:30')).not.toBeNull();
  });
});

describe('merge, sample, exports', () => {
  it('sample excluded from metrics/exports, purged on first real import/add', () => {
    const s = sampleState(NOW);
    expect(metrics(s, NOW)).toBeNull();
    expect(auditMarkdown(s, NOW)).not.toContain('SAMPLE');
    expect(auditCsv(s, NOW)).not.toContain('SAMPLE');
    expect(expiryIcs(s, NOW).events).toBe(0);
    expect(exportBackup(s)).not.toContain('SAMPLE');
    const imp = parseImport(JSON.stringify([{ person: 'Real', status: 'active', end_date: '2027-06-01' }]));
    expect(mergeImport(s, imp.grants).state.grants.every(g => !g.sample)).toBe(true);
    expect(addGrant(s, mk()).grants.every(g => !g.sample)).toBe(true);
    // sample itself shows the critical + revoked inverse correctly
    const cats = s.grants.map(g => assess(g, NOW).category);
    expect(cats).toContain('critical'); expect(cats).toContain('closed');
  });
  it('re-import diff; partial keeps removed, full snapshot drops; extensions preserved', () => {
    const cur: State = { grants: [mk({ id: '1', person: 'A' }), mk({ id: '2', person: 'B' }),
      mk({ id: '3', person: 'C', sponsor: 'x' })], checklists: {} };
    const inc = [mk({ person: 'A' }), mk({ person: 'C', sponsor: 'y' }), mk({ person: 'D' })];
    const d = diffGrants(cur.grants, inc);
    expect(d.added).toHaveLength(1); expect(d.removed).toHaveLength(1); expect(d.changed).toHaveLength(1);
    expect(mergeImport(cur, inc).state.grants).toHaveLength(4);
    expect(mergeImport(cur, inc, true).state.grants).toHaveLength(3);
    const extended = extendGrant({ grants: [mk({ endAt: at(-3) })], checklists: {} }, 'x',
      { newEndAt: at(60), approvedBy: 'priya' }, NOW).state;
    const reimported = mergeImport(extended, [mk({ endAt: at(-3) })]);
    expect(reimported.state.grants[0].extensions).toHaveLength(1);
    expect(reimported.state.grants[0].endAt).toBe(at(60)); // stale import cannot undo re-approval
  });
  it('backup round-trip with checklists; hostile backup strips secrets', () => {
    const s: State = { grants: [mk()], checklists: { alex: {
      disableAccount: true, revokeTokens: false, removeGroups: false, verify: false } } };
    const restored = importBackup(exportBackup(s));
    expect(restored?.grants[0].person).toBe('Alex');
    expect(restored?.checklists.alex.disableAccount).toBe(true);
    const hostile = importBackup(JSON.stringify({ grants: [{ person: 'Zed', status: 'active',
      sponsor: 'x api_key=supersecretvalue', api_key: 'nope',
      extensions: [{ newEndAt: at(30), approvedBy: 'sk-abcdefgh12345678' }] }] }));
    expect(JSON.stringify(hostile)).not.toContain('supersecretvalue');
    expect(JSON.stringify(hostile)).not.toContain('sk-abcdefgh');
    expect(hostile?.grants[0].extensions).toHaveLength(0);
  });
  it('ics only future active dated, folded, escaped; csv formula-guarded; md escaped', () => {
    const s: State = { grants: [
      mk({ id: '1', person: 'Soon; Sara, Jr', endAt: at(5) }),
      mk({ id: '2', person: 'Gone', status: 'revoked', endAt: at(5) }),
      mk({ id: '3', person: 'NoEnd', endAt: null, endState: 'none' }),
      mk({ id: '4', person: '=HYPERLINK("x")', endAt: at(90) }),
    ], checklists: {} };
    const { ics, events, excluded } = expiryIcs(s, NOW);
    expect(events).toBe(2); expect(excluded).toBe(2);
    expect(ics).toContain('TRIGGER:-P7D');
    expect(ics).toContain('Soon\\; Sara\\, Jr');
    expect(ics.split('\r\n').every(l => new TextEncoder().encode(l).length <= 75)).toBe(true);
    expect(csvCell('=2+2')).toBe("'=2+2");
    expect(auditCsv(s, NOW)).toContain("'=HYPERLINK");
    expect(auditMarkdown({ grants: [mk({ person: 'A|B' })], checklists: {} }, NOW)).toContain('A\\|B');
  });
  it('sponsor chase sponsorless first; people worst category + checklist', () => {
    const s: State = { grants: [mk({ id: '1', person: 'A', sponsor: '', endAt: at(-1) }),
      mk({ id: '2', person: 'B', sponsor: 'sam', endAt: at(5) }),
      mk({ id: '3', person: 'A', systems: ['GitHub'], endAt: at(90) })], checklists: {} };
    expect(sponsorChase(s, NOW)[0].sponsor).toBe('(sponsorless)');
    const folks = people(s, NOW);
    expect(folks[0].person).toBe('A');
    expect(folks[0].worst).toBe('critical');
    expect(folks[0].grants).toHaveLength(2);
  });
});
