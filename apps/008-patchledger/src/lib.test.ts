import { describe, it, expect } from 'vitest';
import { DEFAULT_POLICY, verdict, fleetStats, matchEol, cycleCandidates, parseCsv, previewImport, chaseCsv, makeSnapshot, samples, resolveEol, productFor, pickStoredState, normDate, rowToDevice, templateCsv, DAY, type Device, type EolLookup } from './lib';

const NOW = Date.parse('2026-12-25T12:00:00Z');
const d = (days: number) => new Date(NOW - days * DAY).toISOString().slice(0, 10);
const dev = (o: Partial<Device>): Device => ({
  id: Math.random().toString(), hostname: 'H1', serial: 'S1', owner: 'A', dept: 'IT', location: 'HQ',
  os: 'windows', osVersion: '11 24H2', lastPatch: d(2), pending: 0, rebootPending: false, rebootSince: '',
  lastCheckin: d(0), criticality: 'normal', ring: 'broad', patchClass: 'standard', exempt: false, exemptReason: '', ...o,
});
const P = DEFAULT_POLICY;
// Checked lifecycle: Windows 11 25H2 supported until 2027-10-12.
const OK: EolLookup = { product: 'windows', cycle: '11-25h2-w', eol: '2027-10-12', latest: '10.0.26200', fetchedAt: '2026-12-25' };
const okMap = (ds: Device[]) => Object.fromEntries(ds.map(x => [x.id, OK]));

describe('compliance states', () => {
  it('compliant / due-soon / overdue by policy class', () => {
    expect(verdict(dev({}), P, NOW, OK).state).toBe('compliant');
    expect(verdict(dev({ lastPatch: d(12) }), P, NOW, OK).state).toBe('due-soon');
    expect(verdict(dev({ lastPatch: d(20) }), P, NOW, OK).state).toBe('overdue');
    expect(verdict(dev({ lastPatch: d(8), patchClass: 'critical' }), P, NOW, OK).state).toBe('overdue'); // 7d critical
    expect(verdict(dev({ lastPatch: d(20), patchClass: 'routine' }), P, NOW, OK).state).toBe('compliant'); // 30d routine
  });
  it('reboot pending past grace is not compliant; within grace is', () => {
    expect(verdict(dev({ rebootPending: true, rebootSince: d(6) }), P, NOW, OK).state).toBe('reboot-pending');
    expect(verdict(dev({ rebootPending: true, rebootSince: d(1) }), P, NOW, OK).state).toBe('compliant');
  });
  it('stale and missing are never compliant', () => {
    expect(verdict(dev({ lastCheckin: d(20) }), P, NOW, OK).state).toBe('stale');
    expect(verdict(dev({ lastCheckin: '' }), P, NOW, OK).state).toBe('unknown');
    expect(verdict(dev({ lastPatch: '' }), P, NOW, OK).state).toBe('unknown');
  });
  it('EOL and exempt explicit', () => {
    const eol = { product: 'windows', cycle: '10-22h2', eol: '2025-10-14', latest: '', fetchedAt: '' };
    expect(verdict(dev({ osVersion: '10 22H2' }), P, NOW, eol).state).toBe('eol');
    expect(verdict(dev({ exempt: true, lastPatch: d(300) }), P, NOW, OK).state).toBe('exempt');
  });
});

describe('fleet math', () => {
  it('% compliant eligible excludes exempt, includes stale/unknown in denominator', () => {
    const fleet = [dev({}), dev({ lastPatch: d(12) }), dev({ lastPatch: d(40) }), dev({ lastCheckin: '' }), dev({ exempt: true })];
    const s = fleetStats(fleet, P, NOW, okMap(fleet));
    expect(s.eligible).toBe(4); expect(s.compliant).toBe(2); expect(s.pct).toBe(50); expect(s.exempt).toBe(1);
    expect(s.byOs.windows.pct).toBe(50);
  });
  it('aging buckets and snapshot trend record policy', () => {
    const agingFleet = [dev({ lastPatch: d(3) }), dev({ lastPatch: d(45) }), dev({ lastPatch: '' })];
    const s = fleetStats(agingFleet, P, NOW, okMap(agingFleet));
    expect(s.aging.find(a => a.label === '0–7d')!.n).toBe(1);
    expect(s.aging.find(a => a.label === '31–60d')!.n).toBe(1);
    expect(s.aging.find(a => a.label === 'unknown')!.n).toBe(1);
    const one = [dev({})]; const snap = makeSnapshot(one, P, NOW, okMap(one), 'test');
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
    const chaseFleet = [dev({}), dev({ hostname: 'LT-9', owner: '=cmd', lastPatch: d(40) })];
    const out = chaseCsv(chaseFleet, P, NOW, okMap(chaseFleet));
    expect(out).toContain('LT-9'); expect(out).toContain("'=cmd"); expect(out).not.toContain('H1,');
  });
  it('samples labelled and mixed states', () => {
    const s = samples(NOW);
    expect(s.every(x => x.sample)).toBe(true);
    const states = new Set(s.map(x => verdict(x, P, NOW, OK).state));
    expect(states.has('compliant')).toBe(true); expect(states.has('overdue')).toBe(true); expect(states.has('unknown')).toBe(true);
    expect(states.has('due-soon')).toBe(true); expect(states.has('stale')).toBe(true);
    expect(states.has('reboot-pending')).toBe(true); expect(states.has('exempt')).toBe(true);
    // relative dates: same mix a month later, realistic size/owners
    const later = samples(NOW + 30 * DAY);
    expect(later.length).toBeGreaterThanOrEqual(16);
    expect(new Set(later.map(x => verdict(x, P, NOW + 30 * DAY, OK).state))).toEqual(states);
    expect(s.some(x => x.owner.includes('Example'))).toBe(false);
  });
});

