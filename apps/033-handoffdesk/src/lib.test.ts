import { describe, it, expect } from 'vitest';
import {
  applyQuickAction, completeness, createHandoff, decideHandoff, draft, exportBackup, fetchStatuspage,
  filterItems, foldIcsLine, fromLocalInput, handoffMarkdown, importBackup, mergeItems, mergeRotation,
  metrics, normalizeState, parseDate, parseIcsRotation, parseImport, previewImport, purgeSample,
  rotationIcs, rotationStatus, rotationWarnings, safeUrl, sampleState, toLocalInput, validateStatuspageUrl,
  type Item, type State,
} from './lib';
const NOW = Date.parse('2027-01-01T12:00:00Z');
const item = (p: Partial<Item>): Item => ({ id: 'x1', kind: 'incident', title: 'DB down', severity: 'sev1', status: 'open', startedAt: '2027-01-01T10:00:00Z', owner: 'Sam', nextAction: 'Fail over', dueAt: null, expiresAt: null, service: 'db', link: '', notes: '', sample: false, source: 'test', updatedAt: null, impact: 'down', mitigation: 'failover', escalation: 'Priya', runbook: 'https://example.com/rb', nextUpdateAt: '2027-01-01T13:00:00Z', carriedCount: 0, ...p });
const stateOf = (items: Item[]): State => ({ items, rotation: [], handoffs: [] });

describe('dates', () => {
  it('offset near midnight accepted correctly (not rejected by UTC date)', () => {
    expect(parseDate('2027-01-01T00:30:00+05:30')).toBe('2026-12-31T19:00:00.000Z');
    expect(parseDate('2026-12-31T23:30:00-02:00')).toBe('2027-01-01T01:30:00.000Z');
    expect(parseDate('2027-01-01T00:30+0530')).toBe('2026-12-31T19:00:00.000Z');
  });
  it('epoch s/ms and Slack ts', () => {
    expect(parseDate(1767225600)).toBe(new Date(1767225600000).toISOString());
    expect(parseDate(1767225600000)).toBe(new Date(1767225600000).toISOString());
    expect(parseDate('1767225600.123456')).toBe(new Date(1767225600123).toISOString());
    expect(parseDate('1767225600000')).toBe(new Date(1767225600000).toISOString());
  });
  it('impossible dates/times rejected, leap day ok', () => {
    expect(parseDate('2027-02-31')).toBeNull();
    expect(parseDate('2027-01-01T25:00:00Z')).toBeNull();
    expect(parseDate('2028-02-29')).toContain('2028-02-29');
    expect(parseDate('garbage')).toBeNull();
  });
  it('edit local-input round-trip preserves exact instant incl seconds', () => {
    const iso = '2027-01-01T10:11:12.000Z';
    expect(fromLocalInput(toLocalInput(iso))).toBe(iso);
  });
});

