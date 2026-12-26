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

import {
  isValidISODate, formatVersion, sampleItems, mergeSamples, normalizeTracked, bandFor as band2, daysUntil as days2,
} from './lib';

describe('deep-audit fixes', () => {
  it('rejects impossible calendar dates instead of rolling them over', () => {
    expect(isValidISODate('2027-02-30')).toBe(false);
    expect(isValidISODate('2028-02-29')).toBe(true);
    expect(days2('2027-02-30', '2027-01-01')).toBeNull();
    expect(csvToImportRows('name,sunsetDate\nX,2027-02-30\n')[0].sunsetDate).toBe('');
  });
  it('formats versions without vv1 or v2024-06-20', () => {
    expect(formatVersion('v1')).toBe('v1');
    expect(formatVersion('2024-06-20')).toBe('2024-06-20');
    expect(formatVersion('22.11.0')).toBe('v22.11.0');
    expect(formatVersion('')).toBe('');
  });
  it('samples: realistic stack, every band, labelled, relative dates', () => {
    const now = new Date('2026-12-26T10:00:00Z');
    const items = sampleItems(now);
    expect(items.length).toBeGreaterThanOrEqual(7);
    expect(items.every(i => i.sample && i.notes.includes('SAMPLE'))).toBe(true);
    const bands = new Set(items.map(i => band2(i, '2026-12-26')));
    for (const b of ['sunset', 'critical', 'soon', 'watch', 'calm', 'unknown']) expect(bands.has(b as never)).toBe(true);
    expect(items.find(i => i.name === 'Node.js')?.version).toBe('22.11.0');
    expect(items.find(i => i.name === 'React')?.sunsetDate).toBe(''); // no published EOL: stays unknown
    expect(items.some(i => i.checklist.length >= 2)).toBe(true);
    // relative: a year later the same offsets still span the bands
    const later = sampleItems(new Date('2027-12-26T10:00:00Z'));
    expect(new Set(later.map(i => band2(i, '2027-12-26'))).size).toBeGreaterThanOrEqual(5);
  });
  it('samples never duplicate on repeat clicks', () => {
    const once = mergeSamples([], sampleItems());
    const twice = mergeSamples(once.items, sampleItems());
    expect(twice.added).toBe(0);
    expect(twice.items).toHaveLength(once.items.length);
  });
  it('live EOL slug works for sample names and friendly names', () => {
    expect(eolSlugFor('Sample: Node.js')).toBe('nodejs');
    expect(eolSlugFor('react-dom')).toBe('react');
    expect(eolSlugFor('@types/node')).toBe('nodejs');
  });
  it('import parsers do not invent versions', () => {
    expect(cleanVersion('workspace:*')).toBe('');
    expect(cleanVersion('git+https://github.com/x/y.git#v2.0.0')).toBe('');
    expect(cleanVersion('latest')).toBe('');
    const rows = parseRequirements('requests; python_version>"3.8"\ndjango==4.2.7; python_version<"3.13"\nmy-lib @ https://example.com/my_lib-1.0.tar.gz\n');
    expect(rows.map(r => [r.name, r.version])).toEqual([['requests', ''], ['django', '4.2.7'], ['my-lib', '']]);
    expect(() => parsePackageJson('123')).toThrow();
    expect(() => parsePackageJson('null')).toThrow();
  });
  it('CSV round-trip keeps deprecated/status/sample', () => {
    const item = {
      name: 'Django', provider: 'DSF', kind: 'framework', version: '4.2.7',
      deprecatedDate: '2026-04-07', sunsetDate: '2026-12-08', replacement: 'Django 5.2',
      sourceUrl: 'https://endoflife.date/django', owner: 'Backend', status: 'migrating',
      notes: 'n', sample: true,
    } as Tracked;
    const rows = csvToImportRows(toCsv([item]));
    expect(rows[0].deprecatedDate).toBe('2026-04-07');
    expect(rows[0].status).toBe('migrating');
    expect(rows[0].sample).toBe(true);
  });
  it('normalizeTracked repairs stored/restored records, rejects junk', () => {
    expect(normalizeTracked(null)).toBeNull();
    expect(normalizeTracked({ name: '  ' })).toBeNull();
    const fixed = normalizeTracked({ name: 'Node.js', kind: 'bogus', status: 'nope', sunsetDate: '2027-02-30' });
    expect(fixed?.kind).toBe('other');
    expect(fixed?.status).toBe('watching');
    expect(fixed?.sunsetDate).toBe('');
    expect(fixed?.checklist).toEqual([]);
    expect(fixed?.history).toEqual([]);
  });
});

import { eolLabel, eolHintFor } from './lib';
describe('live coverage (verified against endoflife.date 2026-12-26)', () => {
  it('only maps slugs that exist upstream', () => {
    // typescript/vite/webpack/flask/java returned HTTP 404 live: no false promise.
    for (const n of ['typescript', 'vite', 'webpack', 'flask', 'java']) expect(eolSlugFor(n)).toBeNull();
    expect(eolSlugFor('express')).toBe('express');
    expect(eolSlugFor('@nestjs/core')).toBe('nestjs');
    expect(eolSlugFor('tailwindcss')).toBe('tailwind-css');
    expect(eolSlugFor('Oracle JDK')).toBe('oracle-jdk');
    expect(eolSlugFor('@vue/cli')).toBeNull(); // scope is not the product
    expect(eolHintFor('java')).toContain('distribution');
    expect(eolHintFor('typescript')).toContain('does not track');
  });
  it('eol=true means already dead, not merely unpublished', () => {
    expect(eolLabel({ cycle: '1', eol: true })).toContain('already end-of-life');
    expect(eolLabel({ cycle: '19', eol: false })).toBe('not published');
    expect(eolLabel({ cycle: '22', eol: '2027-04-30' })).toBe('2027-04-30');
    expect(eolLabel(null)).toBe('no matching cycle');
  });
  it('matches current-version cycle shapes', () => {
    const cycles = [
      { cycle: '24.04', eol: '2029-05-31' }, { cycle: '8.4', eol: '2032-04-30' },
      { cycle: '1.34', eol: '2026-10-27' }, { cycle: '3.5', eol: false as const },
    ];
    expect(matchCycle(cycles, '24.04.3')?.cycle).toBe('24.04');
    expect(matchCycle(cycles, '8.4.6')?.cycle).toBe('8.4');
    expect(matchCycle(cycles, '1.34.1')?.cycle).toBe('1.34');
    expect(matchCycle(cycles, '99.0.0')).toBeNull();
    expect(matchCycle(cycles, '')).toBeNull();
  });
});
