import { describe, it, expect } from 'vitest';
import { daysRemaining, bandFor, addDays, renewItem, gaugePosition, isValidIsoDate, looksLikeSecret, registrableDomain, toCsv, itemsFromCsv, normalizeHostname, sampleItems, validateItems, type WatchItem } from './lib';
import { pickLatestCertificate } from './live';

const today = new Date('2026-12-23T12:00:00Z');
describe('daysRemaining / bands', () => {
  it('exact UTC day math', () => {
    expect(daysRemaining('2026-12-23', today)).toBe(0);
    expect(daysRemaining('2026-12-30', today)).toBe(7);
    expect(daysRemaining('2026-12-20', today)).toBe(-3);
    expect(daysRemaining('2027-03-23', today)).toBe(90);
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
    expect(renewItem({ ...base, expiresOn: '2026-01-01' }, today).expiresOn).toBe(addDays('2026-12-23', 90));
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
    const csv = toCsv(sampleItems(today));
    const back = itemsFromCsv(csv);
    expect(back.items.length).toBe(9); expect(back.errors.length).toBe(0);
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