describe('import shapes', () => {
  it('PagerDuty nested: assignments/service/priority, urgency is not severity', () => {
    const r = parseImport(JSON.stringify({ incidents: [{
      id: 'PD1', title: 'API down', status: 'triggered', urgency: 'high',
      priority: { name: 'P1', summary: 'P1' }, service: { summary: 'checkout-api' },
      assignments: [{ assignee: { summary: 'Sam Lee', email: 'sam@example.com' } }],
      created_at: '2027-01-01T09:00:00Z', html_url: 'https://example.com/pd/1',
    }] }));
    const i = r.items[0];
    expect(i.severity).toBe('sev1'); expect(i.owner).toBe('Sam Lee'); expect(i.service).toBe('checkout-api');
    expect(JSON.stringify(i)).not.toContain('[object Object]');
    const urgencyOnly = parseImport(JSON.stringify([{ id: 'PD2', title: 'X', urgency: 'high', status: 'triggered' }])).items[0];
    expect(urgencyOnly.severity).toBe('unknown'); // flagged, not invented
    expect(completeness([urgencyOnly], NOW).some(f => /Severity unknown/.test(f.reason))).toBe(true);
  });
  it('Opsgenie: acknowledged/snoozedUntil/responders/P5 -> expiring silence', () => {
    const r = parseImport(JSON.stringify({ data: [{
      id: 'OG1', alias: 'disk-full', message: 'Disk full', priority: 'P5', acknowledged: true,
      snoozed: true, snoozedUntil: '2027-01-01T18:00:00Z',
      responders: [{ name: 'Priya', type: 'user' }], createdAt: 1767225600000, updatedAt: 1767229200000,
    }] }));
    const i = r.items[0];
    expect(i.kind).toBe('alert'); expect(i.severity).toBe('sev4'); expect(i.status).toBe('acknowledged');
    expect(i.owner).toBe('Priya'); expect(i.snoozedUntil).toContain('18:00');
    expect(draft([i], NOW).expiringSilences.map(x => x.id)).toEqual(['OG1']);
  });
  it('incident.io nested severity/status/lead', () => {
    const r = parseImport(JSON.stringify({ incident: {
      id: 'INC1', name: 'Payments failing', permalink: 'https://example.com/inc/1',
      severity: { name: 'Critical' }, status: { name: 'Investigating', category: 'live' },
      incident_lead: { name: 'Sam' }, created_at: '2027-01-01T08:00:00Z',
    } }));
    expect(r.items[0].title).toBe('Payments failing'); expect(r.items[0].severity).toBe('sev1');
    expect(r.items[0].status).toBe('acknowledged'); expect(r.items[0].owner).toBe('Sam');
    const closed = parseImport(JSON.stringify({ incident: { id: 'INC2', name: 'Old', status: { name: 'Closed', category: 'closed' } } })).items[0];
    expect(closed.status).toBe('resolved');
  });
  it('terminal states map closed', () => {
    for (const s of ['cancelled', 'declined', 'merged', 'retracted', 'suppressed', 'completed', 'canceled'])
      expect(parseImport(`title,status\nX,${s}`).items[0].status).toBe('resolved');
  });
  it('envelopes, NDJSON, BOM, TSV, blank alias, spaced headers', () => {
    expect(parseImport('{"data":{"id":"A","title":"Solo"}}').items).toHaveLength(1);
    expect(parseImport('{"id":"A","title":"One"}\n{"id":"B","title":"Two"}').items).toHaveLength(2);
    expect(parseImport('\uFEFFid,title\nA,Bom').items[0].title).toBe('Bom');
    expect(parseImport('id\ttitle\tseverity\nA\tTabbed\tsev2').items[0].severity).toBe('sev2');
    const spaced = parseImport('Incident ID,Summary,Assigned To,Severity\nPD9,Spaced,Sam,sev3');
    expect(spaced.items[0].owner).toBe('Sam'); expect(spaced.items[0].id).toBe('PD9');
    const blank = parseImport(JSON.stringify([{ id: 'B1', title: '', summary: 'Real title', severity: '', priority: 'P2', owner: '', assignee: 'Priya' }])).items[0];
    expect(blank.title).toBe('Real title'); expect(blank.severity).toBe('sev2'); expect(blank.owner).toBe('Priya');
  });
  it('drops javascript:/credential links', () => {
    expect(safeUrl('javascript:alert(1)')).toBe('');
    expect(safeUrl('https://user:pass@example.com')).toBe('');
    expect(safeUrl('https://example.com/x')).toContain('example.com');
  });
});

