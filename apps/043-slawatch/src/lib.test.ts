import { describe, it, expect } from 'vitest';
import { businessMinutes, evaluate, summarize, parseImport, mergeTickets, sampleState,
  exportBackup, restoreBackup, reportMarkdown, DEFAULT_POLICIES, DEFAULT_CALENDAR, Ticket } from './lib';

const MON = (h: number, m = 0) => new Date(2027, 0, 4, h, m); // Monday local
const iso = (d: Date) => d.toISOString();
const tk = (p: Partial<Ticket>): Ticket => ({ id: 'x', key: 'INC-1', title: 't', priority: 'P2', status: 'open',
  team: 'IT', assignee: '', createdAt: iso(MON(9)), firstResponseAt: null, resolvedAt: null,
  pausedMinutes: 0, pauseStartedAt: null, source: 'test', checkedAt: iso(MON(9)), ...p });

describe('business calendar', () => {
  it('counts only work hours', () => {
    expect(businessMinutes(MON(8), MON(18), DEFAULT_CALENDAR)).toBe(480);
    expect(businessMinutes(new Date(2027, 0, 2, 10), new Date(2027, 0, 3, 10), DEFAULT_CALENDAR)).toBe(0); // weekend
    expect(businessMinutes(MON(16), new Date(2027, 0, 5, 10), DEFAULT_CALENDAR)).toBe(120); // Mon 16-17 + Tue 9-10
  });
});

describe('evaluate hostile cases', () => {
  it('unknown timestamps never met', () => {
    expect(evaluate(tk({ createdAt: null }), DEFAULT_POLICIES, DEFAULT_CALENDAR, MON(12)).overall).toBe('unknown');
    expect(evaluate(tk({ status: 'resolved', resolvedAt: null, firstResponseAt: iso(MON(10)) }),
      DEFAULT_POLICIES, DEFAULT_CALENDAR, MON(12)).overall).toBe('unknown');
    expect(evaluate(tk({ priority: 'unknown' }), DEFAULT_POLICIES, DEFAULT_CALENDAR, MON(12)).overall).toBe('unknown');
  });
  it('cancelled excluded even if ancient', () => {
    const ev = evaluate(tk({ status: 'cancelled', createdAt: iso(new Date(2026, 0, 5, 9)) }), DEFAULT_POLICIES, DEFAULT_CALENDAR, MON(12));
    expect(ev.overall).toBe('excluded');
  });
  it('paused clock frozen: no breach while paused, paused minutes excluded', () => {
    // P1 resolution 8h. Created Mon 9, paused Mon 10, now Wed -> frozen at 1h elapsed.
    const t = tk({ priority: 'P1', status: 'paused', pauseStartedAt: iso(MON(10)), firstResponseAt: iso(MON(9, 30)) });
    const ev = evaluate(t, DEFAULT_POLICIES, DEFAULT_CALENDAR, new Date(2027, 0, 6, 12));
    expect(ev.overall).not.toBe('breach'); expect(ev.paused).toBe(true);
    // Resolved after 2 business days but 900 paused minutes excluded -> within 8h
    const r = tk({ priority: 'P1', status: 'resolved', firstResponseAt: iso(MON(9, 30)),
      resolvedAt: iso(new Date(2027, 0, 6, 10)), pausedMinutes: 900 });
    expect(evaluate(r, DEFAULT_POLICIES, DEFAULT_CALENDAR, new Date(2027, 0, 6, 12)).resolution.state).toBe('met');
  });
  it('breach and at-risk thresholds', () => {
    const p1 = tk({ priority: 'P1' }); // response 1h
    expect(evaluate(p1, DEFAULT_POLICIES, DEFAULT_CALENDAR, MON(9, 50)).response.state).toBe('at-risk'); // 50m >= 45m
    expect(evaluate(p1, DEFAULT_POLICIES, DEFAULT_CALENDAR, MON(10, 30)).overall).toBe('breach');
    expect(evaluate(tk({ priority: 'P1', firstResponseAt: iso(MON(9, 30)) }), DEFAULT_POLICIES, DEFAULT_CALENDAR, MON(10, 30)).response.state).toBe('met');
  });
  it('future created = unknown', () => {
    expect(evaluate(tk({ createdAt: iso(new Date(2027, 0, 5, 9)) }), DEFAULT_POLICIES, DEFAULT_CALENDAR, MON(12)).overall).toBe('unknown');
  });
});

