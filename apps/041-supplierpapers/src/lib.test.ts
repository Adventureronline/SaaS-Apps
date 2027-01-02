import { describe, expect, it } from 'vitest';
import { addDocument, assessRequirement, chaseList, compliance, evidenceCsv, evidenceMarkdown,
  expiryIcs, exportBackup, importBackup, mergeImport, metrics, parseDocType, parseImport,
  sampleState, templateFor, type State, type Supplier, type SupplierDoc } from './lib';

const NOW = new Date('2027-01-02T12:00:00Z');
const sup = (p: Partial<Supplier> = {}): Supplier => ({ id: 's1', name: 'Acme', category: 'software',
  contact: 'ops@acme.test', requiredTypes: null, source: 'test', checkedAt: NOW.toISOString(), ...p });
const doc = (p: Partial<SupplierDoc> = {}): SupplierDoc => ({ id: Math.random().toString(36).slice(2),
  supplierId: 's1', supplierName: 'Acme', type: 'insurance', title: '', issuer: 'Insurer',
  reference: 'P1', issuedAt: '2026-01-01T00:00:00Z', expiryAt: '2027-12-01T00:00:00Z',
  expiryState: 'dated', status: 'active', source: 'test', checkedAt: NOW.toISOString(), ...p });
const fullSet = () => [doc(), doc({ type: 'nda' }), doc({ type: 'tax' })];

describe('templates', () => {
  it('category templates differ; unknown category gets default set', () => {
    expect(templateFor('manufacturing')).toContain('iso');
    expect(templateFor('software')).toContain('nda');
    expect(templateFor('whatever')).toEqual(['insurance', 'tax', 'nda']);
  });
});

describe('compliance hostile cases', () => {
  it('complete when every required type has a current dated doc', () => {
    expect(compliance(sup(), fullSet(), NOW).category).toBe('complete');
  });
  it('missing required type is a finding, never complete', () => {
    const c = compliance(sup(), [doc(), doc({ type: 'nda' })], NOW);
    expect(c.category).toBe('missing');
    expect(c.findings.some(f => f.code === 'missing' && f.type === 'tax')).toBe(true);
  });
  it('superseded-only document does not satisfy the requirement (inverse)', () => {
    const docs = [doc({ status: 'superseded' }), doc({ type: 'nda' }), doc({ type: 'tax' })];
    expect(compliance(sup(), docs, NOW).category).toBe('missing');
  });
  it('superseded old copy beside current doc is fine', () => {
    const docs = [...fullSet(), doc({ status: 'superseded', expiryAt: '2026-01-01T00:00:00Z' })];
    expect(compliance(sup(), docs, NOW).category).toBe('complete');
  });
  it('revoked-only does not satisfy; expired current doc is expired category', () => {
    expect(assessRequirement('insurance', [doc({ status: 'revoked' })], NOW).state).toBe('missing');
    const docs = [doc({ expiryAt: '2026-12-01T00:00:00Z' }), doc({ type: 'nda' }), doc({ type: 'tax' })];
    expect(compliance(sup(), docs, NOW).category).toBe('expired');
  });
  it('unknown expiry never compliant', () => {
    const docs = [doc({ expiryAt: null, expiryState: 'unknown' }), doc({ type: 'nda' }), doc({ type: 'tax' })];
    const c = compliance(sup(), docs, NOW);
    expect(c.category).toBe('unknown');
    expect(c.findings.some(f => f.code === 'unknown')).toBe(true);
  });
  it('no-expiry and unknown status are unknown, not ok', () => {
    expect(assessRequirement('tax', [doc({ type: 'tax', expiryAt: null, expiryState: 'none' })], NOW).state).toBe('unknown');
    expect(assessRequirement('tax', [doc({ type: 'tax', status: 'unknown' })], NOW).state).toBe('unknown');
  });
  it('expiring within 30d; boundary 30 expiring, 31 ok', () => {
    expect(assessRequirement('insurance', [doc({ expiryAt: '2027-02-01T00:00:00Z' })], NOW).state).toBe('expiring');
    expect(assessRequirement('insurance', [doc({ expiryAt: '2027-02-02T00:00:00Z' })], NOW).state).toBe('ok');
  });
  it('newer renewal rescues an expired older active doc', () => {
    const docs = [doc({ expiryAt: '2026-12-01T00:00:00Z' }), doc({ expiryAt: '2028-01-01T00:00:00Z', reference: 'P2' })];
    expect(assessRequirement('insurance', docs, NOW).state).toBe('ok');
  });
  it('custom requiredTypes override template', () => {
    expect(compliance(sup({ requiredTypes: ['audit'] }), [doc({ type: 'audit' })], NOW).category).toBe('complete');
  });
});

