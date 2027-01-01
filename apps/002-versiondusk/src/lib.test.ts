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

import {
  parseLockfile, detectLockfile, diffImport, applyImport, compareVersions,
  applyEolCheck, serializeBackup, parseBackup, safeUrl, clearSamplesForRealAction, ImportRow,
} from './lib';

const mkTracked = (p: Partial<Tracked>): Tracked => ({
  id: Math.random().toString(36).slice(2), name: 'X', provider: '', kind: 'sdk', version: '1.0.0',
  deprecatedDate: '', sunsetDate: '', replacement: '', sourceUrl: '', owner: '', status: 'watching',
  notes: '', checklist: [], history: [], lastChecked: '', createdAt: '2027-01-01T00:00:00Z',
  updatedAt: '2027-01-01T00:00:00Z', ...p,
});
const mkRow = (p: Partial<ImportRow>): ImportRow => ({
  name: 'X', provider: '', kind: 'sdk', version: '1.0.0', deprecatedDate: '', sunsetDate: '',
  replacement: '', sourceUrl: '', owner: '', status: 'watching', notes: '', ...p,
});

describe('lockfile import (v0.3.0)', () => {
  it('package-lock.json: nested/scoped names, dedupe, bad entries skipped+counted', () => {
    const r = parseLockfile(JSON.stringify({
      name: 'app', lockfileVersion: 3,
      packages: {
        '': { name: 'app', version: '1.0.0' },
        'node_modules/react': { version: '19.1.0' },
        'node_modules/@angular/core': { version: '20.1.0', dev: true },
        'node_modules/a/node_modules/react': { version: '19.1.0' },
        'node_modules/a/node_modules/lodash': { version: '4.17.21' },
        'node_modules/broken': { resolved: 'https://example.com/x.tgz' },
        'node_modules/linked': { version: '1.0.0', link: true },
        'node_modules/junk': 'nope',
      },
    }), 'package-lock.json');
    expect(r.format).toBe('package-lock.json');
    expect(r.rows.map(x => `${x.name}@${x.version}`)).toEqual(['react@19.1.0', '@angular/core@20.1.0', 'lodash@4.17.21']);
    expect(r.duplicates).toBe(1);
    expect(r.skipped).toBe(3);
    expect(r.rows[1].notes).toContain('dev dependency');
    expect(r.rows.every(x => x.origin === 'package-lock.json')).toBe(true);
  });
  it('yarn.lock v1 and Berry, malformed block counted', () => {
    const v1 = parseLockfile('# yarn lockfile v1\n\nreact@^19.0.0:\n  version "19.1.0"\n  resolved "https://registry.yarnpkg.com/react.tgz"\n\n"@scope/pkg@^1.0.0":\n  version "1.2.3"\n\nbroken@^2:\n  resolved "https://example.com"\n', 'yarn.lock');
    expect(v1.rows.map(x => `${x.name}@${x.version}`)).toEqual(['react@19.1.0', '@scope/pkg@1.2.3']);
    expect(v1.skipped).toBe(1);
    const berry = parseLockfile('__metadata:\n  version: 8\n\n"react@npm:^19.0.0":\n  version: 19.1.0\n  resolution: "react@npm:19.1.0"\n', 'yarn.lock');
    expect(berry.rows.map(x => `${x.name}@${x.version}`)).toEqual(['react@19.1.0']);
    expect(berry.skipped).toBe(0);
  });
  it('go.mod: require only, pseudo-versions kept, bad require counted', () => {
    const r = parseLockfile([
      'module example.com/app', '', 'go 1.25', '',
      'require github.com/gin-gonic/gin v1.10.0', '',
      'require (',
      '\tgolang.org/x/crypto v0.31.0 // indirect',
      '\tgithub.com/pkg/errors v0.9.1',
      '\tbroken-line-without-version',
      ')', '',
      'replace github.com/gin-gonic/gin => ../local',
    ].join('\n'), 'go.mod');
    expect(r.rows.map(x => `${x.name}@${x.version}`)).toEqual([
      'github.com/gin-gonic/gin@1.10.0', 'golang.org/x/crypto@0.31.0', 'github.com/pkg/errors@0.9.1']);
    expect(r.skipped).toBe(1);
  });
  it('Cargo.lock and composer.lock, dedupe + bad counted', () => {
    const cargo = parseLockfile('[[package]]\nname = "serde"\nversion = "1.0.219"\n\n[[package]]\nname = "serde"\nversion = "1.0.219"\n\n[[package]]\nname = "noversion"\n', 'Cargo.lock');
    expect(cargo.rows.map(x => `${x.name}@${x.version}`)).toEqual(['serde@1.0.219']);
    expect(cargo.duplicates).toBe(1); expect(cargo.skipped).toBe(1);
    const composer = parseLockfile(JSON.stringify({
      packages: [{ name: 'laravel/framework', version: 'v11.31.0' }, { name: 'bad' }, 'junk'],
      'packages-dev': [{ name: 'phpunit/phpunit', version: '11.5.0' }],
    }), 'composer.lock');
    expect(composer.rows.map(x => `${x.name}@${x.version}`)).toEqual(['laravel/framework@11.31.0', 'phpunit/phpunit@11.5.0']);
    expect(composer.skipped).toBe(2);
  });
  it('malformed lockfiles throw, never silently import nothing-as-success', () => {
    expect(() => parseLockfile('{not json', 'package-lock.json')).toThrow();
    expect(() => parseLockfile('{"hello":1}', 'composer.lock')).toThrow();
    expect(() => parseLockfile('random text', '')).toThrow(/recognise/);
    expect(detectLockfile('[[package]]\nname="x"', '')).toBe('Cargo.lock');
    expect(detectLockfile('{"packages":{"node_modules/react":{"version":"19.0.0"}}}', '')).toBe('package-lock.json');
    expect(detectLockfile('{"packages":[{"name":"a/b","version":"1.0.0"}]}', '')).toBe('composer.lock');
  });
});