describe('merge / dedupe', () => {
  const csv = 'title,severity,status,created_at,service\nAPI down,sev2,open,2027-01-01T09:00:00Z,api';
  it('no-ID same CSV twice adds 0 (stable content hash)', () => {
    const m1 = mergeItems([], parseImport(csv).items, NOW);
    expect(m1.added).toBe(1); expect(m1.items[0].id).toMatch(/^hash:/);
    const m2 = mergeItems(m1.items, parseImport(csv).items, NOW);
    expect(m2.added).toBe(0); expect(m2.items).toHaveLength(1); expect(m2.unchanged).toBe(1);
  });
  it('partial re-import preserves non-empty local fields', () => {
    const local = [item({ id: 'PD1', notes: 'keep me', owner: 'Sam', nextAction: 'Fail over' })];
    const inc = parseImport('id,title,status\nPD1,DB down,acknowledged').items;
    const m = mergeItems(local, inc, NOW);
    expect(m.items[0].status).toBe('acknowledged');
    expect(m.items[0].notes).toBe('keep me'); expect(m.items[0].owner).toBe('Sam');
    expect(m.items[0].nextAction).toBe('Fail over'); expect(m.items[0].severity).toBe('sev1');
  });
  it('older updated_at never overwrites or reopens; newer does', () => {
    const local = [item({ id: 'PD1', status: 'resolved', resolvedAt: '2027-01-01T11:00:00Z', updatedAt: '2027-01-01T11:00:00Z', title: 'DB down fixed' })];
    const older = parseImport(JSON.stringify([{ id: 'PD1', title: 'DB down', status: 'triggered', updated_at: '2027-01-01T10:00:00Z' }])).items;
    const m = mergeItems(local, older, NOW);
    expect(m.stale).toBe(1); expect(m.items[0].status).toBe('resolved'); expect(m.items[0].title).toBe('DB down fixed');
    const noTs = parseImport('id,title,status\nPD1,DB down,triggered').items;
    expect(mergeItems(local, noTs, NOW).items[0].status).toBe('resolved'); // no timestamp cannot reopen
    const newer = parseImport(JSON.stringify([{ id: 'PD1', title: 'DB down again', status: 'triggered', updated_at: '2027-01-01T11:30:00Z' }])).items;
    const m3 = mergeItems(local, newer, NOW);
    expect(m3.items[0].status).toBe('open'); expect(m3.items[0].resolvedAt).toBeNull();
  });
  it('preview diff counts', () => {
    const p = previewImport(stateOf([item({ id: 'PD1' })]), 'id,title,status\nPD1,DB down,acknowledged\nPD2,New thing,open', NOW);
    expect(p.merged.added).toBe(1); expect(p.merged.updated).toBe(1);
    expect(p.merged.changes.map(c => c.action)).toEqual(['updated', 'added']);
  });
  it('sample purged on merge', () => {
    const m = mergeItems(sampleState(NOW).items, parseImport(csv).items, NOW);
    expect(m.items.some(i => i.sample)).toBe(false);
  });
});

describe('completeness + draft', () => {
  it('sev1 gaps critical; resolved inverse clean; full record clean', () => {
    const bad = completeness([item({ nextAction: '', owner: '' })], NOW);
    expect(bad.filter(f => f.level === 'critical')).toHaveLength(2);
    expect(completeness([item({ status: 'resolved', nextAction: '', owner: '' })], NOW)).toHaveLength(0);
    expect(completeness([item({})], NOW)).toHaveLength(0);
  });
  it('sev3/4 owner/next-action warning; impact/mitigation/escalation/runbook/next-update', () => {
    const flags = completeness([item({ severity: 'sev3', owner: '', nextAction: '' })], NOW);
    expect(flags.filter(f => f.level === 'warning').length).toBeGreaterThanOrEqual(2);
    const hot = completeness([item({ impact: '', mitigation: '', escalation: '', runbook: '', nextUpdateAt: null })], NOW);
    for (const re of [/impact/, /mitigation/, /escalation/, /runbook/, /next-update/])
      expect(hot.some(f => re.test(f.reason))).toBe(true);
    const overdue = completeness([item({ nextUpdateAt: '2027-01-01T11:00:00Z' })], NOW);
    expect(overdue.some(f => f.level === 'critical' && /next update is overdue/.test(f.reason))).toBe(true);
  });
  it('unknown due not listed due; unknown/expired silence labelled separately', () => {
    const d = draft([
      item({ id: 'f1', kind: 'followup', severity: 'sev3', dueAt: null }),
      item({ id: 'f2', kind: 'followup', severity: 'sev3', dueAt: '2027-01-01T20:00:00Z' }),
      item({ id: 's1', kind: 'silence', severity: 'sev4', expiresAt: null }),
      item({ id: 's2', kind: 'silence', severity: 'sev4', expiresAt: '2027-01-01T11:00:00Z' }),
      item({ id: 's3', kind: 'silence', severity: 'sev4', expiresAt: '2027-01-01T20:00:00Z' }),
    ], NOW);
    expect(d.followUpsDue.map(i => i.id)).toEqual(['f2']);
    expect(d.followUpsUnknownDue.map(i => i.id)).toEqual(['f1']);
    expect(d.unknownExpirySilences.map(i => i.id)).toEqual(['s1']);
    expect(d.expiredSilences.map(i => i.id)).toEqual(['s2']);
    expect(d.expiringSilences.map(i => i.id)).toEqual(['s3']);
  });
  it('scheduled changes in window flagged + drafted', () => {
    const ch = item({ id: 'c1', kind: 'change', severity: 'sev3', scheduledAt: '2027-01-01T18:00:00Z', startedAt: '2027-01-01T18:00:00Z', owner: '' });
    expect(draft([ch], NOW).scheduledChanges.map(i => i.id)).toEqual(['c1']);
    expect(completeness([ch], NOW).some(f => /Scheduled change/.test(f.reason))).toBe(true);
    const far = item({ id: 'c2', kind: 'change', scheduledAt: '2027-01-05T18:00:00Z' });
    expect(draft([far], NOW).scheduledChanges).toHaveLength(0);
  });
  it('metrics null with only sample', () => {
    expect(metrics(sampleState(NOW).items, NOW)).toBeNull();
    expect(metrics([...sampleState(NOW).items, item({})], NOW)!.total).toBe(1);
  });
});

