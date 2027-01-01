import { describe, it, expect } from 'vitest';
import { simulate, simulateStep, blastRadius, applyWhatIf, diffResults, parseImport,
  exportCSV, exportMarkdown, estimateSuggestion, parseSuggestions, samplePermissions, sampleSteps,
  type Permission, type Step } from './lib';

const perm = (o: Partial<Permission>): Permission => ({ id: 'p1', tool: 'payments', action: 'pay',
  resourcePattern: 'invoices/*', environment: 'any', maxAmount: 500, maxRecords: null,
  approvalRequired: false, deny: false, enabled: true, ...o });
const step = (o: Partial<Step>): Step => ({ id: 's1', label: 't', tool: 'payments', action: 'pay',
  resource: 'invoices/1', amount: 100, records: null, environment: 'staging', ...o });

describe('simulator rules', () => {
  it('explicit deny overrides allow', () => {
    const perms = [perm({}), perm({ id: 'p2', deny: true })];
    expect(simulateStep(step({}), perms).decision).toBe('DENY');
    expect(simulateStep(step({}), perms).reasons.join(' ')).toMatch(/deny overrides/i);
  });
  it('at-cap allowed, one cent over cap needs approval (hand-checked boundary)', () => {
    expect(simulateStep(step({ amount: 500 }), [perm({})]).decision).toBe('ALLOW');
    expect(simulateStep(step({ amount: 500.01 }), [perm({})]).decision).toBe('NEEDS APPROVAL');
    expect(simulateStep(step({ amount: 499.99 }), [perm({})]).decision).toBe('ALLOW');
  });
  it('records at limit allowed, over limit needs approval', () => {
    const p = perm({ tool: 'crm', action: 'read', resourcePattern: 'customers/*', maxAmount: null, maxRecords: 500 });
    const s = step({ tool: 'crm', action: 'read', resource: 'customers/a', amount: null, records: 500 });
    expect(simulateStep(s, [p]).decision).toBe('ALLOW');
    expect(simulateStep({ ...s, records: 501 }, [p]).decision).toBe('NEEDS APPROVAL');
  });
  it('unknown tool and unknown action are denied', () => {
    expect(simulateStep(step({ tool: 'browser' }), [perm({})]).decision).toBe('DENY');
    expect(simulateStep(step({ action: 'teleport' }), [perm({})]).decision).toBe('DENY');
    expect(simulateStep(step({ environment: 'moon' }), [perm({})]).decision).toBe('DENY');
  });
  it('prod delete/send/pay/execute never plain ALLOW', () => {
    for (const action of ['delete','send','pay','execute'] as const) {
      const p = perm({ tool: 'x', action, resourcePattern: '*', environment: 'prod', maxAmount: 99999 });
      const s = step({ tool: 'x', action, resource: 'anything', amount: 1, environment: 'prod' });
      expect(simulateStep(s, [p]).decision).toBe('NEEDS APPROVAL');
    }
    // prod read/write can be plain ALLOW
    const p = perm({ tool: 'x', action: 'write', resourcePattern: '*', environment: 'prod', maxAmount: null });
    expect(simulateStep(step({ tool: 'x', action: 'write', resource: 'a', amount: null, environment: 'prod' }), [p]).decision).toBe('ALLOW');
  });
  it('environment mismatch denies', () => {
    const p = perm({ tool: 'db', action: 'write', resourcePattern: 'tables/*', environment: 'staging', maxAmount: null });
    const s = step({ tool: 'db', action: 'write', resource: 'tables/users', amount: null, environment: 'prod' });
    const r = simulateStep(s, [p]);
    expect(r.decision).toBe('DENY'); expect(r.reasons.join(' ')).toMatch(/environment mismatch/i);
  });
  it('uncapped pay needs approval; approvalRequired flag needs approval', () => {
    expect(simulateStep(step({}), [perm({ maxAmount: null })]).decision).toBe('NEEDS APPROVAL');
    expect(simulateStep(step({}), [perm({ approvalRequired: true })]).decision).toBe('NEEDS APPROVAL');
  });
  it('sample scenario covers all three decisions', () => {
    const rs = simulate(sampleSteps(), samplePermissions());
    const by = Object.fromEntries(rs.map(r => [r.step.id, r.decision]));
    expect(by).toEqual({ s1: 'ALLOW', s2: 'NEEDS APPROVAL', s3: 'ALLOW', s4: 'NEEDS APPROVAL',
      s5: 'DENY', s6: 'DENY', s7: 'DENY', s8: 'DENY' });
    const b = blastRadius(rs);
    expect(b.allow).toBe(2); expect(b.needsApproval).toBe(2); expect(b.deny).toBe(4);
    expect(b.spendAllowed).toBe(500); expect(b.spendPending).toBe(2400);
    expect(b.approvalQueue.length).toBe(2);
  });
  it('empty blast radius is unknown, not zero-risk', () => {
    expect(blastRadius([]).meterReasons.join(' ')).toMatch(/unknown/i);
  });
});

