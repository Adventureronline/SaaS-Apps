import { describe, it, expect } from 'vitest';
import { daysRemaining, bandFor, addDays, renewItem, gaugePosition, isValidIsoDate, looksLikeSecret, registrableDomain, toCsv, itemsFromCsv, normalizeHostname, sampleItems, validateItems, localDateIso, bandCounts, purgeSampleOnReal, mergeItems, buildBackup, parseBackup, toIcs, certReadiness, readinessCounts, diffProbe, probeTargets, hostnameFromItem, applyProbeResults, sanitizeExportText, type WatchItem } from './lib';
import { pickLatestCertificate } from './live';

const today = new Date('2026-12-23T12:00:00Z');
describe('daysRemaining / bands', () => {
  it('exact day math in an injected timezone', () => {
    expect(daysRemaining('2026-12-23', today, 'UTC')).toBe(0);
    expect(daysRemaining('2026-12-30', today, 'UTC')).toBe(7);
    expect(daysRemaining('2026-12-20', today, 'UTC')).toBe(-3);
    expect(daysRemaining('2027-03-23', today, 'UTC')).toBe(90);
  });
  it('local-date fix: expiring today locally reads 0 even when UTC differs (both directions)', () => {
    // 2026-12-31T19:00Z is already 2027-01-01 00:30 in Kolkata, still 2026-12-31 in UTC/New York.
    const ahead = new Date('2026-12-31T19:00:00Z');
    expect(localDateIso(ahead, 'Asia/Kolkata')).toBe('2027-01-01');
    expect(daysRemaining('2027-01-01', ahead, 'Asia/Kolkata')).toBe(0);
    expect(daysRemaining('2027-01-01', ahead, 'UTC')).toBe(1);
    expect(daysRemaining('2027-01-01', ahead, 'America/New_York')).toBe(1);
    // Inverse: 2027-01-02T04:30Z is still 2027-01-01 23:30 in New York — not yet overdue there.
    const behind = new Date('2027-01-02T04:30:00Z');
    expect(daysRemaining('2027-01-01', behind, 'America/New_York')).toBe(0);
    expect(daysRemaining('2027-01-01', behind, 'UTC')).toBe(-1);
    expect(daysRemaining('2027-01-01', behind, 'Asia/Kolkata')).toBe(-1);
  });
  it('band boundaries', () => {
    expect(bandFor(-1)).toBe('expired'); expect(bandFor(0)).toBe('critical');
    expect(bandFor(7)).toBe('critical'); expect(bandFor(8)).toBe('warning');
    expect(bandFor(30)).toBe('warning'); expect(bandFor(31)).toBe('watch');
    expect(bandFor(90)).toBe('watch'); expect(bandFor(91)).toBe('healthy');
  });
});
describe('renewal', () => {
  const base: WatchItem = { id: '1', type: 'tls', name: 'x', owner: 'o', expiresOn: '2026-12-28', cycleDays: 90, thresholds: [30, 7], notes: '', checklist: [{ id: 'a', label: 's', done: true }], audit: [], source: 'manual', createdAt: '', updatedAt: '' };
  it('rolls from future expiry and resets checklist', () => {
    const r = renewItem(base, today);
    expect(r.expiresOn).toBe('2027-03-28'); expect(r.checklist[0].done).toBe(false); expect(r.audit.length).toBe(1);
  });
  it('rolls from today when already expired', () => {
    expect(renewItem({ ...base, expiresOn: '2026-01-01' }, today).expiresOn).toBe(addDays(localDateIso(today), 90));
  });
});
describe('gauge', () => {
  it('anchors 0/7/30/90', () => {
    expect(gaugePosition(-5)).toBe(0); expect(gaugePosition(7)).toBeCloseTo(0.45);
    expect(gaugePosition(30)).toBeCloseTo(0.75); expect(gaugePosition(365)).toBe(1);
    expect(gaugePosition(3)).toBeLessThan(gaugePosition(20));
  });
});
describe('secret detection', () => {
  it('flags PEM, tokens, high-entropy; passes plain text', () => {
    expect(looksLikeSecret('-----BEGIN PRIVATE KEY----- abc')).toBeTruthy();
    expect(looksLikeSecret('key is sk-1234567890abcdefghij')).toBeTruthy();
    expect(looksLikeSecret('aB3dE6gH9jK2mN5pQ8rS1tU4vW7xY0zA')).toBeTruthy();
    expect(looksLikeSecret('Rotate the payments key with Backend team')).toBeNull();
    expect(looksLikeSecret('example.com')).toBeNull();
  });
});
describe('csv', () => {
  it('round-trips and rejects secret rows + bad rows', () => {
    // SAMPLE is excluded from a normal export; explicitly included it is labelled source=sample.
    expect(itemsFromCsv(toCsv(sampleItems(today))).items.length).toBe(0);
    const csv = toCsv(sampleItems(today), { includeSample: true });
    expect(csv).toContain(',sample,');
    const back = itemsFromCsv(csv);
    expect(back.items.length).toBe(9); expect(back.errors.length).toBe(0);
    expect(back.items.every(i => i.source === 'sample')).toBe(true);
    const bad = itemsFromCsv('type,name,owner,expires_on,cycle_days,thresholds,notes\nsecret,Prod key,Backend,2027-01-01,90,30,sk-1234567890abcdefghij\ntls,,Ops,not-a-date,90,30,\ndomain,example.com,Ops,2027-06-01,365,30|7,ok');
    expect(bad.items.length).toBe(1); expect(bad.secretWarnings.length).toBe(1); expect(bad.errors.length).toBe(1);
  });
  it('quoted commas survive', () => {
    const r = itemsFromCsv('name,expires_on,notes\n"Cert, main",2027-01-01,"renew, then verify"');
    expect(r.items[0].name).toBe('Cert, main'); expect(r.items[0].notes).toBe('renew, then verify');
  });
});
describe('hostname', () => {
  it('normalizes and rejects junk', () => {
    expect(normalizeHostname('https://Example.COM/path')).toBe('example.com');
    expect(normalizeHostname('api.example.co.in:8443')).toBe('api.example.co.in');
    expect(normalizeHostname('not a host')).toBeNull(); expect(normalizeHostname('localhost')).toBeNull();
  });
});