describe('sign-off + carry-forward', () => {
  it('from!=to, critical override required, pending->accepted immutable, carry increments', () => {
    const s = stateOf([item({ nextAction: '', owner: '' })]);
    expect(() => createHandoff(s, 'Sam', 'sam', '', 'reason', NOW)).toThrow(/different/);
    expect(() => createHandoff(s, 'Sam', 'Priya', '', '', NOW)).toThrow(/override/);
    const h = createHandoff(s, 'Sam', 'Priya', 'note', 'Priya aware', NOW);
    expect(h.status).toBe('pending'); expect(h.snapshot).toHaveLength(1); expect(h.criticalGaps).toBeGreaterThan(0);
    const s2 = { ...s, handoffs: [h] };
    // mutate live item: snapshot must not change
    s2.items[0] = { ...s2.items[0], title: 'Changed later' };
    expect(h.snapshot![0].title).toBe('DB down');
    const accepted = decideHandoff(s2, h.id, 'accepted', NOW + 60000);
    expect(accepted.handoffs[0].status).toBe('accepted');
    expect(accepted.items[0].carriedCount).toBe(1);
    expect(accepted.items[0].owner).toBe('Priya'); // carried to receiver
    expect(() => decideHandoff(accepted, h.id, 'declined', NOW)).toThrow(/already decided/);
    const declined = decideHandoff(s2, h.id, 'declined', NOW);
    expect(declined.items[0].carriedCount ?? 0).toBe(0);
  });
  it('sample-only sign-off refused', () => {
    expect(() => createHandoff(sampleState(NOW), 'Sam', 'Priya', '', 'x', NOW)).toThrow(/SAMPLE|real/);
  });
  it('markdown: status/age/due/notes/mitigation, resolved-during-shift, diff, narrative', () => {
    const open = item({ notes: 'pool exhausted', dueAt: '2027-01-02T00:00:00Z' });
    const resolved = item({ id: 'r1', title: 'Cache fixed', status: 'resolved', resolvedAt: '2027-01-01T11:00:00Z' });
    const s: State = { items: [open, resolved], rotation: [], handoffs: [], narrative: { summary: 'Busy shift', customerImpact: 'Slow checkout', risks: 'DB', asks: 'Watch pool' } };
    const h = createHandoff({ ...s, items: [item({})] }, 'Sam', 'Priya', '', '', NOW - 3600_000);
    const md = handoffMarkdown({ ...s, handoffs: [{ ...h, status: 'accepted', acceptedAt: h.createdAt }] }, 'Sam', 'Priya', NOW);
    for (const needle of ['status: open', '2h old', 'due:', 'pool exhausted', 'mitigation:', 'Resolved during shift', 'Cache fixed', 'Changes since last accepted handoff', 'Busy shift', 'Asks of next shift'])
      expect(md).toContain(needle);
    const smd = handoffMarkdown(sampleState(NOW), 'A', 'B', NOW);
    expect(smd).toContain('[SAMPLE DATA]');
    const hostile = handoffMarkdown(stateOf([item({ title: 'Bad [x](javascript:alert(1))', link: 'javascript:alert(1)' })]), 'Sam', 'Priya', NOW);
    expect(hostile).not.toContain('](javascript:');
  });
});