describe('denominator + EOL honesty', () => {
  it('empty and all-exempt fleets are 0%, never 100%', () => {
    expect(fleetStats([], P, NOW, {}).pct).toBe(0);
    const ex = [dev({ exempt: true })];
    const st = fleetStats(ex, P, NOW, okMap(ex));
    expect(st.eligible).toBe(0); expect(st.pct).toBe(0);
  });
  it('unchecked / unmatched / stale-cache lifecycle blocks compliant, not overdue', () => {
    expect(verdict(dev({}), P, NOW).state).toBe('unknown'); // never checked
    expect(verdict(dev({}), P, NOW, 'unchecked').state).toBe('unknown');
    expect(verdict(dev({ osVersion: '11' }), P, NOW, null).state).toBe('unknown'); // unmatched version
    expect(verdict(dev({}), P, NOW, 'stale-cache').state).toBe('unknown');
    expect(verdict(dev({ lastPatch: d(40) }), P, NOW, 'unchecked').state).toBe('overdue'); // known fact wins
    expect(verdict(dev({ os: 'linux', osVersion: '6.8' }), P, NOW, null).state).toBe('compliant'); // no source exists
  });
  it('EOL date itself is the last supported day', () => {
    const eolToday = { product: 'windows', cycle: '11-24h2-w', eol: '2026-12-25', latest: '', fetchedAt: '' };
    expect(verdict(dev({}), P, NOW, eolToday).state).toBe('compliant');
    expect(verdict(dev({}), P, NOW + DAY, eolToday).state).toBe('eol');
  });
  it('future patch/check-in dates are unknown, aging does not crash', () => {
    expect(verdict(dev({ lastPatch: d(-10) }), P, NOW, OK).state).toBe('unknown');
    expect(verdict(dev({ lastCheckin: d(-10) }), P, NOW, OK).state).toBe('unknown');
    const f = [dev({ lastPatch: d(-10) })];
    expect(fleetStats(f, P, NOW, okMap(f)).aging.find(a => a.label === 'unknown')!.n).toBe(1);
  });
  it('resolveEol: missing cache unchecked, stale cache, stale-but-EOL still EOL', () => {
    const cycles = [{ cycle: '11-25h2-w', eol: '2027-10-12' }, { cycle: '10-22h2', eol: '2025-10-14' }];
    expect(resolveEol(dev({ osVersion: '11 25H2' }), {}, NOW)).toBe('unchecked');
    expect(resolveEol(dev({ osVersion: '11 25H2' }), { windows: { at: '2026-12-24', cycles } }, NOW)).toMatchObject({ cycle: '11-25h2-w' });
    expect(resolveEol(dev({ osVersion: '11 25H2' }), { windows: { at: '2026-10-01', cycles } }, NOW)).toBe('stale-cache');
    expect(resolveEol(dev({ osVersion: '10 22H2' }), { windows: { at: '2026-10-01', cycles } }, NOW)).toMatchObject({ eol: '2025-10-14' });
    expect(resolveEol(dev({ os: 'linux' }), {}, NOW)).toBeNull();
  });
  it('storage migration picks legacy once, new key wins', () => {
    expect(pickStoredState(null, '{"a":1}')).toEqual({ raw: '{"a":1}', migrated: true });
    expect(pickStoredState('{"b":2}', '{"a":1}')).toEqual({ raw: '{"b":2}', migrated: false });
    expect(pickStoredState(null, null)).toEqual({ raw: null, migrated: false });
  });
});

