import { describe, expect, it } from 'vitest';
import { allCoverage, coverage, currentPolicies, evidenceCsv, evidenceMarkdown, exportBackup, importAcks, importBackup, importPeople, importPolicies, mergeAcks, mergePeople, overdueByTeam, parseDate, purgeSample, reminderList, sampleState, type Ack, type Person, type Policy } from './lib';

const TODAY = '2027-01-01';
const pol = (version = '2.0', effective: string | null = '2026-12-01'): Policy => ({ id: 'p' + version, name: 'Security Policy', version, effective, owner: 'Sec', ackDueDays: 14, source: 'test', checkedAt: TODAY });
const person = (name: string, status: Person['status'] = 'active', team = 'Eng', manager = 'Meera'): Person => ({ id: name.toLowerCase(), name, email: name.toLowerCase() + '@x.com', team, manager, status, source: 'test', checkedAt: TODAY });
const ack = (who: string, version: string, ackedAt: string | null): Ack => ({ id: who + version + ackedAt, personKey: who.toLowerCase() + '@x.com', policyName: 'Security Policy', version, ackedAt, source: 'test', checkedAt: TODAY });

describe('coverage verdicts', () => {
  it('old-version ack is stale, never compliant; new version resets requirement', () => {
    const c = coverage(pol('2.0'), [person('Asha'), person('Ben')], [ack('Asha', '1.0', '2026-06-01'), ack('Ben', '2.0', '2026-12-10')], TODAY);
    expect(c.rows.find(r => r.person.name === 'Asha')!.state).toBe('stale-version');
    expect(c.compliant).toBe(1); expect(c.pct).toBe(50);
  });
  it('never-acked distinct from stale; overdue after due date', () => {
    const c = coverage(pol(), [person('Asha'), person('Ben')], [ack('Asha', '1.0', '2026-06-01')], TODAY);
    expect(c.never).toBe(1); expect(c.stale).toBe(1);
    expect(c.dueDate).toBe('2026-12-15'); expect(c.rows.every(r => r.overdue)).toBe(true);
  });
  it('leavers excluded from denominator, unknown status flagged separately', () => {
    const c = coverage(pol(), [person('Asha'), person('Dan', 'leaver'), person('Erin', 'unknown')], [ack('Asha', '2.0', '2026-12-10'), ack('Dan', '2.0', '2026-12-10')], TODAY);
    expect(c.eligible).toBe(1); expect(c.leaversExcluded).toBe(1); expect(c.unknownStatus).toBe(1); expect(c.pct).toBe(100);
  });
  it('no eligible people = pct unknown, never 0 or 100', () => {
    expect(coverage(pol(), [person('Dan', 'leaver')], [], TODAY).pct).toBeNull();
    expect(coverage(pol(), [], [], TODAY).pct).toBeNull();
  });
  it('unknown ack date and future ack date are not compliant', () => {
    const c = coverage(pol(), [person('Asha'), person('Ben')], [ack('Asha', '2.0', null), ack('Ben', '2.0', '2027-02-01')], TODAY);
    expect(c.compliant).toBe(0); expect(c.unknownDate).toBe(1); expect(c.futureDate).toBe(1);
  });
  it('unknown effective/due = due unknown, nobody overdue', () => {
    const c = coverage(pol('2.0', null), [person('Asha')], [], TODAY);
    expect(c.dueDate).toBeNull(); expect(c.rows[0].overdue).toBe(false); expect(c.rows[0].daysToDue).toBeNull();
  });
  it('current policy is latest effective version per name', () => {
    expect(currentPolicies([pol('1.0', '2026-01-01'), pol('2.0', '2026-12-01'), pol('1.5', '2026-06-01')]).map(p => p.version)).toEqual(['2.0']);
  });
  it('overdue grouped by team/manager', () => {
    const covs = [coverage(pol(), [person('Asha'), person('Ben'), person('Cara', 'active', 'Sales', 'Dev')], [], TODAY)];
    const g = overdueByTeam(covs);
    expect(g[0]).toMatchObject({ team: 'Eng', manager: 'Meera', count: 2 });
  });
});