describe('SAMPLE company scenario', () => {
  it('dates are relative to today, spread across every band, always labelled', () => {
    const items = sampleItems(today);
    expect(items.length).toBe(9);
    const days = items.map(i => daysRemaining(i.expiresOn, today)).sort((a, b) => a - b);
    expect(days).toEqual([-6, 3, 6, 12, 24, 47, 73, 118, 210]);
    expect(new Set(items.map(i => bandFor(daysRemaining(i.expiresOn, today)))) .size).toBe(5);
    for (const i of items) {
      expect(i.source).toBe('sample');
      expect(i.notes.startsWith('SAMPLE —')).toBe(true);
      expect(looksLikeSecret(i.name + i.notes + i.owner)).toBeNull();
    }
    // a year later the same offsets hold — never stale
    const later = new Date('2027-12-23T12:00:00Z');
    expect(sampleItems(later).map(i => daysRemaining(i.expiresOn, later)).sort((a, b) => a - b)).toEqual(days);
  });
});
describe('validation hardening', () => {
  it('rejects impossible calendar dates in CSV', () => {
    expect(isValidIsoDate('2027-02-31')).toBe(false);
    expect(isValidIsoDate('2028-02-29')).toBe(true);
    const r = itemsFromCsv('name,expires_on\nCert,2027-02-31');
    expect(r.items.length).toBe(0); expect(r.errors.length).toBe(1);
  });
  it('blocks secret-looking owner fields and credential patterns', () => {
    const r = itemsFromCsv('name,owner,expires_on\nKey,sk-1234567890abcdefghij,2027-01-01');
    expect(r.items.length).toBe(0); expect(r.secretWarnings.length).toBe(1);
    expect(looksLikeSecret('Bearer abcdefghijklmnop1234')).toBeTruthy();
    expect(looksLikeSecret('password=hunter2secret')).toBeTruthy();
  });
  it('restore validation keeps good records, refuses malformed/secret ones', () => {
    const good = sampleItems(today)[0];
    const { items, rejected } = validateItems([good, { name: 'x', expiresOn: 'not-a-date' },
      { name: 'sk-1234567890abcdefghij', expiresOn: '2027-01-01' }, null, { name: 'Bare', expiresOn: '2027-06-01' }]);
    expect(items.length).toBe(2); expect(rejected).toBe(3);
    expect(items[1].checklist.length).toBeGreaterThan(0); // defaults filled, no crash
    expect(validateItems('junk')).toEqual({ items: [], rejected: 0 });
  });
});
describe('probe helpers', () => {
  it('registrable domain handles two-level suffixes', () => {
    expect(registrableDomain('api.shop.co.uk')).toBe('shop.co.uk');
    expect(registrableDomain('api.example.com')).toBe('example.com');
    expect(registrableDomain('example.co.in')).toBe('example.co.in');
    expect(normalizeHostname('Example.COM.')).toBe('example.com');
  });
  it('cert picker ignores revoked and not-yet-valid certificates', () => {
    const certs = [
      { dns_names: ['a.example.com'], not_before: '2026-01-01T00:00:00Z', not_after: '2027-01-01T00:00:00Z' },
      { dns_names: ['a.example.com'], not_before: '2027-06-01T00:00:00Z', not_after: '2028-06-01T00:00:00Z' },
      { dns_names: ['a.example.com'], not_before: '2026-06-01T00:00:00Z', not_after: '2029-01-01T00:00:00Z', revoked: true },
      { dns_names: ['other.example.com'], not_before: '2026-01-01T00:00:00Z', not_after: '2030-01-01T00:00:00Z' },
    ];
    expect(pickLatestCertificate(certs, 'a.example.com', today)?.cert.not_after).toContain('2027-01-01');
    expect(pickLatestCertificate(certs, 'a.example.com', today)?.coverage).toContain('exact');
    expect(pickLatestCertificate([], 'a.example.com', today)).toBeNull();
    const wild = [{ dns_names: ['*.example.com'], not_before: '2026-01-01T00:00:00Z', not_after: '2027-06-01T00:00:00Z' }];
    expect(pickLatestCertificate(wild, 'shop.example.com', today)?.coverage).toBe('wildcard *.example.com');
    expect(pickLatestCertificate(wild, 'example.com', today)).toBeNull(); // wildcard does not cover the apex
    expect(pickLatestCertificate(wild, 'a.b.example.com', today)).toBeNull(); // nor two labels deep
  });
});