describe('cycle-match fix: unknown instead of wrong EOL', () => {
  it('never falls back below the product cycle granularity', () => {
    const python = [{ cycle: '3.14', eol: '2030-10-31' }, { cycle: '3.11', eol: '2027-10-31' }, { cycle: '3', eol: '1999-01-01' }];
    expect(matchCycle(python, '3.11.9')?.cycle).toBe('3.11');
    expect(matchCycle(python, '3.99.0')).toBeNull(); // absent line: unknown, not the stray "3" EOL
    const django = [{ cycle: '5.2', eol: '2028-04-30' }, { cycle: '5', eol: '2000-01-01' }, { cycle: '4.2', eol: '2026-04-07' }];
    expect(matchCycle(django, '5.3.0')).toBeNull();
    expect(matchCycle(django, '4.2.7')?.cycle).toBe('4.2');
  });
  it('major-only products still match, exact deep cycles still match', () => {
    expect(matchCycle([{ cycle: '22', eol: '2027-04-30' }, { cycle: '20', eol: '2026-04-30' }], '22.11.0')?.cycle).toBe('22');
    const openssl = [{ cycle: '3.5', eol: '2030-04-08' }, { cycle: '3.0', eol: '2026-09-07' }, { cycle: '1.1.1', eol: '2023-09-11' }];
    expect(matchCycle(openssl, '1.1.1')?.cycle).toBe('1.1.1');
    expect(matchCycle(openssl, '3.5.1')?.cycle).toBe('3.5');
    expect(matchCycle(openssl, '1.9.0')).toBeNull();
    expect(matchCycle([{ cycle: '2024', eol: '2025-01-01' }], '2024-06-20')).toBeNull(); // date-style API version
    expect(matchCycle([{ cycle: '3.11', eol: '2027-10-31' }], '3')).toBeNull(); // too coarse to date
  });
});