describe('attainment honest denominator', () => {
  it('unknown/cancelled excluded, null when no finals', () => {
    const met = tk({ key: 'A', status: 'resolved', firstResponseAt: iso(MON(10)), resolvedAt: iso(MON(12)) });
    const unk = tk({ key: 'B', status: 'resolved', createdAt: null });
    const can = tk({ key: 'C', status: 'cancelled' });
    const s = summarize([met, unk, can], DEFAULT_POLICIES, DEFAULT_CALENDAR, MON(17));
    expect(s.attainmentPct).toBe(100); expect(s.attainmentDenominator).toBe(1); expect(s.unknown).toBe(1); expect(s.excluded).toBe(1);
    expect(summarize([unk], DEFAULT_POLICIES, DEFAULT_CALENDAR, MON(17)).attainmentPct).toBeNull();
    expect(summarize(sampleState(MON(12)).tickets, DEFAULT_POLICIES, DEFAULT_CALENDAR, MON(12)).total).toBe(0);
  });
});

describe('import Jira/ServiceNow', () => {
  it('parses Jira nested JSON', () => {
    const j = JSON.stringify({ issues: [{ key: 'IT-9', fields: { summary: 'Email down', priority: { name: 'Highest' },
      status: { name: 'In Progress' }, created: '2027-01-04T09:00:00.000+0530', assignee: { displayName: 'Asha' },
      project: { name: 'IT' } } }] });
    const r = parseImport(j); expect(r.tickets).toHaveLength(1);
    expect(r.tickets[0]).toMatchObject({ key: 'IT-9', priority: 'P1', status: 'in-progress', assignee: 'Asha' });
  });
  it('parses ServiceNow CSV, on-hold = paused, cancelled excluded', () => {
    const csv = 'number,short_description,priority,state,opened_at,assignment_group\nINC1,Printer,1 - Critical,On Hold,2027-01-04 09:00:00,IT\nINC2,Dup,4 - Low,Cancelled,2027-01-04 09:00:00,IT';
    const r = parseImport(csv); expect(r.tickets.map(t => t.status)).toEqual(['paused', 'cancelled']);
    expect(r.tickets[0].priority).toBe('P1');
  });
  it('skips sample/secret rows, redacts secret values', () => {
    const r = parseImport(JSON.stringify([{ key: 'A', title: 'x', sample: true },
      { key: 'ghp_123456789012345678901234', title: 'y' }, { key: 'B', title: 'key sk-1234567890abcdefghij' }]));
    expect(r.tickets).toHaveLength(1); expect(r.tickets[0].title).toBe('[redacted]'); expect(r.skipped).toHaveLength(2);
  });
  it('re-import dedupes and updates in place', () => {
    const a = parseImport('key,title,status\nINC-1,Old,Open').tickets;
    const b = parseImport('key,title,status\ninc-1,New,Resolved').tickets;
    const m = mergeTickets(a, b);
    expect(m.tickets).toHaveLength(1); expect(m.updated).toBe(1); expect(m.tickets[0].title).toBe('New');
    expect(m.tickets[0].id).toBe(a[0].id);
  });
});

describe('backup/report', () => {
  it('round-trips, sample excluded, hostile sanitized', () => {
    const s = sampleState(MON(12)); s.tickets.push(tk({ key: 'REAL-1' }));
    const back = restoreBackup(exportBackup(s));
    expect(back.tickets).toHaveLength(1); expect(back.tickets[0].key).toBe('REAL-1');
    const hostile = restoreBackup(JSON.stringify({ tickets: [{ key: 'H', title: 'x', sample: true }, { key: 'I', title: 'y', api_key: 'sk-1234567890abcdefghij' }] }));
    expect(hostile.tickets).toHaveLength(1);
  });
  it('report escapes and states denominator', () => {
    const s = { tickets: [tk({ key: 'X|1', title: '=evil [link](javascript:alert(1))', priority: 'P1' })],
      policies: DEFAULT_POLICIES, calendar: DEFAULT_CALENDAR };
    const md = reportMarkdown(s, new Date(2027, 0, 6, 12));
    expect(md).toContain('unknown'); expect(md).not.toContain('[link](javascript');
  });
});