describe('imports', () => {
  it('HR aliases + status mapping; missing status = unknown', () => {
    const p = importPeople('Employee ID,Full Name,Work Email,Department,Manager Name,Employment Status\nE1,Asha Rao,asha@x.com,Eng,Meera,Active\nE2,Dan Lee,dan@x.com,Sales,Dev,Terminated\nE3,Erin Fox,erin@x.com,Ops,Farah,\n,,,,Eng,,\n');
    expect(p.items.map(x => x.status)).toEqual(['active', 'leaver', 'unknown']);
    expect(p.skipped.length).toBe(1);
  });
  it('ack import keeps unknown date, skips incomplete rows with reasons', () => {
    const a = importAcks('email,policy,version,acknowledged_at\nasha@x.com,Security Policy,2.0,\nben@x.com,Security Policy,,2026-12-01\ncara@x.com,Security Policy,2.0,2027-02-31\n');
    expect(a.items).toHaveLength(2); expect(a.items[0].ackedAt).toBeNull(); expect(a.items[1].ackedAt).toBeNull();
    expect(a.skipped[0].reason).toMatch(/required/);
  });
  it('policy import aliases; impossible effective = unknown', () => {
    const p = importPolicies('[{"policy_name":"Security Policy","policy_version":"2.0","effective_date":"2027-02-31","ack_due_days":14}]');
    expect(p.items[0].effective).toBeNull(); expect(p.items[0].ackDueDays).toBe(14);
  });
  it('secret columns dropped and secret values redacted', () => {
    const p = importPeople('name,email,api_key\nAsha sk-1234567890abcdef,asha@x.com,sk-1234567890abcdef\n');
    expect(JSON.stringify(p.items)).not.toContain('sk-1234567890abcdef');
  });
  it('dedupe: same ack twice adds 0; same person updates not duplicates', () => {
    const a1 = importAcks('email,policy,version,acknowledged_at\nasha@x.com,Security Policy,2.0,2026-12-10\n').items;
    expect(mergeAcks(a1, a1).added).toBe(0);
    const p1 = importPeople('name,email,team\nAsha,asha@x.com,Eng\n').items;
    const p2 = importPeople('name,email,manager\nAsha,asha@x.com,Meera\n').items;
    const m = mergePeople(p1, p2);
    expect(m.list).toHaveLength(1); expect(m.list[0].team).toBe('Eng'); expect(m.list[0].manager).toBe('Meera');
  });
  it('parseDate rejects impossible dates', () => {
    expect(parseDate('2027-02-31')).toBeNull(); expect(parseDate('2027-01-01')).toBe('2027-01-01'); expect(parseDate('')).toBeNull();
  });
});

describe('sample, backup, exports', () => {
  it('sample excluded from real coverage and purged cleanly', () => {
    const s = sampleState(TODAY);
    expect(allCoverage(s, TODAY)).toHaveLength(0);
    const labelled = allCoverage(s, TODAY, true);
    expect(labelled.find(c => c.policy.version === '2.0')).toMatchObject({ compliant: 1, stale: 1, leaversExcluded: 1, unknownStatus: 1 });
    expect(purgeSample(s)).toEqual({ policies: [], people: [], acks: [] });
  });
  it('backup round-trip, sample never exported, duplicates deduped', () => {
    const s = { policies: [pol()], people: [person('Asha')], acks: [ack('Asha', '2.0', '2026-12-10'), ack('Asha', '2.0', '2026-12-10')] };
    const restored = importBackup(exportBackup({ ...s, policies: [...s.policies, ...sampleState(TODAY).policies] }));
    expect(restored.policies).toHaveLength(1); expect(restored.acks).toHaveLength(1);
    expect(allCoverage(restored, TODAY)[0].pct).toBe(100);
  });
  it('hostile backup fields sanitized', () => {
    const r = importBackup(JSON.stringify({ policies: [{ name: 'P', version: '1', ackDueDays: 'x' }], people: [{ name: '=cmd', email: 'a@x.com', status: 'bogus', api_key: 'sk-1234567890abcdef' }], acks: [{ personKey: 'a@x.com', policyName: 'P', version: '1', ackedAt: '2027-02-31' }] }));
    expect(r.people[0].status).toBe('unknown'); expect(r.acks[0].ackedAt).toBeNull();
    expect(JSON.stringify(r)).not.toContain('sk-1234567890abcdef');
  });
  it('evidence + reminders escaped, formula-guarded, PII redaction option', () => {
    const evil = person('=HYPERLINK("x") Asha'); evil.email = 'asha@x.com';
    const covs = [coverage(pol(), [evil], [], TODAY)];
    const csv = evidenceCsv(covs);
    expect(csv).toContain("'=HYPERLINK");
    const md = evidenceMarkdown(covs, true);
    expect(md).not.toContain('asha@x.com'); expect(md).toContain('a\\*\\*\\*@x\\.com');
    expect(reminderList(covs, true)).not.toContain('asha@x.com');
    expect(evidenceMarkdown(covs)).toContain('never-acked');
  });
});