describe('re-import diff', () => {
  it('direction is old -> new: upgrade and (inverse) downgrade labelled correctly', () => {
    expect(compareVersions('2.0.0', '1.9.9')).toBe(1);
    expect(compareVersions('1.9.9', '2.0.0')).toBe(-1);
    expect(compareVersions('latest', '1.0.0')).toBeNull();
    const existing = [mkTracked({ name: 'react', version: '18.3.1', origin: 'package-lock.json' }),
      mkTracked({ name: 'vue', version: '3.5.0', origin: 'package-lock.json' })];
    const diff = diffImport(existing, [
      mkRow({ name: 'react', version: '19.1.0', origin: 'package-lock.json' }),
      mkRow({ name: 'vue', version: '3.4.0', origin: 'package-lock.json' })]);
    expect(diff.changed.map(c => [c.row.name, c.direction])).toEqual([['react', 'upgraded'], ['vue', 'downgraded']]);
  });
  it('removed is scoped to same origin; manual/other-project records never flagged', () => {
    const existing = [
      mkTracked({ name: 'gone', version: '1.0.0', origin: 'package-lock.json' }),
      mkTracked({ name: 'Stripe API', version: '2024-06-20' }),
      mkTracked({ name: 'serde', version: '1.0.0', origin: 'Cargo.lock' }),
      mkTracked({ name: 'react', version: '19.1.0', origin: 'package-lock.json' }),
      mkTracked({ name: 'Sampley', version: '1.0.0', sample: true, origin: 'package-lock.json' }),
    ];
    const diff = diffImport(existing, [mkRow({ name: 'react', version: '19.1.0', origin: 'package-lock.json' })]);
    expect(diff.removed.map(i => i.name)).toEqual(['gone']);
    expect(diff.unchanged).toHaveLength(1);
  });
  it('apply: update in place resets sunset to unknown, keeps checklist; removal opt-in; re-import dedupes', () => {
    const existing = [mkTracked({ name: 'react', version: '18.3.1', origin: 'package-lock.json',
      sunsetDate: '2026-01-01', lastChecked: '2026-12-01T00:00:00Z', owner: 'Frontend',
      checklist: [{ id: 'a', label: 'step', done: true }] }),
      mkTracked({ name: 'gone', version: '1.0.0', origin: 'package-lock.json' }),
      ...sampleItems()];
    const rows = [mkRow({ name: 'react', version: '19.1.0', origin: 'package-lock.json' }),
      mkRow({ name: 'lodash', version: '4.17.21', origin: 'package-lock.json' })];
    const kept = applyImport(existing, rows, {});
    expect(kept).toMatchObject({ added: 1, updated: 1, removed: 0 });
    expect(kept.samplesCleared).toBeGreaterThan(0);
    expect(kept.items.some(i => i.sample)).toBe(false);
    const react = kept.items.find(i => i.name === 'react')!;
    expect(react.version).toBe('19.1.0');
    expect(react.sunsetDate).toBe(''); // old version's date must not carry over
    expect(react.lastChecked).toBe('');
    expect(react.owner).toBe('Frontend');
    expect(react.checklist).toHaveLength(1);
    expect(kept.items.some(i => i.name === 'gone')).toBe(true); // kept without opt-in
    const removed = applyImport(existing, rows, { removeMissing: true });
    expect(removed.removed).toBe(1);
    expect(removed.items.some(i => i.name === 'gone')).toBe(false);
    const again = applyImport(kept.items, rows, {});
    expect(again).toMatchObject({ added: 0, updated: 0, unchanged: 2 }); // dedupe
  });
});