const mkItem = (patch: Partial<WatchItem> = {}): WatchItem => ({
  id: 'id-' + Math.random().toString(36).slice(2, 8), type: 'tls', name: 'api.example.com certificate',
  owner: 'Platform', expiresOn: '2027-06-01', cycleDays: 90, thresholds: [30, 7, 1], notes: '',
  checklist: [], audit: [], source: 'manual', createdAt: '2027-01-01T00:00:00Z', updatedAt: '2027-01-01T00:00:00Z',
  ...patch,
});

describe('advance: sample purge + totals', () => {
  it('first real record purges SAMPLE; sample-only incoming does not', () => {
    const samples = sampleItems(today);
    const real = mkItem();
    const r = purgeSampleOnReal(samples, [real]);
    expect(r.purged).toBe(9); expect(r.items).toEqual([real]);
    const inverse = purgeSampleOnReal([real], sampleItems(today));
    expect(inverse.purged).toBe(0); expect(inverse.items.length).toBe(10);
  });
  it('band totals never count SAMPLE, even mixed with real records', () => {
    const mixed = [...sampleItems(today), mkItem({ expiresOn: addDays(localDateIso(today), 3) })];
    const c = bandCounts(mixed, today);
    expect(Object.values(c).reduce((a, b) => a + b, 0)).toBe(1);
    expect(c.critical).toBe(1); expect(c.expired).toBe(0); // sample has an expired item — not counted
    expect(readinessCounts(mixed)).toEqual({ ready: 0, 'at-risk': 0, unknown: 1 }); // sample TLS excluded
  });
});

