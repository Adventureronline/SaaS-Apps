import { describe, expect, it } from 'vitest';
import { addService, assess, blastRadius, chaseExport, diffServices, exportBackup, importBackup,
  mergeImport, metrics, ownerChase, parseDate, parseImport, safeLink, sampleState,
  singlePointOfKnowledge, staleReviews, type Service, type State } from './lib';

const NOW = new Date('2027-01-01T12:00:00Z');
const svc = (p: Partial<Service> & { name: string }): Service => ({
  id: p.name, ownerTeam: 'payments', ownerPerson: 'priya', ownerStatus: 'active',
  oncall: 'payments-oncall', tier: 'critical', lifecycle: 'active',
  repo: 'https://example.com/repo', runbook: 'https://example.com/runbook',
  dashboard: 'https://example.com/dash', dependencies: [], description: '', tags: [],
  lastReviewedAt: '2026-12-15T00:00:00Z', source: 'test', checkedAt: NOW.toISOString(), ...p,
});
const state = (...services: Service[]): State => ({ services });

describe('assess', () => {
  it('fully owned fresh service is covered with score 100', () => {
    const a = assess(svc({ name: 'api' }), NOW);
    expect(a.category).toBe('covered'); expect(a.score).toBe(100); expect(a.deductions).toEqual([]);
  });
  it('no owner is orphan with deductions listed', () => {
    const a = assess(svc({ name: 'cron', ownerTeam: '', ownerPerson: '' }), NOW);
    expect(a.category).toBe('orphan');
    expect(a.deductions.some(d => d.label.includes('No owner'))).toBe(true);
  });
  it('owner who left is not effective ownership (orphan, not covered)', () => {
    const a = assess(svc({ name: 'api', ownerTeam: '', ownerStatus: 'left' }), NOW);
    expect(a.category).toBe('orphan'); expect(a.effectiveOwner).toBe('');
    expect(a.deductions[0].label).toContain('has left');
  });
  it('team ownership survives a departed person only if team is the owner record', () => {
    // ownerStatus applies to the named owner record; left + team still flags.
    const a = assess(svc({ name: 'api', ownerStatus: 'left' }), NOW);
    expect(a.category).toBe('orphan');
  });
  it('deprecated inverse: no owner on deprecated is excluded, never orphan', () => {
    const a = assess(svc({ name: 'old', lifecycle: 'deprecated', ownerTeam: '', ownerPerson: '', oncall: '' }), NOW);
    expect(a.category).toBe('deprecated'); expect(a.score).toBeNull();
  });
  it('unknown tier is unknown with null score, never covered or assumed low', () => {
    const a = assess(svc({ name: 'mystery', tier: 'unknown' }), NOW);
    expect(a.category).toBe('unknown'); expect(a.score).toBeNull();
    expect(a.deductions.some(d => d.label.includes('never assumed low'))).toBe(true);
  });
  it('unknown lifecycle is unknown', () => {
    expect(assess(svc({ name: 'x', lifecycle: 'unknown' }), NOW).category).toBe('unknown');
  });
  it('missing oncall / stale review / missing runbook is at-risk with points', () => {
    const a = assess(svc({ name: 'api', oncall: '', runbook: '', lastReviewedAt: '2026-01-01T00:00:00Z' }), NOW);
    expect(a.category).toBe('at-risk');
    expect(a.score).toBe(100 - 25 - 15 - 15);
  });
  it('unknown review date deducts, never reads fresh', () => {
    const a = assess(svc({ name: 'api', lastReviewedAt: null }), NOW);
    expect(a.category).toBe('at-risk'); expect(a.reviewAgeDays).toBeNull();
  });
});

