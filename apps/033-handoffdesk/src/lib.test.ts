import { describe, it, expect } from 'vitest';
import { parseImport, mergeItems, completeness, draft, metrics, handoffMarkdown, exportBackup, importBackup, sampleState, purgeSample, rotationIcs, rotationStatus, safeUrl, type Item } from './lib';
const NOW = Date.parse('2027-01-01T12:00:00Z');
const item = (p: Partial<Item>): Item => ({ id: 'x1', kind: 'incident', title: 'DB down', severity: 'sev1', status: 'open', startedAt: '2027-01-01T10:00:00Z', owner: 'Sam', nextAction: 'Fail over', dueAt: null, expiresAt: null, service: 'db', link: '', notes: '', sample: false, source: 'test', updatedAt: null, ...p });

describe('import', () => {
  it('parses PagerDuty-ish CSV with aliases, counts bad rows', () => {
    const r = parseImport('incident_id,summary,urgency,status,created_at,assigned_to,html_url\nPD1,API down,high,triggered,2027-01-01T09:00:00Z,Sam,https://example.com/1\n, ,low,open,,,');
    expect(r.items).toHaveLength(1); expect(r.skipped).toBe(1);
    expect(r.items[0].severity).toBe('sev2'); expect(r.items[0].status).toBe('open'); expect(r.items[0].owner).toBe('Sam');
  });
  it('parses JSON incidents, unknown severity stays unknown', () => {
    const r = parseImport(JSON.stringify({ incidents: [{ id: 'A1', title: 'Weird', severity: 'banana', status: '???' }] }));
    expect(r.items[0].severity).toBe('unknown'); expect(r.items[0].status).toBe('unknown');
  });
  it('drops javascript: links and credential URLs', () => {
    expect(safeUrl('javascript:alert(1)')).toBe('');
    expect(safeUrl('https://user:pass@example.com')).toBe('');
    expect(safeUrl('https://example.com/x')).toContain('example.com');
  });
  it('rejects impossible dates', () => {
    const r = parseImport('title,created_at\nX,2027-02-31');
    expect(r.items[0].startedAt).toBeNull();
  });
  it('dedupe: re-import updates, sample purged', () => {
    const s = sampleState(NOW);
    const inc = parseImport('id,title,severity,status\nPD1,API down,sev1,open').items;
    const m1 = mergeItems(s.items, inc);
    expect(m1.items.some(i => i.sample)).toBe(false); expect(m1.added).toBe(1);
    const m2 = mergeItems(m1.items, parseImport('id,title,severity,status\nPD1,API down worse,sev1,acknowledged').items);
    expect(m2.items).toHaveLength(1); expect(m2.updated).toBe(1); expect(m2.items[0].title).toContain('worse');
  });
});
describe('completeness + draft', () => {
  it('flags sev1 without next action/owner as critical; resolved inverse clean', () => {
    const bad = completeness([item({ nextAction: '', owner: '' })], NOW);
    expect(bad.filter(f => f.level === 'critical')).toHaveLength(2);
    expect(completeness([item({ status: 'resolved', nextAction: '', owner: '' })], NOW)).toHaveLength(0);
    expect(completeness([item({})], NOW)).toHaveLength(0);
  });
  it('stale >7d, expired silence, overdue followup flagged', () => {
    const flags = completeness([
      item({ id: 'a', startedAt: '2026-12-20T00:00:00Z' }),
      item({ id: 'b', kind: 'silence', severity: 'sev4', expiresAt: '2027-01-01T11:00:00Z' }),
      item({ id: 'c', kind: 'followup', severity: 'sev3', dueAt: '2026-12-31T00:00:00Z' }),
    ], NOW);
    expect(flags.some(f => /Stale/.test(f.reason))).toBe(true);
    expect(flags.some(f => /already expired/.test(f.reason))).toBe(true);
    expect(flags.some(f => /overdue/.test(f.reason))).toBe(true);
  });
  it('draft sections: expiring silence <24h in, >24h out', () => {
    const d = draft([
      item({ id: 's1', kind: 'silence', expiresAt: '2027-01-01T20:00:00Z' }),
      item({ id: 's2', kind: 'silence', expiresAt: '2027-01-03T20:00:00Z' }),
      item({ id: 'i1' }), item({ id: 'r1', status: 'resolved' }),
    ], NOW);
    expect(d.expiringSilences.map(i => i.id)).toEqual(['s1']);
    expect(d.unresolved.map(i => i.id)).toEqual(['i1']);
  });
  it('metrics null with only sample, sample excluded', () => {
    expect(metrics(sampleState(NOW).items, NOW)).toBeNull();
    const m = metrics([...sampleState(NOW).items, item({})], NOW)!;
    expect(m.total).toBe(1); expect(m.sev1Open).toBe(1);
  });
});
describe('export/backup/rotation', () => {
  it('markdown escaped, sample labelled, no javascript link', () => {
    const md = handoffMarkdown({ items: [item({ title: 'Bad [x](javascript:alert(1)) *boom*', link: 'javascript:alert(1)' })], rotation: [], handoffs: [] }, 'Sam', 'Priya', NOW);
    expect(md).not.toContain('](javascript:'); expect(md).toContain('Sam'); expect(md).toContain('Priya');
    const smd = handoffMarkdown(sampleState(NOW), 'A', 'B', NOW);
    expect(smd).toContain('[SAMPLE DATA]');
  });
  it('backup round-trip preserves items/rotation/handoffs', () => {
    const s = { items: [item({})], rotation: [{ id: 'r1', person: 'Sam', startsAt: '2027-01-01T00:00:00Z', endsAt: '2027-01-01T12:00:00Z', sample: false, source: 'manual' }], handoffs: [{ id: 'h1', from: 'Sam', to: 'Priya', createdAt: '2027-01-01T11:00:00Z', acceptedAt: '2027-01-01T11:05:00Z', note: 'ok', itemIds: ['x1'], sample: false }] };
    const back = importBackup(exportBackup(s));
    expect(back.items[0].title).toBe('DB down'); expect(back.rotation[0].person).toBe('Sam');
    expect(back.handoffs[0].acceptedAt).toContain('11:05');
  });
  it('hostile backup: secret redacted, bad link dropped', () => {
    const back = importBackup(JSON.stringify({ state: { items: [{ id: 'z', title: 'key sk-1234567890abcdef leaked', link: 'javascript:x', severity: 'sev1', status: 'open' }], rotation: [], handoffs: [] } }));
    expect(back.items[0].title).not.toContain('sk-1234'); expect(back.items[0].link).toBe('');
  });
  it('rotation status + ics', () => {
    const rot = [{ id: 'r1', person: 'Sam', startsAt: '2027-01-01T00:00:00Z', endsAt: '2027-01-01T18:00:00Z', sample: false, source: 'manual' }];
    const st = rotationStatus(rot, NOW);
    expect(st.current?.person).toBe('Sam'); expect(st.countdownMs).toBe(6 * 3600_000);
    expect(rotationStatus([], NOW).current).toBeNull();
    expect(rotationIcs(rot)).toContain('SUMMARY:On-call: Sam');
  });
  it('purgeSample removes sample only', () => {
    const s = purgeSample({ ...sampleState(NOW), items: [...sampleState(NOW).items, item({})] });
    expect(s.items).toHaveLength(1); expect(s.rotation).toHaveLength(0);
  });
});
