import { describe, it, expect } from 'vitest';
import { assess, findings, calendar, importInventory, detectSecretValue, validateMeta, auditCsv,
  sampleData, mergeImport, clearSamples, realItems, exportBackup, parseBackup, stripSecretFields,
  DEFAULT_POLICIES, SecretMeta } from './lib';
// Local calendar date: policy maths uses the local day (exception boundary).
const today = new Date(2026, 11, 31);
const mk = (over: Partial<SecretMeta>): SecretMeta => ({
  id: 'x', name: 'Key', system: 'sys', owner: 'team', environment: 'prod', kind: 'api-key',
  createdAt: '2026-01-01', lastRotatedAt: '2026-12-01', policyDaysOverride: null,
  dependents: [], criticality: 'medium', exception: null, evidenceUrl: '', notes: '',
  source: 'manual', importedAt: '2026-12-31', rotationEnabled: null, ...over });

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
  it('exception expiry boundary is the LOCAL date: honored through expiry day, expired next day', () => {
    const s = mk({ lastRotatedAt: '2026-08-01', exception: { reason: 'freeze', approvedBy: 'ciso', expiresAt: '2026-12-31' } });
    // 23:59 local on the expiry day — still honored.
    expect(assess(s, DEFAULT_POLICIES, new Date(2026, 11, 31, 23, 59)).status).toBe('exception');
    // 00:01 local the next day — expired, overdue finding back.
    const after = assess(s, DEFAULT_POLICIES, new Date(2027, 0, 1, 0, 1));
    expect(after.status).toBe('overdue'); expect(after.exceptionExpired).toBe(true);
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

describe('hostile: unknown environment', () => {
  it('unknown env has no policy and never reads ok (not lax dev 365d)', () => {
    // 200 days old: would be "ok" under dev 365d, overdue under prod 90d.
    const s = mk({ environment: 'unknown', lastRotatedAt: '2026-06-14', createdAt: '2026-06-14' });
    const a = assess(s, DEFAULT_POLICIES, today);
    expect(a.status).toBe('needs-classification');
    expect(a.policyDays).toBeNull(); expect(a.dueDate).toBeNull();
    expect(findings([s], DEFAULT_POLICIES, today).some(x => x.title.includes('Needs classification'))).toBe(true);
  });
  it('unknown env stays needs-classification even with an override or exception', () => {
    const s = mk({ environment: 'unknown', policyDaysOverride: 3650, lastRotatedAt: '2026-12-30' });
    expect(assess(s, DEFAULT_POLICIES, today).status).toBe('needs-classification');
    const e = mk({ environment: 'unknown', policyDaysOverride: 30, lastRotatedAt: '2026-01-01',
      exception: { reason: 'r', approvedBy: 'ciso', expiresAt: '2027-06-01' } });
    expect(assess(e, DEFAULT_POLICIES, today).status).toBe('needs-classification');
  });
  it('import without environment imports as unknown, never dev', () => {
    const r = importInventory('name,system,created_at,last_rotated_at\nMystery key,sys,2026-01-01,2026-06-14');
    expect(r.items[0].environment).toBe('unknown');
    expect(assess(r.items[0], DEFAULT_POLICIES, today).status).toBe('needs-classification');
    const r2 = importInventory('name,environment\nK,production\nK2,whatever\nK3,dev');
    expect(r2.items.map(i => i.environment)).toEqual(['prod', 'unknown', 'dev']);
  });
});

describe('hostile: future / impossible dates', () => {
  it('future last-rotated reads invalid/unknown, never ok', () => {
    const s = mk({ lastRotatedAt: '2027-06-01' });
    const a = assess(s, DEFAULT_POLICIES, today);
    expect(a.status).toBe('unknown'); expect(a.invalidDate).toMatch(/future/);
    expect(a.daysLeft).toBeNull(); expect(a.dueDate).toBeNull();
    expect(findings([s], DEFAULT_POLICIES, today).some(x => x.title.includes('Invalid date'))).toBe(true);
    expect(calendar([s], DEFAULT_POLICIES, today).length).toBe(0);
  });
  it('future created and rotated-before-created are invalid too', () => {
    expect(assess(mk({ createdAt: '2027-01-15', lastRotatedAt: '' }), DEFAULT_POLICIES, today).invalidDate).toMatch(/future/);
    expect(assess(mk({ createdAt: '2026-06-01', lastRotatedAt: '2026-01-01' }), DEFAULT_POLICIES, today).invalidDate).toMatch(/before/);
  });
});

describe('secret values refused/stripped (hostile)', () => {
  it('detects common secret shapes', () => {
    expect(detectSecretValue('AKIAIOSFODNN7EXAMPLE')).toBeTruthy();
    expect(detectSecretValue('ghp_' + 'a'.repeat(36))).toBeTruthy();
    expect(detectSecretValue('-----BEGIN PRIVATE KEY-----')).toBeTruthy();
    expect(detectSecretValue('postgres://user:hunter2@db:5432/x')).toBeTruthy();
    expect(detectSecretValue('password=hunter2')).toBeTruthy();
    expect(detectSecretValue('sk_live_' + 'a'.repeat(24))).toBeTruthy();
    expect(detectSecretValue('glpat-' + 'a'.repeat(20))).toBeTruthy();
    expect(detectSecretValue('Payments API key')).toBeNull();
  });
  it('import strips secret_value/password columns, counted, value nowhere in output', () => {
    const csv = 'name,system,owner,environment,created_at,secret_value,password\nKey A,sys,team,prod,2026-01-01,supersecret123,hunter2pw';
    const r = importInventory(csv);
    expect(r.strippedSecretFields).toBe(2);
    expect(r.items.length).toBe(1);
    expect(JSON.stringify(r.items)).not.toContain('supersecret123');
    expect(JSON.stringify(r.items)).not.toContain('hunter2pw');
    expect(r.notices.join(' ')).toMatch(/Stripped 2 secret-value field/);
    const csv2 = 'name,notes\nKey B,password=hunter2';
    const r2 = importInventory(csv2);
    expect(JSON.stringify(r2.items)).not.toContain('hunter2');
  });
  it('nested value fields stripped; metadata keys like password_last_changed kept', () => {
    const { clean, stripped } = stripSecretFields({
      name: 'K', SecretString: 'abc', nested: { api_key: 'xyz', password_last_changed: '2026-01-01' },
      Tags: [{ Key: 'env', Value: 'prod' }] });
    expect(stripped).toBe(2);
    expect(JSON.stringify(clean)).not.toContain('abc');
    expect(clean.nested.password_last_changed).toBe('2026-01-01');
    expect(clean.Tags[0].Value).toBe('prod');
  });
  it('unsafe evidence schemes rejected/dropped', () => {
    expect(validateMeta(mk({ evidenceUrl: 'javascript:alert(1)' })).length).toBeGreaterThan(0);
    const r = importInventory('name,evidence_url\nKey C,javascript:alert(1)');
    expect(r.items[0].evidenceUrl).toBe('');
  });
  it('valid CSV import + formula-guarded audit export with provenance', () => {
    const csv = 'name,system,owner,environment,kind,created_at,last_rotated_at,dependents\n"=2+5 evil",sys,team,prod,api-key,2026-01-01,2026-08-01,api;worker';
    const r = importInventory(csv);
    expect(r.items.length).toBe(1); expect(r.items[0].dependents).toEqual(['api', 'worker']);
    expect(r.items[0].source).toBe('import:csv');
    const out = auditCsv(r.items, DEFAULT_POLICIES, today);
    expect(out).toContain("'=2+5 evil"); expect(out).toContain('overdue'); expect(out).toContain('import:csv');
  });
});

describe('sample handling', () => {
  it('sample findings only when explicitly included (labelled demo)', () => {
    const samples = sampleData(today);
    expect(findings(samples, DEFAULT_POLICIES, today).length).toBe(0);
    const f = findings(samples, DEFAULT_POLICIES, today, { includeSample: true });
    expect(f.some(x => x.severity === 'CRITICAL')).toBe(true);
    expect(f.some(x => x.title.includes('Exception expired'))).toBe(true);
    expect(f.some(x => x.secretName.includes('TLS'))).toBe(false);
  });
  it('sample never in calendar or audit export', () => {
    const mixed = [...sampleData(today), mk({ name: 'Real key', lastRotatedAt: '2026-08-01' })];
    expect(calendar(mixed, DEFAULT_POLICIES, today).map(a => a.secret.name)).toEqual(['Real key']);
    const out = auditCsv(mixed, DEFAULT_POLICIES, today);
    expect(out).toContain('Real key'); expect(out).not.toContain('SAMPLE');
  });
  it('first real add/import purges samples; clearSamples keeps real inventory', () => {
    const withSamples = sampleData(today);
    const r = mergeImport(withSamples, [mk({ name: 'Real key' })]);
    expect(r.purgedSamples).toBe(5);
    expect(r.items.length).toBe(1); expect(realItems(r.items).length).toBe(1);
    const mixed = [...sampleData(today), mk({ name: 'Real key' })];
    expect(clearSamples(mixed).map(s => s.name)).toEqual(['Real key']);
  });
});

describe('dedupe / upsert', () => {
  it('re-import updates in place, preserves dependents/exception/owner/classification', () => {
    const first = importInventory(JSON.stringify([{
      name: 'Payments key', system: 'Stripe', owner: 'platform', environment: 'prod',
      created_at: '2025-01-01', last_rotated_at: '2026-08-01', dependents: ['checkout'],
      exception_expires_at: '2027-03-01', exception_approved_by: 'ciso', exception_reason: 'freeze',
    }])).items;
    const second = importInventory('name,system,last_rotated_at\nPayments key,Stripe,2026-12-15').items;
    const r = mergeImport(first, second);
    expect(r.items.length).toBe(1); expect(r.added).toBe(0); expect(r.updated).toBe(1);
    const s = r.items[0];
    expect(s.lastRotatedAt).toBe('2026-12-15'); // fresh date wins
    expect(s.environment).toBe('prod'); // unknown re-import does not unclassify
    expect(s.owner).toBe('platform');
    expect(s.dependents).toEqual(['checkout']);
    expect(s.exception?.expiresAt).toBe('2027-03-01');
  });
  it('duplicates inside one import collapse', () => {
    const r = mergeImport([], importInventory('name,system\nK,sys\nK,sys').items);
    expect(r.items.length).toBe(1);
  });
});

describe('backup round-trip', () => {
  it('export → restore preserves dates, dependents, exception, policy, provenance', () => {
    const items = [mk({ name: 'Round trip', dependents: ['api', 'worker'], policyDaysOverride: 45,
      exception: { reason: 'freeze', approvedBy: 'ciso', expiresAt: '2027-03-01' },
      source: 'import:aws-secrets-manager', rotationEnabled: false, notes: 'kept' })];
    const text = exportBackup(items, { ...DEFAULT_POLICIES, prod: 60 },
      [{ at: '2026-12-31T00:00:00Z', action: 'added', secretName: 'Round trip', detail: 'x' }]);
    const back = parseBackup(text)!;
    expect(back).not.toBeNull();
    expect(back.policies?.prod).toBe(60);
    expect(back.audit.length).toBe(1);
    const s = back.items[0];
    expect(s.createdAt).toBe('2026-01-01'); expect(s.lastRotatedAt).toBe('2026-12-01');
    expect(s.dependents).toEqual(['api', 'worker']);
    expect(s.exception).toEqual({ reason: 'freeze', approvedBy: 'ciso', expiresAt: '2027-03-01' });
    expect(s.policyDaysOverride).toBe(45);
    expect(s.source).toBe('import:aws-secrets-manager');
    expect(s.rotationEnabled).toBe(false);
    expect(s.notes).toBe('kept');
    // Restoring over the same inventory dedupes instead of duplicating.
    expect(mergeImport(items, back.items).items.length).toBe(1);
  });
  it('backup containing a planted value field is stripped on restore', () => {
    const poisoned = JSON.stringify({ app: 'rotatewise', version: '0.2.0', items: [
      { name: 'K', system: 'sys', environment: 'prod', secret_value: 'planted-value-123' }] });
    const back = parseBackup(poisoned)!;
    expect(back.strippedSecretFields).toBe(1);
    expect(JSON.stringify(back.items)).not.toContain('planted-value-123');
  });
});

describe('cloud metadata imports', () => {
  it('IAM credential report: password + active keys, unknown env, no values', () => {
    const csv = [
      'user,arn,user_creation_time,password_enabled,password_last_used,password_last_changed,password_next_rotation,mfa_active,access_key_1_active,access_key_1_last_rotated,access_key_1_last_used_date,access_key_2_active,access_key_2_last_rotated',
      'alice,arn:aws:iam::123456789012:user/alice,2025-01-01T00:00:00+00:00,true,2026-12-01T00:00:00+00:00,2026-06-01T00:00:00+00:00,2026-08-30T00:00:00+00:00,false,true,2026-03-01T00:00:00+00:00,2026-12-20T00:00:00+00:00,false,N/A',
      'bob,arn:aws:iam::123456789012:user/bob,2025-06-01T00:00:00+00:00,not_supported,N/A,N/A,N/A,true,false,N/A,N/A,false,N/A',
    ].join('\n');
    const r = importInventory(csv);
    expect(r.format).toBe('iam-credential-report');
    expect(r.items.map(i => i.name)).toEqual(['IAM user alice — console password', 'IAM user alice — access key 1']);
    const pw = r.items[0];
    expect(pw.kind).toBe('password'); expect(pw.environment).toBe('unknown');
    expect(pw.lastRotatedAt).toBe('2026-06-01'); expect(pw.policyDaysOverride).toBe(90);
    expect(pw.notes).toMatch(/MFA not active/);
    expect(assess(pw, DEFAULT_POLICIES, today).status).toBe('needs-classification');
    expect(r.items[1].lastRotatedAt).toBe('2026-03-01');
    expect(r.items[1].source).toBe('import:iam-credential-report');
  });
  it('AWS Secrets Manager list-secrets: rotation metadata, SecretString stripped+counted', () => {
    const json = JSON.stringify({ SecretList: [{
      Name: 'prod/payments', ARN: 'arn:aws:secretsmanager:us-east-1:123456789012:secret:prod/payments',
      Description: 'payments creds', CreatedDate: '2025-01-01T00:00:00Z',
      LastChangedDate: '2026-11-01T00:00:00Z', LastRotatedDate: '2026-11-01T00:00:00Z',
      RotationEnabled: false, RotationRules: { AutomaticallyAfterDays: 30 },
      SecretString: '{"password":"planted-aws-value"}',
      Tags: [{ Key: 'environment', Value: 'prod' }, { Key: 'owner', Value: 'platform' }],
    }, {
      Name: 'mystery', CreatedDate: 1735689600, RotationEnabled: true,
    }] });
    const r = importInventory(json);
    expect(r.format).toBe('aws-secrets-manager');
    expect(r.strippedSecretFields).toBe(1);
    expect(JSON.stringify(r.items)).not.toContain('planted-aws-value');
    const s = r.items[0];
    expect(s.environment).toBe('prod'); expect(s.owner).toBe('platform');
    expect(s.lastRotatedAt).toBe('2026-11-01'); expect(s.policyDaysOverride).toBe(30);
    expect(s.rotationEnabled).toBe(false);
    expect(findings([s], DEFAULT_POLICIES, today).some(f => f.title.includes('Auto-rotation off'))).toBe(true);
    expect(r.items[1].environment).toBe('unknown'); // no tag → needs classification
    expect(r.items[1].createdAt).toBe('2025-01-01'); // epoch seconds handled
  });
  it('Azure Key Vault secret list: updated as labelled proxy, value stripped', () => {
    const json = JSON.stringify([{
      name: 'db-conn', id: 'https://myvault.vault.azure.net/secrets/db-conn/abc',
      attributes: { enabled: true, created: '2025-01-01T00:00:00Z', updated: '2026-10-01T00:00:00Z', expires: '2027-01-01T00:00:00Z' },
      tags: { environment: 'staging', owner: 'data' }, value: 'planted-azure-value',
    }]);
    const r = importInventory(json);
    expect(r.format).toBe('azure-key-vault');
    expect(r.strippedSecretFields).toBe(1);
    expect(JSON.stringify(r.items)).not.toContain('planted-azure-value');
    expect(r.items[0].system).toContain('myvault');
    expect(r.items[0].environment).toBe('staging');
    expect(r.items[0].lastRotatedAt).toBe('2026-10-01');
    expect(r.items[0].notes).toMatch(/proxy/);
  });
});