describe('metrics / spok / stale / blast', () => {
  it('sample-only metrics are null, never zero', () => {
    expect(metrics(sampleState(NOW), NOW)).toBeNull();
  });
  it('coverage excludes deprecated; all-deprecated coverage is null not 0', () => {
    const m = metrics(state(svc({ name: 'a' }), svc({ name: 'b', lifecycle: 'deprecated', ownerTeam: '' })), NOW)!;
    expect(m.coverage).toBe(100); expect(m.eligible).toBe(1);
    const m2 = metrics(state(svc({ name: 'b', lifecycle: 'deprecated' })), NOW)!;
    expect(m2.coverage).toBeNull();
  });
  it('single point of knowledge: 3 critical/high, departed and deprecated excluded', () => {
    const s = state(
      svc({ name: 'a' }), svc({ name: 'b' }), svc({ name: 'c', tier: 'high' }),
      svc({ name: 'd', tier: 'low' }),
      svc({ name: 'e', ownerPerson: 'gone', ownerStatus: 'left' }),
      svc({ name: 'f', ownerPerson: 'gone', ownerStatus: 'left' }),
      svc({ name: 'g', ownerPerson: 'gone', ownerStatus: 'left' }),
    );
    const spok = singlePointOfKnowledge(s);
    expect(spok).toHaveLength(1); expect(spok[0].person).toBe('priya');
    expect(spok[0].services).toHaveLength(3);
  });
  it('stale reviews include unknown dates first, exclude deprecated', () => {
    const s = state(svc({ name: 'fresh' }), svc({ name: 'never', lastReviewedAt: null }),
      svc({ name: 'old', lastReviewedAt: '2025-01-01T00:00:00Z' }),
      svc({ name: 'dep', lifecycle: 'deprecated', lastReviewedAt: null }));
    expect(staleReviews(s, NOW).map(x => x.service.name)).toEqual(['never', 'old']);
  });
  it('blast radius is transitive and cycle-safe, unresolved deps listed', () => {
    const s = state(
      svc({ name: 'db' }),
      svc({ name: 'api', dependencies: ['db'] }),
      svc({ name: 'web', dependencies: ['api', 'ghost'] }),
      svc({ name: 'loop', dependencies: ['web'] }),
      svc({ name: 'web2', dependencies: ['loop'] }),
    );
    const b = blastRadius(s, 'db');
    expect(b.direct.map(x => x.name)).toEqual(['api']);
    expect(b.transitive.map(x => x.name).sort()).toEqual(['api', 'loop', 'web', 'web2']);
    expect(b.unresolved).toEqual(['ghost']);
  });
  it('owner chase puts orphans first and skips covered/deprecated', () => {
    const s = state(svc({ name: 'ok' }),
      svc({ name: 'orphan', ownerTeam: '', ownerPerson: '', oncall: '' }),
      svc({ name: 'risky', oncall: '' }),
      svc({ name: 'dep', lifecycle: 'deprecated', ownerTeam: '', ownerPerson: '' }));
    const chase = ownerChase(s, NOW);
    expect(chase[0].owner).toContain('orphan');
    expect(chase.flatMap(g => g.services.map(x => x.name)).sort()).toEqual(['orphan', 'risky']);
  });
});