describe('advance: re-import dedupe', () => {
  it('importing the same CSV twice adds nothing the second time', () => {
    const csv = 'type,name,owner,expires_on,cycle_days,thresholds,notes\ntls,api.example.com certificate,Platform,2027-06-01,90,30|7,ok\ndomain,example.com domain,Ops,2028-01-01,365,60|30,ok';
    const first = mergeItems(sampleItems(today), itemsFromCsv(csv).items);
    expect(first.added).toBe(2); expect(first.purgedSample).toBe(9);
    const second = mergeItems(first.items, itemsFromCsv(csv).items);
    expect(second.added).toBe(0); expect(second.updated).toBe(0); expect(second.duplicates).toBe(2);
    expect(second.items.length).toBe(2);
  });
  it('same record with a new expiry updates in place, keeping id; sample rows never join a real ledger', () => {
    const stored = mkItem({ id: 'keep-me' });
    const r = mergeItems([stored], [mkItem({ id: 'other', expiresOn: '2027-09-01' }), ...sampleItems(today)]);
    expect(r.updated).toBe(1); expect(r.items.length).toBe(1);
    expect(r.items[0].id).toBe('keep-me'); expect(r.items[0].expiresOn).toBe('2027-09-01');
    expect(r.items[0].audit[0].action).toContain('2027-06-01 → 2027-09-01');
  });
});

describe('advance: backup round-trip + export safety', () => {
  it('export -> restore returns the same real records, SAMPLE excluded', () => {
    const real = [mkItem({ issuedOn: '2027-03-03', source: 'live-probe', sourceDetail: 'Cert Spotter CT-log API', checkedAt: '2027-01-01T10:00:00Z' }),
      mkItem({ type: 'domain', name: 'example.com domain', expiresOn: '2028-01-01', cycleDays: 365 })];
    const backup = buildBackup([...real, ...sampleItems(today)], today);
    expect(backup.items.length).toBe(2); expect(backup.appVersion).toBe('0.3.0');
    const restored = parseBackup(JSON.parse(JSON.stringify(backup)));
    expect(restored.rejected).toBe(0);
    expect(restored.items.map(i => i.id).sort()).toEqual(real.map(i => i.id).sort());
    expect(restored.items.find(i => i.type === 'tls')?.issuedOn).toBe('2027-03-03');
    expect(restored.items.find(i => i.type === 'tls')?.checkedAt).toBe('2027-01-01T10:00:00Z');
  });
  it('hostile: secret-like values and javascript: links are never exported (CSV, ICS, backup)', () => {
    const evil = mkItem({ name: '=HYPERLINK("javascript:alert(1)")', notes: 'key sk-1234567890abcdefghij see javascript:alert(1)' });
    for (const out of [toCsv([evil]), toIcs([evil], today), JSON.stringify(buildBackup([evil], today))]) {
      expect(out).not.toContain('sk-1234567890abcdefghij');
      expect(out.toLowerCase()).not.toContain('javascript:');
    }
    expect(toCsv([evil])).toContain("'=HYPERLINK"); // formula injection quoted as text
    expect(sanitizeExportText('visit JaVaScRiPt:alert(1)')).not.toMatch(/javascript:/i);
    expect(sanitizeExportText('normal note')).toBe('normal note');
  });
  it('restore refuses secret rows and dedupes duplicates inside the file', () => {
    const good = mkItem();
    const r = parseBackup({ items: [good, { ...good, id: 'dupe' }, { name: 'sk-1234567890abcdefghij', expiresOn: '2027-01-01' }] });
    expect(r.items.length).toBe(1); expect(r.rejected).toBe(2);
  });
});

describe('advance: .ics calendar export', () => {
  it('one all-day event per real expiry with threshold alarms; SAMPLE excluded', () => {
    const ics = toIcs([mkItem(), ...sampleItems(today)], today);
    expect(ics.match(/BEGIN:VEVENT/g)?.length).toBe(1);
    expect(ics).toContain('DTSTART;VALUE=DATE:20270601');
    expect(ics).toContain('DTEND;VALUE=DATE:20270602');
    expect(ics).toContain('TRIGGER:-P30D'); expect(ics).toContain('TRIGGER:-P1D');
    expect(ics).not.toContain('harbourpine');
    expect(ics).not.toMatch(/^URL:/m);
    expect(ics.endsWith('\r\n')).toBe(true);
  });
  it('escapes commas/semicolons/newlines so a hostile name cannot inject properties', () => {
    const ics = toIcs([mkItem({ name: 'a,b;c\nd', notes: 'x\nBEGIN:VEVENT' })], today);
    expect(ics.match(/^BEGIN:VEVENT/gm)?.length).toBe(1);
    expect(ics).toContain('a\\,b\\;c\\nd');
  });
});