describe('live EOL application + sample purge', () => {
  it('dated sets source+checked-at; unpublished/no-cycle stay unknown, manual date kept', () => {
    const item = mkTracked({ name: 'Python', version: '3.11.9', sunsetDate: '2030-01-01' });
    const dated = applyEolCheck(item, [{ cycle: '3.11', eol: '2027-10-31', latest: '3.11.18' }],
      'https://endoflife.date/python', '2027-01-01T00:00:00Z');
    expect(dated.outcome).toBe('dated');
    expect(dated.item.sunsetDate).toBe('2027-10-31');
    expect(dated.item.sourceUrl).toBe('https://endoflife.date/python');
    expect(dated.item.lastChecked).toBe('2027-01-01T00:00:00Z');
    const unpub = applyEolCheck(item, [{ cycle: '3.11', eol: false }], 'https://endoflife.date/python', '2027-01-01T00:00:00Z');
    expect(unpub.outcome).toBe('unpublished');
    expect(unpub.item.sunsetDate).toBe('2030-01-01'); // manual date not erased, not claimed live
    const noCycle = applyEolCheck(mkTracked({ name: 'Python', version: '3.99.0' }),
      [{ cycle: '3.11', eol: '2027-10-31' }, { cycle: '3', eol: '1999-01-01' }],
      'https://endoflife.date/python', '2027-01-01T00:00:00Z');
    expect(noCycle.outcome).toBe('no-cycle');
    expect(noCycle.item.sunsetDate).toBe('');
  });
  it('clearSamplesForRealAction keeps+adopts the checked record only', () => {
    const samples = sampleItems();
    const r = clearSamplesForRealAction(samples, samples[0].id);
    expect(r.items).toHaveLength(1);
    expect(r.items[0].sample).toBe(false);
    expect(r.cleared).toBe(samples.length - 1);
  });
});

describe('backup round-trip + export safety', () => {
  it('round-trips checklist/history/sample/origin/lastChecked exactly', () => {
    const items = [mkTracked({ name: 'Node.js', version: '22.11.0', origin: 'package-lock.json',
      sunsetDate: '2027-04-30', sourceUrl: 'https://endoflife.date/nodejs', lastChecked: '2027-01-01T00:00:00Z',
      checklist: [{ id: 'c1', label: 'Bump CI', done: true }],
      history: [{ at: '2027-01-01T00:00:00Z', note: 'Live EOL check' }] }),
      mkTracked({ name: 'Django', version: '4.2.7', sample: true })];
    const { items: back, skipped } = parseBackup(serializeBackup(items));
    expect(skipped).toBe(0);
    expect(back).toHaveLength(2);
    expect(back[0]).toMatchObject({ name: 'Node.js', origin: 'package-lock.json', sunsetDate: '2027-04-30',
      lastChecked: '2027-01-01T00:00:00Z' });
    expect(back[0].checklist).toEqual(items[0].checklist);
    expect(back[0].history).toEqual(items[0].history);
    expect(back[1].sample).toBe(true); // labelled, never silently real
    const dup = parseBackup(JSON.stringify([items[0], items[0], { nope: 1 }, null]));
    expect(dup.items).toHaveLength(1); expect(dup.skipped).toBe(3);
    expect(() => parseBackup('{"a":1}')).toThrow();
  });
  it('unsafe links and secrets never reach exports; CSV formula injection guarded', () => {
    expect(safeUrl('javascript:alert(1)')).toBe('');
    expect(safeUrl('data:text/html;base64,x')).toBe('');
    expect(safeUrl('https://user:hunter2@example.com/notice?token=abc123&v=2')).toBe('https://example.com/notice?v=2');
    const evil = mkTracked({ name: '=HYPERLINK("https://evil.example","x")', version: '1.0.0',
      sourceUrl: 'javascript:alert(document.cookie)', replacement: 'https://example.com/?api_key=sekret' });
    const csv = toCsv([evil]);
    expect(csv).not.toContain('javascript:');
    expect(csv).not.toContain('sekret');
    expect(csv).toContain("'=HYPERLINK");
    const backup = serializeBackup([evil]);
    expect(backup).not.toContain('javascript:');
    expect(backup).not.toContain('sekret');
    expect(normalizeTracked({ name: 'X', sourceUrl: 'https://u:p@example.com/?password=hunter2' })?.sourceUrl)
      .toBe('https://example.com/');
    expect(csvToImportRows('name,sourceUrl,sample\nX,javascript:alert(1),true\n')[0])
      .toMatchObject({ sourceUrl: '', sample: true });
  });
});