describe('what-if', () => {
  it('disable tool / lower cap / require approval diff; inverse restores', () => {
    const perms = samplePermissions(), steps = sampleSteps();
    const base = simulate(steps, perms);
    const off = simulate(steps, applyWhatIf(perms, { disabledTools: ['crm'], requireApprovalTools: [], capOverrides: {} }));
    expect(diffResults(base, off)).toEqual([{ label: 'SAMPLE read customer list', from: 'ALLOW', to: 'DENY' }]);
    // inverse: no overrides = no diff
    expect(diffResults(base, simulate(steps, applyWhatIf(perms, { disabledTools: [], requireApprovalTools: [], capOverrides: {} })))).toEqual([]);
    const capped = simulate(steps, applyWhatIf(perms, { disabledTools: [], requireApprovalTools: [], capOverrides: { 'p-pay': 100 } }));
    expect(diffResults(base, capped)).toContainEqual(
      { label: 'SAMPLE pay invoice at cap (staging)', from: 'ALLOW', to: 'NEEDS APPROVAL' });
    const appr = simulate(steps, applyWhatIf(perms, { disabledTools: [], requireApprovalTools: ['crm'], capOverrides: {} }));
    expect(diffResults(base, appr)).toContainEqual(
      { label: 'SAMPLE read customer list', from: 'ALLOW', to: 'NEEDS APPROVAL' });
  });
});

describe('import/export/BYOK', () => {
  it('CSV aliases, bad rows skipped+counted', () => {
    const csv = 'step,tool_name,verb,target,value,env\nPay rent,payments,pay,invoices/9,300,staging\nbroken,,pay,x,1,prod\n,db,delete,,0,prod';
    const { steps, skipped } = parseImport(csv);
    expect(steps.length).toBe(1); expect(skipped).toBe(2);
    expect(steps[0]).toMatchObject({ tool: 'payments', action: 'pay', amount: 300, environment: 'staging' });
  });
  it('JSON import {steps:[...]}', () => {
    const { steps } = parseImport(JSON.stringify({ steps: [{ tool: 'crm', action: 'read', resource: 'customers/a' }] }));
    expect(steps[0].environment).toBe('prod');
  });
  it('exports are escaped/formula-guarded and never contain a key', () => {
    const evil = step({ label: '=cmd|calc', resource: 'invoices/|x' });
    const rs = simulate([evil], [perm({})]);
    const csv = exportCSV(rs), md = exportMarkdown([perm({})], rs, blastRadius(rs));
    expect(csv).toContain("'=cmd");
    expect(md).toContain('invoices/\\|x');
    const fakeKey = 'sk-test-SECRET-12345';
    expect(csv).not.toContain(fakeKey); expect(md).not.toContain(fakeKey);
    expect(md).toMatch(/nothing was executed/i);
  });
  it('suggestion estimate has hard cap; suggestions parse unverified steps', () => {
    const e = estimateSuggestion(4000, 99999);
    expect(e.calls).toBe(1); expect(e.maxOutputTokens).toBe(2000); expect(e.tokenCap).toBe(e.estInputTokens + 2000);
    const { steps } = parseSuggestions('Here: [{"tool":"db","action":"delete","resource":"tables/x","environment":"prod"}] done');
    expect(steps.length).toBe(1); expect(steps[0].action).toBe('delete');
    expect(parseSuggestions('no json').steps).toEqual([]);
  });
});