describe('rotation + ics', () => {
  const rot = [
    { id: 'r1', person: 'Sam', startsAt: '2027-01-01T00:00:00Z', endsAt: '2027-01-01T18:00:00Z', sample: false, source: 'manual', role: 'primary' as const },
    { id: 'r2', person: 'Priya', startsAt: '2027-01-01T20:00:00Z', endsAt: '2027-01-02T08:00:00Z', sample: false, source: 'manual', role: 'primary' as const },
  ];
  it('overlap/gap/secondary warnings', () => {
    const w = rotationWarnings(rot, NOW);
    expect(w.some(x => /gap/i.test(x))).toBe(true);
    expect(w.some(x => /secondary/i.test(x))).toBe(true);
    const overlap = rotationWarnings([...rot, { id: 'r3', person: 'Lee', startsAt: '2027-01-01T06:00:00Z', endsAt: '2027-01-01T22:00:00Z', sample: false, source: 'manual', role: 'primary' as const }], NOW);
    expect(overlap.some(x => /overlap/i.test(x))).toBe(true);
    expect(rotationStatus(rot, NOW).current?.person).toBe('Sam');
  });
  it('ics export: UTC Z, folded <=75 octets, no sample shifts', () => {
    const long = [{ id: 'r9', person: 'A'.repeat(120), startsAt: '2027-01-01T00:00:00Z', endsAt: '2027-01-01T12:00:00Z', sample: false, source: 'manual' }];
    const ics = rotationIcs([...long, ...sampleState(NOW).rotation]);
    expect(ics).toContain('DTSTART:20270101T000000Z');
    expect(ics).not.toContain('Sample Sam');
    for (const line of ics.split('\r\n')) expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    expect(foldIcsLine('X'.repeat(200)).split('\r\n')[1].startsWith(' ')).toBe(true);
  });
  it('ics import bounded recurrence, sample skipped, dedupe', () => {
    const ics = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:u1', 'DTSTART:20270102T000000Z', 'DTEND:20270102T120000Z',
      'SUMMARY:On-call: Sam', 'RRULE:FREQ=WEEKLY;COUNT=1000', 'END:VEVENT',
      'BEGIN:VEVENT', 'UID:u2', 'DTSTART:20270102T000000Z', 'DTEND:20270102T120000Z', 'SUMMARY:On-call: Sample Sam [SAMPLE]', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
    const r = parseIcsRotation(ics);
    expect(r.rotation.length).toBeLessThanOrEqual(104);
    expect(r.rotation.every(x => x.person === 'Sam')).toBe(true);
    expect(mergeRotation(r.rotation, r.rotation).added).toBe(0);
  });
});

