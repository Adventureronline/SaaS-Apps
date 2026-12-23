import { describe, expect, it } from 'vitest';
import {
  daysUntil, bandFor, countdownText, cleanVersion, parsePackageJson, parseRequirements,
  toCsv, csvToImportRows, parseSunsetHeaders, headerDateToISO, eolSlugFor, matchCycle, eolDateOf, Tracked,
} from './lib';

describe('countdown math', () => {
  it('exact days, including past and leap years', () => {
    expect(daysUntil('2027-01-22', '2026-12-23')).toBe(30);
    expect(daysUntil('2026-12-23', '2026-12-23')).toBe(0);
    expect(daysUntil('2026-12-14', '2026-12-23')).toBe(-9);
    expect(daysUntil('2028-03-01', '2028-02-01')).toBe(29); // leap Feb
    expect(daysUntil('', '2026-12-23')).toBeNull();
    expect(daysUntil('soon', '2026-12-23')).toBeNull();
  });
  it('bands at boundaries', () => {
    const at = (sunsetDate: string) => bandFor({ sunsetDate, status: 'watching' }, '2026-12-23');
    expect(at('2026-12-22')).toBe('sunset');
    expect(at('2027-01-22')).toBe('critical'); // 30
    expect(at('2027-01-23')).toBe('soon');     // 31
    expect(at('2027-03-23')).toBe('soon');     // 90
    expect(at('2027-03-24')).toBe('watch');    // 91
    expect(at('2028-06-01')).toBe('calm');
    expect(at('')).toBe('unknown');
    expect(bandFor({ sunsetDate: '2026-01-01', status: 'done' }, '2026-12-23')).toBe('calm');
  });
  it('countdown text', () => {
    expect(countdownText({ sunsetDate: '2026-12-24' }, '2026-12-23')).toBe('sunsets tomorrow');
    expect(countdownText({ sunsetDate: '' }, '2026-12-23')).toBe('sunset date unknown');
  });
});

describe('package.json import', () => {
  it('extracts deps, devDeps, scoped names, engines.node', () => {
    const rows = parsePackageJson(JSON.stringify({
      engines: { node: '>=20.11' },
      dependencies: { react: '^19.1.0', '@capacitor/core': '^7.4.0' },
      devDependencies: { vite: '~6.3.0' },
    }));
    expect(rows.map(r => [r.name, r.version])).toEqual([
      ['Node.js', '20.11'], ['react', '19.1.0'], ['@capacitor/core', '7.4.0'], ['vite', '6.3.0'],
    ]);
    expect(rows[2].provider).toBe('capacitor');
    expect(rows[3].notes).toContain('devDependency');
  });
  it('throws on invalid JSON', () => {
    expect(() => parsePackageJson('{nope')).toThrow();
  });
});

describe('requirements.txt import', () => {
  it('parses pins, ranges, extras, comments', () => {
    const rows = parseRequirements('# comment\ndjango==4.2.7\nrequests>=2.31,<3\nuvicorn[standard]~=0.29\nbare-package\n-r other.txt\n');
    expect(rows.map(r => [r.name, r.version])).toEqual([
      ['django', '4.2.7'], ['requests', '2.31'], ['uvicorn', '0.29'], ['bare-package', ''],
    ]);
  });
});

describe('CSV round-trip', () => {
  it('exports and re-imports quoted cells', () => {
    const item = {
      name: 'Stripe API', provider: 'Stripe, Inc.', kind: 'api', version: '2024-06-20',
      deprecatedDate: '', sunsetDate: '2027-06-01', replacement: 'API "next"', sourceUrl: 'https://example.com',
      owner: 'You', status: 'watching', notes: 'line1\nline2',
    } as Tracked;
    const rows = csvToImportRows(toCsv([item]));
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe('Stripe API');
    expect(rows[0].provider).toBe('Stripe, Inc.');
    expect(rows[0].sunsetDate).toBe('2027-06-01');
    expect(rows[0].replacement).toBe('API "next"');
  });
});

describe('Deprecation/Sunset headers', () => {
  it('parses HTTP-dates and Link rels', () => {
    const h = parseSunsetHeaders({
      deprecation: 'Wed, 01 Jan 2027 00:00:00 GMT',
      sunset: 'Sat, 01 Jan 2028 00:00:00 GMT',
      link: '<https://api.example.com/docs/v2>; rel="successor-version", <https://api.example.com/deprecation>; rel="deprecation"',
    });
    expect(h.deprecation).toBe('2027-01-01');
    expect(h.sunset).toBe('2028-01-01');
    expect(h.links).toEqual([
      { url: 'https://api.example.com/docs/v2', rel: 'successor-version' },
      { url: 'https://api.example.com/deprecation', rel: 'deprecation' },
    ]);
  });
  it('parses RFC 9745 @unix timestamps and absent headers', () => {
    expect(headerDateToISO('@1798761600')).toBe('2027-01-01');
    expect(parseSunsetHeaders({})).toEqual({ deprecation: null, sunset: null, links: [] });
  });
});

describe('endoflife mapping', () => {
  it('maps names to slugs', () => {
    expect(eolSlugFor('Node.js')).toBe('nodejs');
    expect(eolSlugFor('react')).toBe('react');
    expect(eolSlugFor('@angular/core')).toBe('angular');
    expect(eolSlugFor('some-random-lib')).toBeNull();
  });
  it('matches cycles by version prefix', () => {
    const cycles = [
      { cycle: '22', eol: '2027-04-30', latest: '22.24.0' },
      { cycle: '20', eol: '2026-04-30', latest: '20.20.2' },
      { cycle: '3.11', eol: '2027-10-31', latest: '3.11.18' },
    ];
    expect(matchCycle(cycles, '20.11.0')?.cycle).toBe('20');
    expect(matchCycle(cycles, '3.11.4')?.cycle).toBe('3.11');
    expect(matchCycle(cycles, '99')).toBeNull();
    expect(eolDateOf(matchCycle(cycles, '20'))).toBe('2026-04-30');
    expect(eolDateOf({ cycle: 'x', eol: false })).toBe('');
    expect(cleanVersion('^18.2.0')).toBe('18.2.0');
  });
});
