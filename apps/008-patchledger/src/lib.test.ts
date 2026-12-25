import { describe, it, expect } from 'vitest';
import { DEFAULT_POLICY, verdict, fleetStats, matchEol, cycleCandidates, parseCsv, previewImport, chaseCsv, makeSnapshot, samples, DAY, type Device } from './lib';

const NOW = Date.parse('2026-12-25T12:00:00Z');
const d = (days: number) => new Date(NOW - days * DAY).toISOString().slice(0, 10);
const dev = (o: Partial<Device>): Device => ({
  id: Math.random().toString(), hostname: 'H1', serial: 'S1', owner: 'A', dept: 'IT', location: 'HQ',
  os: 'windows', osVersion: '11 24H2', lastPatch: d(2), pending: 0, rebootPending: false, rebootSince: '',
  lastCheckin: d(0), criticality: 'normal', ring: 'broad', patchClass: 'standard', exempt: false, exemptReason: '', ...o,
});
const P = DEFAULT_POLICY;

describe('compliance states', () => {
  it('compliant / due-soon / overdue by policy class', () => {
    expect(verdict(dev({}), P, NOW).state).toBe('compliant');
    expect(verdict(dev({ lastPatch: d(12) }), P, NOW).state).toBe('due-soon');
    expect(verdict(dev({ lastPatch: d(20) }), P, NOW).state).toBe('overdue');
    expect(verdict(dev({ lastPatch: d(8), patchClass: 'critical' }), P, NOW).state).toBe('overdue'); // 7d critical
    expect(verdict(dev({ lastPatch: d(20), patchClass: 'routine' }), P, NOW).state).toBe('compliant'); // 30d routine
  });
  it('reboot pending past grace is not compliant; within grace is', () => {
    expect(verdict(dev({ rebootPending: true, rebootSince: d(6) }), P, NOW).state).toBe('reboot-pending');
    expect(verdict(dev({ rebootPending: true, rebootSince: d(1) }), P, NOW).state).toBe('compliant');
  });
  it('stale and missing are never compliant', () => {
    expect(verdict(dev({ lastCheckin: d(20) }), P, NOW).state).toBe('stale');
    expect(verdict(dev({ lastCheckin: '' }), P, NOW).state).toBe('unknown');
    expect(verdict(dev({ lastPatch: '' }), P, NOW).state).toBe('unknown');
  });
  it('EOL and exempt explicit', () => {
    const eol = { product: 'windows', cycle: '10-22h2', eol: '2025-10-14', latest: '', fetchedAt: '' };
    expect(verdict(dev({ osVersion: '10 22H2' }), P, NOW, eol).state).toBe('eol');
    expect(verdict(dev({ exempt: true, lastPatch: d(300) }), P, NOW).state).toBe('exempt');
  });
});

describe('fleet math', () => {
  it('% compliant eligible excludes exempt, includes stale/unknown in denominator', () => {
    const fleet = [dev({}), dev({ lastPatch: d(12) }), dev({ lastPatch: d(40) }), dev({ lastCheckin: '' }), dev({ exempt: true })];
    const s = fleetStats(fleet, P, NOW, {});
    expect(s.eligible).toBe(4); expect(s.compliant).toBe(2); expect(s.pct).toBe(50); expect(s.exempt).toBe(1);
    expect(s.byOs.windows.pct).toBe(50);
  });
  it('aging buckets and snapshot trend record policy', () => {
    const s = fleetStats([dev({ lastPatch: d(3) }), dev({ lastPatch: d(45) }), dev({ lastPatch: '' })], P, NOW, {});
    expect(s.aging.find(a => a.label === '0–7d')!.n).toBe(1);
    expect(s.aging.find(a => a.label === '31–60d')!.n).toBe(1);
    expect(s.aging.find(a => a.label === 'unknown')!.n).toBe(1);
    const snap = makeSnapshot([dev({})], P, NOW, {}, 'test');
    expect(snap.pct).toBe(100); expect(snap.policy.standardDays).toBe(14);
  });
});

describe('endoflife mapping', () => {
  it('cycle candidates for real version strings', () => {
    expect(cycleCandidates('windows', '11 24H2')).toContain('11-24h2-w');
    expect(cycleCandidates('windows', 'Windows 10 22H2')).toContain('10-22h2');
    expect(cycleCandidates('ubuntu', '24.04.5')).toEqual(['24.04']);
    expect(cycleCandidates('macos', '15.8')).toEqual(['15']);
    expect(cycleCandidates('android', '12.1')).toEqual(['12.1', '12']);
    expect(cycleCandidates('windows', '11')).toEqual([]); // unknown stays unknown
  });
  it('matchEol parses real-shaped cycles, eol false = supported', () => {
    const cycles = [{ cycle: '11-24h2-w', eol: '2026-10-13', latest: '10.0.26100' }, { cycle: '15', eol: false, latest: '15.8.5' }];
    expect(matchEol('windows', '11 24H2', cycles, 'x')!.eol).toBe('2026-10-13');
    expect(matchEol('macos', '15.8', cycles, 'x')!.eol).toBeNull();
    expect(matchEol('linux', '6.8', cycles, 'x')).toBeNull();
  });
});

describe('CSV import/export', () => {
  it('Intune-style headers, dedupe hostname+serial, update vs add', () => {
    const csv = 'DeviceName,SerialNumber,PrimaryUser,OS,OSVersion,LastPatchDate,LastSync,PendingUpdates\nLT-1,ABC,Alice,Windows,11 24H2,2026-12-20,2026-12-25,0\nLT-1,ABC,Alice,Windows,11 24H2,2026-12-20,2026-12-25,0\nLT-2,XYZ,Bob,macOS,15.8,20/12/2026,25/12/2026,3';
    const rows = parseCsv(csv);
    const existing = [dev({ hostname: 'LT-1', serial: 'ABC' })];
    const prev = previewImport(rows, existing);
    expect(prev.update.length).toBe(1); expect(prev.add.length).toBe(1); expect(prev.skipped).toBe(1);
    expect(prev.add[0].os).toBe('macos'); expect(prev.add[0].lastPatch).toBe('2026-12-20');
  });
  it('chase list excludes compliant/exempt, formula-neutralized', () => {
    const out = chaseCsv([dev({}), dev({ hostname: 'LT-9', owner: '=cmd', lastPatch: d(40) })], P, NOW, {});
    expect(out).toContain('LT-9'); expect(out).toContain("'=cmd"); expect(out).not.toContain('H1,');
  });
  it('samples labelled and mixed states', () => {
    const s = samples(NOW);
    expect(s.every(x => x.sample)).toBe(true);
    const states = new Set(s.map(x => verdict(x, P, NOW).state));
    expect(states.has('compliant')).toBe(true); expect(states.has('overdue')).toBe(true); expect(states.has('unknown')).toBe(true);
  });
});