describe('CSV robustness', () => {
  it('semicolon + BOM exports parse', () => {
    const rows = parseCsv('\uFEFFhostname;os;osVersion;lastPatch;lastCheckin\nLT-1;Windows;11 25H2;2026-12-20;2026-12-25');
    expect(rows).toHaveLength(1); expect(rows[0].hostname).toBe('LT-1');
    expect(rowToDevice(rows[0])!.osVersion).toBe('11 25H2');
  });
  it('invalid calendar dates rejected, not stored', () => {
    expect(normDate('2026-13-45')).toBe('');
    expect(normDate('31/02/2026')).toBe('');
    expect(normDate('20/12/2026')).toBe('2026-12-20');
  });
  it('version folded into OS column is recovered; placeholder serial cleared', () => {
    const d1 = rowToDevice({ hostname: 'LT-2', os: 'Windows 11 24H2', serialnumber: 'N/A' })!;
    expect(d1.os).toBe('windows'); expect(d1.osVersion).toContain('24H2'); expect(d1.serial).toBe('');
    const d2 = rowToDevice({ hostname: 'MB-1', os: 'macOS 15.8' })!;
    expect(d2.os).toBe('macos'); expect(d2.osVersion).toBe('15.8');
  });
  it('sparse update does not wipe known fields; serial change warns', () => {
    const existing = [dev({ hostname: 'LT-1', serial: 'ABC', owner: 'Alice', lastPatch: d(2) })];
    const prev = previewImport(parseCsv('hostname,serial,lastCheckin\nLT-1,ABC,' + d(0)), existing);
    expect(prev.update[0].owner).toBe('Alice'); expect(prev.update[0].lastPatch).toBe(d(2));
    const prev2 = previewImport(parseCsv('hostname,serial\nLT-1,NEW999'), existing);
    expect(prev2.add).toHaveLength(1); expect(prev2.warnings.join(' ')).toContain('different serial');
  });
  it('boolean spellings and negative pending', () => {
    const d1 = rowToDevice({ hostname: 'LT-3', rebootpending: 'Pending reboot', pendingupdates: '-4' })!;
    expect(d1.rebootPending).toBe(true); expect(d1.pending).toBe(0);
  });
  it('template dates are relative to today', () => {
    const t = templateCsv(NOW);
    expect(t).toContain(d(3)); expect(t).toContain(d(0));
  });
});

describe('live EOL mapping audit (Dec 2026 cycles)', () => {
  it('current real versions map to their cycles', () => {
    expect(cycleCandidates('windows', '11 26H2')[0]).toBe('11-26h2-w');
    expect(cycleCandidates('windows', 'Windows 11 Pro, version 25H2')[0]).toBe('11-25h2-w');
    expect(cycleCandidates('macos', '27.3.1')).toEqual(['27']);
    expect(cycleCandidates('ios', '27.3.1')).toEqual(['27']);
    expect(cycleCandidates('android', '17')).toEqual(['17']);
    expect(cycleCandidates('ubuntu', '26.04.1 LTS')).toEqual(['26.04']);
  });
  it('edition changes EOL: enterprise / LTSC / IoT are not workstation', () => {
    expect(cycleCandidates('windows', '11 24H2 Enterprise')[0]).toBe('11-24h2-e');
    expect(cycleCandidates('windows', '11 24H2 LTSC')[0]).toBe('11-24h2-e-lts');
    expect(cycleCandidates('windows', '10 21H2 IoT Enterprise LTSC')[0]).toBe('10-21h2-iot-lts');
    expect(cycleCandidates('windows', '11 24H2')[0]).toBe('11-24h2-w'); // unknown edition = earliest EOL
  });
  it('build-only Windows exports map via build number', () => {
    expect(cycleCandidates('windows', '10.0.26100')[0]).toBe('11-24h2-w');
    expect(cycleCandidates('windows', '26200.2605')[0]).toBe('11-25h2-w');
    expect(cycleCandidates('windows', '19045')[0]).toBe('10-22h2-w');
  });
  it('Windows Server / iPadOS / Debian get their own products', () => {
    expect(productFor('windows', 'Server 2022')).toBe('windows-server');
    expect(cycleCandidates('windows', 'Server 2022')).toEqual(['2022']);
    expect(cycleCandidates('windows', 'Windows Server 2019')).toEqual(['2019']);
    expect(productFor('ios', 'iPadOS 18.7')).toBe('ipados');
    expect(productFor('linux', 'Debian 12.15')).toBe('debian');
    expect(cycleCandidates('linux', 'Debian bookworm')).toEqual(['12']);
    expect(productFor('linux', '6.8')).toBeNull();
    const srv = rowToDevice({ hostname: 'SRV-1', os: 'Windows Server 2022' })!;
    expect(srv.osVersion).toContain('Server'); expect(productFor(srv.os, srv.osVersion)).toBe('windows-server');
  });
  it('macOS 10.15, codenames and Android API levels', () => {
    expect(cycleCandidates('macos', '10.15.8')).toEqual(['10.15']);
    expect(cycleCandidates('macos', 'Sequoia 15.7')).toEqual(['15']);
    expect(cycleCandidates('ubuntu', 'Noble Numbat')).toEqual(['24.04']);
    expect(cycleCandidates('android', 'API 35')).toEqual(['15']);
    expect(cycleCandidates('android', '15.0')).toEqual(['15']);
  });
});