describe('advance: 100-day certificate readiness', () => {
  it('flags long cycles and long lifetimes, passes fitting certs, unknown without issued date', () => {
    expect(certReadiness(mkItem({ cycleDays: 365, issuedOn: '2026-06-01', expiresOn: '2027-06-01' })).status).toBe('at-risk');
    const longLife = certReadiness(mkItem({ cycleDays: 90, issuedOn: '2026-01-01', expiresOn: '2027-01-01' }));
    expect(longLife.status).toBe('at-risk'); expect(longLife.lifetimeDays).toBe(365);
    expect(longLife.reasons.join(' ')).toContain('2027-03-15');
    const ready = certReadiness(mkItem({ cycleDays: 90, issuedOn: '2027-03-03', expiresOn: '2027-06-01' }));
    expect(ready.status).toBe('ready'); expect(ready.lifetimeDays).toBe(90);
    const unknown = certReadiness(mkItem({ cycleDays: 90 }));
    expect(unknown.status).toBe('unknown'); expect(unknown.lifetimeDays).toBeNull(); // never 0, never ready
    expect(certReadiness(mkItem({ type: 'domain', cycleDays: 365 })).status).toBe('not-applicable');
    // boundary: exactly 100 fits, 101 does not
    expect(certReadiness(mkItem({ cycleDays: 100, issuedOn: '2027-03-15', expiresOn: '2027-06-23' })).status).toBe('ready');
    expect(certReadiness(mkItem({ cycleDays: 101, issuedOn: '2027-03-15', expiresOn: '2027-06-23' })).status).toBe('at-risk');
  });
});

describe('advance: probe-all targets, diff, apply', () => {
  const probe = (patch: any = {}) => ({ hostname: 'api.example.com', checkedAt: '2027-01-01T10:00:00Z',
    certificate: { expiresOn: '2027-06-01', notBefore: '2027-03-03', source: 'Cert Spotter CT-log API' },
    domain: { expiresOn: '2028-01-01', source: 'RDAP via https://rdap.example/' }, ...patch });
  it('targets are unique real TLS/domain hosts only', () => {
    expect(hostnameFromItem(mkItem())).toBe('api.example.com');
    expect(hostnameFromItem(mkItem({ type: 'secret', name: 'api.example.com key' }))).toBeNull();
    expect(probeTargets([mkItem(), mkItem({ type: 'domain', name: 'example.com domain' }), ...sampleItems(today)]))
      .toEqual(['api.example.com', 'example.com']);
  });
  it('diff: changed / unchanged / new / unknown — failed fetch is unknown, never unchanged or 0', () => {
    expect(diffProbe(probe(), '2027-06-01', '2028-01-01').certificate.kind).toBe('unchanged');
    const changed = diffProbe(probe(), '2027-03-03', null);
    expect(changed.certificate.kind).toBe('changed'); expect(changed.certificate.deltaDays).toBe(90);
    expect(changed.domain.kind).toBe('new');
    const failed = diffProbe(probe({ certificate: undefined, certificateError: 'rate-limited (429) — expiry unknown' }), '2027-06-01', '2028-01-01');
    expect(failed.certificate.kind).toBe('unknown');
    expect(failed.certificate.deltaDays).toBeNull(); expect(failed.certificate.probedOn).toBeNull();
  });
  it('apply: known changes update with provenance; unknown never overwrites stored date', () => {
    const stored = mkItem({ expiresOn: '2027-03-03' });
    const applied = applyProbeResults([stored], [probe()]);
    expect(applied.changed).toBe(1);
    expect(applied.items[0].expiresOn).toBe('2027-06-01');
    expect(applied.items[0].issuedOn).toBe('2027-03-03');
    expect(applied.items[0].sourceDetail).toContain('Cert Spotter');
    expect(applied.items[0].checkedAt).toBe('2027-01-01T10:00:00Z');
    const unknown = applyProbeResults([stored], [probe({ certificate: undefined, certificateError: 'blocked (403)' })]);
    expect(unknown.changed).toBe(0); expect(unknown.items[0].expiresOn).toBe('2027-03-03');
    // inverse: an earlier probed date (renewal replaced by shorter cert) also applies, not ignored
    const earlier = applyProbeResults([mkItem({ expiresOn: '2028-01-01' })], [probe()]);
    expect(earlier.items[0].expiresOn).toBe('2027-06-01'); expect(earlier.changed).toBe(1);
  });
});