describe('statuspage + quick actions + filter', () => {
  it('URL validation rejects private/credential/http', () => {
    expect(validateStatuspageUrl('https://status.example.com')).toBe('https://status.example.com/api/v2/summary.json');
    for (const bad of ['http://status.example.com', 'https://user:pass@status.example.com', 'https://localhost', 'https://192.168.1.1', 'https://10.0.0.5'])
      expect(() => validateStatuspageUrl(bad)).toThrow();
  });
  it('fetch parses incidents/maintenances/components with provenance; failure = unknown', async () => {
    const okFetch = async () => ({ ok: true, status: 200, json: async () => ({
      page: { name: 'Acme' },
      components: [{ id: 'c1', name: 'API', status: 'degraded_performance' }, { id: 'c2', name: 'Web', status: 'operational' }],
      incidents: [{ id: 'i1', name: 'API errors', impact: 'major', status: 'investigating', created_at: '2027-01-01T10:00:00Z', updated_at: '2027-01-01T11:00:00Z', shortlink: 'https://stspg.io/x' }],
      scheduled_maintenances: [{ id: 'm1', name: 'DB upgrade', impact: 'minor', status: 'scheduled', scheduled_for: '2027-01-01T20:00:00Z', created_at: '2027-01-01T09:00:00Z' }],
    }) }) as unknown as Response;
    const r = await fetchStatuspage('https://status.example.com', okFetch as typeof fetch, NOW);
    expect(r.ok).toBe(true); expect(r.items).toHaveLength(3);
    expect(r.items[0].source).toContain('Statuspage status.example.com checked');
    expect(r.items.find(i => i.kind === 'change')?.scheduledAt).toContain('20:00');
    const fail = await fetchStatuspage('https://status.example.com', (async () => { throw new Error('offline'); }) as typeof fetch, NOW);
    expect(fail.ok).toBe(false); expect(fail.items).toHaveLength(0); expect(fail.error).toMatch(/unknown/);
  });
  it('quick actions ack/resolve/snooze/assign; search/filter', () => {
    expect(applyQuickAction(item({}), 'ack', NOW).status).toBe('acknowledged');
    const res = applyQuickAction(item({}), 'resolve', NOW);
    expect(res.status).toBe('resolved'); expect(res.resolvedAt).toBe(new Date(NOW).toISOString());
    expect(applyQuickAction(item({}), 'snooze4h', NOW).snoozedUntil).toBe(new Date(NOW + 4 * 3600_000).toISOString());
    expect(applyQuickAction(item({}), 'ack', NOW, 'Priya').owner).toBe('Priya');
    expect(filterItems([item({}), item({ id: 'y', title: 'Cache', severity: 'sev3' })], 'cache', '', '', '')).toHaveLength(1);
    expect(filterItems([item({}), item({ id: 'y', status: 'resolved' })], '', '', 'open-all', '')).toHaveLength(1);
  });
});

describe('backup/sample hygiene', () => {
  it('round-trip preserves handoff snapshot/status/narrative/rotation role', () => {
    const h = createHandoff(stateOf([item({})]), 'Sam', 'Priya', '', '', NOW);
    const s: State = { items: [item({})], rotation: [{ id: 'r1', person: 'Sam', startsAt: '2027-01-01T00:00:00Z', endsAt: '2027-01-01T12:00:00Z', sample: false, source: 'manual', role: 'secondary' }], handoffs: [h], narrative: { summary: 'S', customerImpact: '', risks: '', asks: '' } };
    const back = importBackup(exportBackup(s));
    expect(back.handoffs[0].status).toBe('pending'); expect(back.handoffs[0].snapshot).toHaveLength(1);
    expect(back.rotation[0].role).toBe('secondary'); expect(back.narrative?.summary).toBe('S');
  });
  it('hostile backup redacted; mixed sample+real purged on normalize/export', () => {
    const back = importBackup(JSON.stringify({ state: { items: [{ id: 'z', title: 'key sk-1234567890abcdef leaked', link: 'javascript:x', severity: 'sev1', status: 'open' }], rotation: [], handoffs: [] } }));
    expect(back.items[0].title).not.toContain('sk-1234'); expect(back.items[0].link).toBe('');
    const mixed = normalizeState({ items: [...sampleState(NOW).items, item({})], rotation: sampleState(NOW).rotation, handoffs: [] });
    expect(mixed.items.some(i => i.sample)).toBe(false); expect(mixed.rotation).toHaveLength(0);
    expect(exportBackup({ items: [...sampleState(NOW).items, item({})], rotation: [], handoffs: [] })).not.toContain('SAMPLE —');
    const purged = purgeSample(sampleState(NOW));
    expect(purged.items).toHaveLength(0);
  });
});