describe('import', () => {
  it('Backstage catalog-info JSON: group owner, dependsOn refs, github slug, links', () => {
    const text = JSON.stringify({ entities: [{
      kind: 'Component',
      metadata: { name: 'payments-api', description: 'Pay', tags: ['money'],
        annotations: { 'github.com/project-slug': 'acme/payments', 'owneratlas/tier': 'critical',
          'owneratlas/oncall': 'pay-oncall', 'owneratlas/last-reviewed': '2026-12-01' },
        links: [{ url: 'https://example.com/runbook', title: 'Runbook' },
          { url: 'https://example.com/dash', title: 'Grafana dashboard' }] },
      spec: { type: 'service', lifecycle: 'production', owner: 'group:default/payments',
        dependsOn: ['component:default/ledger-db', 'resource:default/queue'] },
    }] });
    const r = parseImport(text, 'import:catalog.json');
    expect(r.services).toHaveLength(1);
    const s = r.services[0];
    expect(s.ownerTeam).toBe('payments'); expect(s.tier).toBe('critical');
    expect(s.lifecycle).toBe('active'); expect(s.oncall).toBe('pay-oncall');
    expect(s.repo).toBe('https://github.com/acme/payments');
    expect(s.runbook).toBe('https://example.com/runbook');
    expect(s.dependencies).toEqual(['ledger-db', 'queue']);
    expect(assess(s, NOW).category).toBe('covered');
  });
  it('Backstage user owner becomes person; missing tier stays unknown', () => {
    const r = parseImport(JSON.stringify([{ metadata: { name: 'svc' },
      spec: { lifecycle: 'experimental', owner: 'user:default/sam' } }]));
    expect(r.services[0].ownerPerson).toBe('sam');
    expect(r.services[0].tier).toBe('unknown');
    expect(assess(r.services[0], NOW).category).toBe('unknown');
  });
  it('CSV aliases, owner_left, unsafe links dropped with reasons, bad rows counted', () => {
    const csv = ['Service Name,Team,Owner Left,On Call,Criticality,Status,Repo,Runbook,Last Reviewed',
      'api,payments,,pay-oncall,tier-1,production,https://example.com/r,javascript:alert(1),2026-12-01',
      ',payments,,x,high,active,,,',
      'gone-svc,,yes,ops,critical,active,https://user:pass@example.com/r,,2026-12-01'].join('\n');
    const r = parseImport(csv);
    expect(r.services).toHaveLength(2); expect(r.skipped).toBe(1);
    expect(r.services[0].tier).toBe('high'); expect(r.services[0].runbook).toBe('');
    expect(r.reasons.some(x => x.includes('runbook link dropped'))).toBe(true);
    expect(r.services[1].ownerStatus).toBe('left'); expect(r.services[1].repo).toBe('');
    expect(assess(r.services[1], NOW).category).toBe('orphan');
  });
  it('secret fields dropped, secret values redacted, duplicates deduped', () => {
    const r = parseImport(JSON.stringify([
      { name: 'api', owner: 'payments', api_key: 'whatever', description: 'token sk-abcdefgh12345678 here' },
      { name: 'API', owner: 'payments' },
    ]));
    expect(r.services).toHaveLength(1); expect(r.duplicates).toBe(1);
    expect(r.redacted).toBeGreaterThan(0);
    expect(JSON.stringify(r.services)).not.toContain('sk-abcdefgh');
  });
  it('safeLink only allows http/https without credentials', () => {
    expect(safeLink('https://example.com/x')).toContain('example.com');
    expect(safeLink('javascript:alert(1)')).toBe('');
    expect(safeLink('https://u:p@example.com/')).toBe('');
    expect(safeLink('not a url')).toBe('');
  });
  it('parseDate rejects impossible dates, accepts offsets', () => {
    expect(parseDate('2027-02-31')).toBeNull();
    expect(parseDate('2027-01-01T00:30:00+05:30')).not.toBeNull();
  });
});

describe('merge / backup / export', () => {
  it('re-import diff and partial import never deletes; full snapshot does', () => {
    const cur = state(svc({ name: 'api' }), svc({ name: 'db' }));
    const incoming = [svc({ name: 'api', oncall: 'new-oncall' }), svc({ name: 'web' })];
    const diff = diffServices(cur.services, incoming);
    expect(diff.added).toEqual(['web']); expect(diff.changed).toEqual(['api']);
    expect(diff.removed).toEqual(['db']);
    expect(mergeImport(cur, incoming).state.services.map(x => x.name).sort()).toEqual(['api', 'db', 'web']);
    expect(mergeImport(cur, incoming, true).state.services.map(x => x.name).sort()).toEqual(['api', 'web']);
  });
  it('first real add purges sample', () => {
    const next = addService(sampleState(NOW), svc({ name: 'real' }));
    expect(next.services).toHaveLength(1); expect(next.services[0].sample).toBeUndefined();
  });
  it('backup round-trip excludes sample and sanitizes hostile rows', () => {
    const s = state(svc({ name: 'api' }), { ...svc({ name: 'SAMPLE-x' }), sample: true });
    const text = exportBackup(s);
    expect(text).not.toContain('SAMPLE-x');
    const restored = importBackup(text)!;
    expect(restored.services.map(x => x.name)).toEqual(['api']);
    const hostile = importBackup(JSON.stringify({ services: [
      { name: 'evil', repo: 'javascript:alert(1)', tier: 'bogus', lifecycle: 'bogus',
        description: 'sk-abcdefgh12345678' },
      { name: 'sk-abcdefgh12345678' },
    ] }))!;
    expect(hostile.services).toHaveLength(1);
    expect(hostile.services[0].repo).toBe('');
    expect(hostile.services[0].tier).toBe('unknown');
    expect(JSON.stringify(hostile)).not.toContain('sk-abcdefgh12345678');
  });
  it('chase export escapes markdown and excludes sample/covered', () => {
    const s = state(svc({ name: 'ok' }),
      svc({ name: 'bad|name', ownerTeam: '', ownerPerson: '', oncall: '' }),
      { ...svc({ name: 'SAMPLE-y', ownerTeam: '' }), sample: true });
    const md = chaseExport(s, NOW);
    expect(md).toContain('bad\\|name');
    expect(md).not.toContain('SAMPLE-y');
    expect(md).not.toContain('**ok**');
  });
});