describe('import', () => {
  it('CSV aliases, supplier grouping, blank expiry = none, missing column = unknown', () => {
    const csv = 'Vendor,Category,Document Type,Issuer,Policy Number,Expiry Date,Status\n'
      + 'Acme,software,Insurance,InsCo,P1,2027-12-01,active\n'
      + 'Acme,software,NDA,Legal,N1,,active\n';
    const r = parseImport(csv, 'test');
    expect(r.suppliers).toHaveLength(1);
    expect(r.documents).toHaveLength(2);
    expect(r.documents[1].expiryState).toBe('none');
    const noCol = parseImport('vendor,document_type\nAcme,Tax\n', 'test');
    expect(noCol.documents[0].expiryState).toBe('unknown');
    expect(noCol.documents[0].status).toBe('unknown');
  });
  it('bad rows counted, secrets dropped/redacted, duplicates deduped', () => {
    const rows = JSON.stringify([
      { supplier: 'Acme', type: 'insurance', expiry: '2027-12-01', status: 'active', api_key: 'sk-abcdefgh12345678' },
      { supplier: 'Acme', type: 'insurance', expiry: '2027-12-01', status: 'active' },
      { type: 'tax' },
      { supplier: 'sk-abcdefgh12345678', type: 'tax' },
    ]);
    const r = parseImport(rows, 'test');
    expect(r.documents).toHaveLength(1);
    expect(r.duplicates).toBe(1);
    expect(r.skipped).toBe(2);
    expect(r.redacted).toBeGreaterThan(0);
    expect(JSON.stringify(r)).not.toContain('sk-abcdefgh');
  });
  it('doc type parsing incl. ISO 27001 and SOC 2', () => {
    expect(parseDocType('ISO 27001 certificate')).toBe('iso');
    expect(parseDocType('SOC 2 report')).toBe('audit');
    expect(parseDocType('VAT registration')).toBe('tax');
    expect(parseDocType('mystery paper')).toBe('unknown');
  });
  it('merge purges sample and diffs; partial keeps removed, full drops', () => {
    const sample = sampleState(NOW);
    const incoming = parseImport('vendor,category,document_type,expiry,status\nRealCo,software,insurance,2028-01-01,active\n', 'test');
    const merged = mergeImport(sample, incoming);
    expect(merged.state.suppliers.every(s => !s.sample)).toBe(true);
    expect(merged.state.documents.every(d => !d.sample)).toBe(true);
    const again = mergeImport(merged.state, parseImport(
      'vendor,category,document_type,expiry,status\nOtherCo,software,tax,2028-01-01,active\n', 'test'));
    expect(again.state.suppliers.map(s => s.name)).toContain('RealCo');
    const full = mergeImport(merged.state, parseImport(
      'vendor,category,document_type,expiry,status\nOtherCo,software,tax,2028-01-01,active\n', 'test'), true);
    expect(full.state.documents.every(d => d.supplierName === 'OtherCo')).toBe(true);
  });
});

describe('sample, metrics, exports, backup', () => {
  it('sample-only metrics null; sample excluded from exports', () => {
    const s = sampleState(NOW);
    expect(metrics(s, NOW)).toBeNull();
    expect(evidenceMarkdown(s, NOW)).not.toContain('SAMPLE Acme');
    expect(evidenceCsv(s, NOW).trim().split('\n')).toHaveLength(1);
    expect(exportBackup(s)).not.toContain('SAMPLE');
  });
  it('addDocument purges sample', () => {
    const s = addDocument(sampleState(NOW), doc({ supplierId: 'x', supplierName: 'RealCo' }));
    expect(s.suppliers).toHaveLength(1);
    expect(s.documents).toHaveLength(1);
  });
  it('chase list worst-first, complete excluded', () => {
    const state: State = { suppliers: [sup(), sup({ id: 's2', name: 'Beta' })],
      documents: [...fullSet(), doc({ supplierId: 's2', supplierName: 'Beta', expiryAt: '2026-01-01T00:00:00Z' })] };
    const chase = chaseList(state, NOW);
    expect(chase).toHaveLength(1);
    expect(chase[0].supplier.name).toBe('Beta');
  });
  it('evidence markdown escaped, csv formula-guarded, ics future active only', () => {
    const state: State = { suppliers: [sup({ name: '=Evil|Co' })],
      documents: [doc({ supplierName: '=Evil|Co' }), doc({ supplierName: '=Evil|Co', type: 'nda', status: 'superseded' })] };
    expect(evidenceMarkdown(state, NOW)).toContain('\\=Evil\\|Co');
    expect(evidenceCsv(state, NOW)).toContain("'=Evil|Co");
    const { events, excluded } = expiryIcs(state, NOW);
    expect(events).toBe(1);
    expect(excluded).toBe(1);
  });
  it('backup round-trip; hostile secret/sample rows sanitized', () => {
    const state: State = { suppliers: [sup()], documents: fullSet() };
    const restored = importBackup(exportBackup(state))!;
    expect(restored.suppliers).toHaveLength(1);
    expect(restored.documents).toHaveLength(3);
    const hostile = importBackup(JSON.stringify({
      suppliers: [{ name: 'Real', sample: false }, { name: 'SAMPLE X', sample: true }],
      documents: [{ supplierName: 'Real', type: 'tax', status: 'active', expiryAt: '2028-01-01' },
        { supplierName: 'sk-abcdefgh12345678', type: 'tax' }],
    }))!;
    expect(hostile.suppliers.map(s => s.name)).toEqual(['Real']);
    expect(hostile.documents).toHaveLength(1);
  });
});
