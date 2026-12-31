import { describe, it, expect } from 'vitest';
import { assess, findings, importInventory, detectSecretValue, validateMeta, auditCsv, sampleData, DEFAULT_POLICIES, SecretMeta } from './lib';
const today = new Date(Date.UTC(2026, 11, 31));
const mk = (over: Partial<SecretMeta>): SecretMeta => ({
  id: 'x', name: 'Key', system: 'sys', owner: 'team', environment: 'prod', kind: 'api-key',
  createdAt: '2026-01-01', lastRotatedAt: '2026-12-01', policyDaysOverride: null,
  dependents: [], criticality: 'medium', exception: null, evidenceUrl: '', notes: '', ...over });

describe('policy engine + exceptions', () => {
  it('overdue prod key flagged, fresh key not', () => {
    const f = findings([mk({ name: 'Old', lastRotatedAt: '2026-08-01' }), mk({ name: 'Fresh', lastRotatedAt: '2026-12-20' })], DEFAULT_POLICIES, today);
    expect(f.some(x => x.title.includes('Overdue') && x.secretName === 'Old')).toBe(true);
    expect(f.some(x => x.secretName === 'Fresh')).toBe(false);
  });
  it('active exception suppresses overdue; expired exception reinstates it', () => {
    const active = mk({ lastRotatedAt: '2026-08-01', exception: { reason: 'freeze', approvedBy: 'ciso', expiresAt: '2027-02-01' } });
    expect(assess(active, DEFAULT_POLICIES, today).status).toBe('exception');
    const expired = mk({ lastRotatedAt: '2026-08-01', exception: { reason: 'freeze', approvedBy: 'ciso', expiresAt: '2026-12-01' } });
    const a = assess(expired, DEFAULT_POLICIES, today);
    expect(a.status).toBe('overdue'); expect(a.exceptionExpired).toBe(true);
    expect(findings([expired], DEFAULT_POLICIES, today).some(x => x.title.includes('Exception expired'))).toBe(true);
  });
  it('exception without approver is not honored', () => {
    const s = mk({ lastRotatedAt: '2026-08-01', exception: { reason: 'freeze', approvedBy: '', expiresAt: '2027-02-01' } });
    expect(assess(s, DEFAULT_POLICIES, today).status).toBe('overdue');
  });
  it('api-token cap and per-secret override win over env policy', () => {
    const tok = mk({ environment: 'dev', kind: 'api-token', lastRotatedAt: '2026-06-01' });
    expect(assess(tok, DEFAULT_POLICIES, today).policyDays).toBe(180);
    expect(assess(tok, DEFAULT_POLICIES, today).status).toBe('overdue');
    const cert = mk({ policyDaysOverride: 365, lastRotatedAt: '2026-06-01' });
    expect(assess(cert, DEFAULT_POLICIES, today).status).toBe('ok');
  });
  it('unknown dates read unknown, never overdue', () => {
    const s = mk({ createdAt: 'not-a-date', lastRotatedAt: '' });
    const a = assess(s, DEFAULT_POLICIES, today);
    expect(a.status).toBe('unknown'); expect(a.daysLeft).toBeNull();
    expect(findings([s], DEFAULT_POLICIES, today).some(x => x.title.includes('Overdue'))).toBe(false);
  });
  it('never-rotated ages from creation', () => {
    const a = assess(mk({ createdAt: '2026-01-01', lastRotatedAt: '' }), DEFAULT_POLICIES, today);
    expect(a.neverRotated).toBe(true); expect(a.status).toBe('overdue');
  });
});

describe('secret values refused (hostile)', () => {
  it('detects common secret shapes', () => {
    expect(detectSecretValue('AKIAIOSFODNN7EXAMPLE')).toBeTruthy();
    expect(detectSecretValue('ghp_' + 'a'.repeat(36))).toBeTruthy();
    expect(detectSecretValue('-----BEGIN PRIVATE KEY-----')).toBeTruthy();
    expect(detectSecretValue('postgres://user:hunter2@db:5432/x')).toBeTruthy();
    expect(detectSecretValue('password=hunter2')).toBeTruthy();
    expect(detectSecretValue('Payments API key')).toBeNull();
  });
  it('import refuses a secret_value column and labelled values', () => {
    const csv = 'name,system,owner,environment,created_at,secret_value\nKey A,sys,team,prod,2026-01-01,supersecret123';
    const r = importInventory(csv);
    expect(r.items.length).toBe(0); expect(r.errors.join(' ')).toMatch(/never imports secret values/);
    const csv2 = 'name,notes\nKey B,password=hunter2';
    expect(importInventory(csv2).items.length).toBe(0);
  });
  it('unsafe evidence schemes rejected/dropped', () => {
    expect(validateMeta(mk({ evidenceUrl: 'javascript:alert(1)' })).length).toBeGreaterThan(0);
    const r = importInventory('name,evidence_url\nKey C,javascript:alert(1)');
    expect(r.items.length).toBe(0);
  });
  it('valid CSV import + formula-guarded audit export', () => {
    const csv = 'name,system,owner,environment,kind,created_at,last_rotated_at,dependents\n"=2+5 evil",sys,team,prod,api-key,2026-01-01,2026-08-01,api;worker';
    const r = importInventory(csv);
    expect(r.items.length).toBe(1); expect(r.items[0].dependents).toEqual(['api', 'worker']);
    const out = auditCsv(r.items, DEFAULT_POLICIES, today);
    expect(out).toContain("'=2+5 evil"); expect(out).toContain('overdue');
  });
  it('sample: overdue + expired-exception flagged, fresh not', () => {
    const f = findings(sampleData(today), DEFAULT_POLICIES, today);
    expect(f.some(x => x.severity === 'CRITICAL')).toBe(true);
    expect(f.some(x => x.title.includes('Exception expired'))).toBe(true);
    expect(f.some(x => x.secretName.includes('TLS'))).toBe(false);
  });
});
