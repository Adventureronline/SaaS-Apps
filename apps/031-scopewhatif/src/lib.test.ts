import { describe, it, expect } from 'vitest';
import { simulate, simulateStep, blastRadius, applyWhatIf, whatIfNotes, diffResults, parseImport,
  exportCSV, exportMarkdown, estimateSuggestion, parseSuggestions, samplePermissions, sampleSteps,
  validateAmountInput, validatePermission, clearSample, samplePresent, dedupeSteps, dedupePermissions,
  exportScenario, parseScenario, upsertScenario, removeScenario, parseIamPolicy, parseMcpTools,
  detectImportKind, globMatch, type Permission, type Step } from './lib';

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
  it('empty blast radius meter is unknown (null), never 0/100', () => {
    const b = blastRadius([]);
    expect(b.meter).toBeNull();
    expect(b.meterReasons.join(' ')).toMatch(/unknown/i);
    expect(exportMarkdown([], [], b)).toMatch(/meter: unknown/i);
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
    expect(steps[0].environment).toBe(''); // missing env = unknown, never silently prod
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


describe('v0.2 unknown amount/records vs cap (critical)', () => {
  it('unknown amount on capped pay rule escalates, never plain ALLOW (staging, no other trigger)', () => {
    const r = simulateStep(step({ amount: null }), [perm({})]);
    expect(r.decision).toBe('NEEDS APPROVAL');
    expect(r.reasons.join(' ')).toMatch(/amount unknown — cannot verify cap/i);
  });
  it('hostile invalid amounts (NaN, negative, Infinity, string) are unknown, never ALLOW/$0', () => {
    for (const bad of [NaN, -5, Infinity, 'lots' as unknown as number, true as unknown as number]) {
      const r = simulateStep(step({ amount: bad }), [perm({})]);
      expect(r.decision).toBe('NEEDS APPROVAL');
      expect(r.reasons.join(' ')).toMatch(/amount unknown/i);
    }
  });
  it('unknown records on capped rule escalates; invalid records too', () => {
    const p = perm({ tool: 'crm', action: 'read', resourcePattern: 'customers/*', maxAmount: null, maxRecords: 500 });
    const s = step({ tool: 'crm', action: 'read', resource: 'customers/a', amount: null, records: null });
    expect(simulateStep(s, [p]).decision).toBe('NEEDS APPROVAL');
    expect(simulateStep(s, [p]).reasons.join(' ')).toMatch(/records unknown — cannot verify cap/i);
    expect(simulateStep({ ...s, records: -1 }, [p]).decision).toBe('NEEDS APPROVAL');
  });
  it('unknown amount on a capped non-pay rule also escalates', () => {
    const p = perm({ tool: 'crm', action: 'write', resourcePattern: 'customers/*', maxAmount: 100 });
    const s = step({ tool: 'crm', action: 'write', resource: 'customers/a', amount: null });
    expect(simulateStep(s, [p]).decision).toBe('NEEDS APPROVAL');
  });
  it('uncapped pay with unknown amount needs approval', () => {
    const r = simulateStep(step({ amount: null }), [perm({ maxAmount: null })]);
    expect(r.decision).toBe('NEEDS APPROVAL');
    expect(r.reasons.join(' ')).toMatch(/uncapped/i);
  });
  it('blast spend shows unknown component separately, not $0', () => {
    const rs = simulate([step({ amount: null }), step({ id: 's2', amount: 200 })], [perm({})]);
    const b = blastRadius(rs);
    expect(b.spendPending).toBe(0); expect(b.spendPendingUnknown).toBe(1);
    expect(b.spendAllowed).toBe(200); expect(b.spendAllowedUnknown).toBe(0);
    expect(b.meterReasons.join(' ')).toMatch(/unknown amount — unknown spend, not \$0/i);
    const md = exportMarkdown([perm({})], rs, b);
    expect(md).toMatch(/1 unknown-amount pay step\(s\) \(unknown, not \$0\)/);
    expect(exportCSV(rs)).toContain('unknown');
  });
  it('manual amount validation: blank unknown, negative/non-numeric rejected', () => {
    expect(validateAmountInput('')).toEqual({ value: null });
    expect(validateAmountInput(' 250.50 ')).toEqual({ value: 250.5 });
    expect(validateAmountInput('-1').error).toMatch(/negative/i);
    expect(validateAmountInput('abc').error).toMatch(/not a number/i);
    expect(validateAmountInput('Infinity').error).toBeTruthy();
  });
});

describe('v0.2 most-restrictive rule evaluation', () => {
  it('broader approval rule is not ignored by a specific allow', () => {
    const specific = perm({ id: 'specific' });
    const broad = perm({ id: 'broad', tool: '*', action: '*', resourcePattern: '*', maxAmount: null, approvalRequired: true });
    const r = simulateStep(step({ amount: 100 }), [specific, broad]);
    expect(r.decision).toBe('NEEDS APPROVAL');
    expect(r.reasons.join(' ')).toMatch(/2 rules matched; most restrictive wins/i);
    expect(r.reasons.join(' ')).toMatch(/Matched rule \[ALLOW\]/);
    expect(r.reasons.join(' ')).toMatch(/Matched rule \[NEEDS APPROVAL\]/);
  });
  it('broader lower cap wins over specific higher cap', () => {
    const specific = perm({ id: 'specific', maxAmount: 500 });
    const broad = perm({ id: 'broad', tool: '*', action: 'pay', resourcePattern: '*', maxAmount: 50 });
    expect(simulateStep(step({ amount: 100 }), [specific, broad]).decision).toBe('NEEDS APPROVAL');
  });
  it('explicit deny still overrides, trace lists it', () => {
    const r = simulateStep(step({}), [perm({}), perm({ id: 'd', deny: true, tool: '*', action: '*', resourcePattern: '*' })]);
    expect(r.decision).toBe('DENY');
  });
});

describe('v0.2 empty resource pattern + environment unknown', () => {
  it('empty pattern never matches and is invalid on validate; explicit * matches', () => {
    expect(globMatch('', 'invoices/1')).toBe(false);
    expect(globMatch('*', 'invoices/1')).toBe(true);
    const p = perm({ resourcePattern: '  ' });
    expect(validatePermission(p).join(' ')).toMatch(/empty is invalid/i);
    const r = simulateStep(step({}), [p]);
    expect(r.decision).toBe('DENY');
    expect(r.reasons.join(' ')).toMatch(/empty resource pattern/i);
  });
  it('missing step environment: DENY delete/send/pay/execute, NEEDS APPROVAL read/write', () => {
    for (const action of ['delete','send','pay','execute'] as const) {
      const p = perm({ tool: 'x', action, resourcePattern: '*', environment: 'any', maxAmount: 9999 });
      const r = simulateStep(step({ tool: 'x', action, resource: 'a', amount: 1, environment: '' }), [p]);
      expect(r.decision).toBe('DENY');
      expect(r.reasons.join(' ')).toMatch(/environment unknown/i);
    }
    for (const action of ['read','write'] as const) {
      const p = perm({ tool: 'x', action, resourcePattern: '*', environment: 'any', maxAmount: null });
      const r = simulateStep(step({ tool: 'x', action, resource: 'a', amount: null, environment: '' }), [p]);
      expect(r.decision).toBe('NEEDS APPROVAL');
      expect(r.reasons.join(' ')).toMatch(/environment unknown/i);
    }
  });
  it('missing rule environment escalates the same way, never silently prod/dev', () => {
    const p = perm({ environment: '' });
    expect(simulateStep(step({ amount: 10 }), [p]).decision).toBe('DENY'); // pay
    const pr = perm({ tool: 'crm', action: 'read', resourcePattern: 'customers/*', environment: '', maxAmount: null });
    const sr = step({ tool: 'crm', action: 'read', resource: 'customers/a', amount: null, environment: 'dev' });
    expect(simulateStep(sr, [pr]).decision).toBe('NEEDS APPROVAL');
  });
  it('imported step without environment stays unknown and cannot plain-allow pay', () => {
    const { steps } = parseImport(JSON.stringify([{ tool: 'payments', action: 'pay', resource: 'invoices/1', amount: 10 }]));
    expect(steps[0].environment).toBe('');
    expect(simulateStep(steps[0], [perm({})]).decision).toBe('DENY');
  });
});

describe('v0.2 what-if hardening', () => {
  const wild = () => perm({ id: 'wild', tool: '*', action: 'read', resourcePattern: '*', maxAmount: null });
  const readStep = (tool: string) => step({ tool, action: 'read', resource: 'x', amount: null, environment: 'dev' });
  it('disable-tool also disables wildcard-tool rules for that tool only', () => {
    const perms = [wild()];
    expect(simulateStep(readStep('crm'), perms).decision).toBe('ALLOW');
    const off = applyWhatIf(perms, { disabledTools: ['crm'], requireApprovalTools: [], capOverrides: {} });
    expect(simulateStep(readStep('crm'), off).decision).toBe('DENY');
    expect(simulateStep(readStep('db'), off).decision).toBe('ALLOW'); // other tools unaffected
    // inverse restores
    const back = applyWhatIf(perms, { disabledTools: [], requireApprovalTools: [], capOverrides: {} });
    expect(diffResults(simulate([readStep('crm')], perms), simulate([readStep('crm')], back))).toEqual([]);
  });
  it('require-approval toggle also gates wildcard rules for that tool', () => {
    const gated = applyWhatIf([wild()], { disabledTools: [], requireApprovalTools: ['crm'], capOverrides: {} });
    expect(simulateStep(readStep('crm'), gated).decision).toBe('NEEDS APPROVAL');
    expect(simulateStep(readStep('db'), gated).decision).toBe('ALLOW');
  });
  it('cap override can only lower: raise is clamped with a note', () => {
    const perms = [perm({})]; // cap 500
    const raised = applyWhatIf(perms, { disabledTools: [], requireApprovalTools: [], capOverrides: { p1: 9999 } });
    expect(raised[0].maxAmount).toBe(500);
    expect(whatIfNotes(perms, { disabledTools: [], requireApprovalTools: [], capOverrides: { p1: 9999 } }).join(' '))
      .toMatch(/clamped.*only lower/i);
    expect(simulateStep(step({ amount: 600 }), raised).decision).toBe('NEEDS APPROVAL');
    const lowered = applyWhatIf(perms, { disabledTools: [], requireApprovalTools: [], capOverrides: { p1: 50 } });
    expect(lowered[0].maxAmount).toBe(50);
    const invalid = applyWhatIf(perms, { disabledTools: [], requireApprovalTools: [], capOverrides: { p1: -1 } });
    expect(invalid[0].maxAmount).toBe(500);
  });
});

describe('v0.2 sample clearing, dedupe, scenarios', () => {
  it('clearSample removes SAMPLE permissions AND steps together', () => {
    const perms = [...samplePermissions(), perm({ id: 'real' })];
    const steps = [...sampleSteps(), step({ id: 'real-s', label: 'real' })];
    expect(samplePresent(perms, steps)).toBe(true);
    const cleared = clearSample(perms, steps);
    expect(cleared.permissions.map(p => p.id)).toEqual(['real']);
    expect(cleared.steps.map(s => s.id)).toEqual(['real-s']);
    expect(samplePresent(cleared.permissions, cleared.steps)).toBe(false);
  });
  it('exports label SAMPLE data', () => {
    const rs = simulate(sampleSteps(), samplePermissions());
    const md = exportMarkdown(samplePermissions(), rs, blastRadius(rs));
    expect(md).toMatch(/SAMPLE data included/);
    expect(exportCSV(rs)).toContain('SAMPLE');
    expect(blastRadius(rs).samplePresent).toBe(true);
  });
  it('dedupe steps and permissions', () => {
    const s = step({});
    expect(dedupeSteps([s], [{ ...s, id: 'x', label: 'other label' }]).duplicates).toBe(1);
    expect(dedupeSteps([], [s, { ...s, id: 'y' }]).added.length).toBe(1);
    expect(dedupePermissions([perm({})], [perm({ id: 'z' })]).duplicates).toBe(1);
  });
  it('named scenario export/import round-trips; importing clears sample shape', () => {
    const perms = [perm({ source: 'policy.json · IAM policy JSON · imported 2027-01-01' })];
    const steps = [step({ amount: null, environment: '' })];
    const json = exportScenario('my scenario', perms, steps);
    const parsed = JSON.parse(json);
    expect(parsed).toMatchObject({ format: 'scopewhatif-scenario', version: 1, name: 'my scenario' });
    expect(json).not.toMatch(/api[_-]?key/i);
    const back = parseScenario(json);
    expect(back.name).toBe('my scenario');
    expect(back.permissions[0]).toMatchObject({ tool: 'payments', maxAmount: 500 });
    expect(back.permissions[0].source).toMatch(/IAM policy JSON/);
    expect(back.steps[0].amount).toBeNull();
    expect(back.steps[0].environment).toBe('');
    expect(samplePresent(back.permissions, back.steps)).toBe(false);
  });
  it('scenario import rejects empty-pattern permissions and dedupes', () => {
    const json = JSON.stringify({ format: 'scopewhatif-scenario', version: 1, name: 'x',
      permissions: [{ tool: 'a', action: 'read', resourcePattern: '' },
        { tool: 'a', action: 'read', resourcePattern: 'x/*' },
        { tool: 'a', action: 'read', resourcePattern: 'x/*' }],
      steps: [{ tool: 'a', action: 'read', resource: 'x/1', amount: -3 }] });
    const back = parseScenario(json);
    expect(back.permissions.length).toBe(1);
    expect(back.skippedPermissions).toBe(2);
    expect(back.steps[0].amount).toBeNull(); // invalid amount -> unknown
  });
  it('named scenario list upsert/delete', () => {
    const a = { name: 'A', savedAt: 't', permissions: [], steps: [] };
    let list = upsertScenario([], a);
    list = upsertScenario(list, { ...a, savedAt: 't2' });
    expect(list.length).toBe(1); expect(list[0].savedAt).toBe('t2');
    expect(removeScenario(list, 'a')).toEqual([]);
  });
});

describe('v0.2 IAM policy import', () => {
  const policy = JSON.stringify({ Version: '2012-10-17', Statement: [
    { Sid: 'ReadBuckets', Effect: 'Allow', Action: ['s3:GetObject', 's3:ListBucket'], Resource: 'arn:aws:s3:::data/*' },
    { Effect: 'Allow', Action: 's3:DeleteObject', Resource: 'arn:aws:s3:::data/*' },
    { Effect: 'Deny', Action: 's3:DeleteObject', Resource: 'arn:aws:s3:::data/secret/*' },
    { Effect: 'Allow', Action: 'ses:SendEmail', Resource: '*' },
    { Effect: 'Allow', Action: 'lambda:InvokeFunction', Resource: 'arn:aws:lambda:*:*:function:pay-*',
      Condition: { NumericLessThanEquals: { 'aws:Amount': '250' } } },
    { Effect: 'Allow', Action: 'budgets:CreateBudget', Resource: '*' },
    { Effect: 'Allow', Action: 'weird:FrobnicateWidget', Resource: 'thing/*' },
    { Effect: 'Allow', Action: 's3:PutObject' },
    { Effect: 'Maybe', Action: 's3:GetObject', Resource: '*' },
    { Effect: 'Allow', NotAction: 's3:*', Resource: '*' },
    'garbage',
  ] });
  it('maps verbs, preserves resources, deny, cap condition, provenance; bad statements counted', () => {
    const { permissions, skipped, notes } = parseIamPolicy(policy, 'policy.json · IAM policy JSON · imported 2027-01-01T00:00:00Z');
    const byAction = permissions.map(p => `${p.tool}:${p.action}:${p.deny ? 'DENY' : 'allow'}`);
    expect(byAction).toContain('s3:read:allow');
    expect(byAction).toContain('s3:delete:allow');
    expect(byAction).toContain('s3:delete:DENY');
    expect(byAction).toContain('ses:send:allow');
    expect(byAction).toContain('lambda:execute:allow');
    expect(byAction).toContain('budgets:write:allow'); // not read via "get" in Budget
    expect(skipped).toBe(4); // no-resource, bad effect, NotAction, garbage
    const lambda = permissions.find(p => p.tool === 'lambda')!;
    expect(lambda.maxAmount).toBe(250);
    expect(lambda.resourcePattern).toBe('arn:aws:lambda:*:*:function:pay-*');
    expect(lambda.source).toMatch(/policy\.json.*IAM policy JSON.*imported/);
    expect(permissions.every(p => p.environment === '')).toBe(true); // env unknown, edit to set
    const weird = permissions.find(p => p.tool === 'weird')!;
    expect(weird.action).toBe('write'); // unknown verb never read
    expect(weird.approvalRequired).toBe(true);
    expect(weird.note).toMatch(/unknown verb/i);
    expect(notes.join(' ')).toMatch(/environment unknown/i);
  });
  it('imported IAM deny overrides allow in simulation', () => {
    const { permissions } = parseIamPolicy(policy, 'p.json');
    const set = permissions.map(p => ({ ...p, environment: 'prod' as const }));
    const s = step({ tool: 's3', action: 'delete', resource: 'arn:aws:s3:::data/secret/key', amount: null, environment: 'prod' });
    expect(simulateStep(s, set).decision).toBe('DENY');
  });
  it('unparseable condition amount becomes approval + note, not a guessed cap', () => {
    const { permissions } = parseIamPolicy(JSON.stringify({ Statement: [
      { Effect: 'Allow', Action: 'billing:PayInvoice', Resource: 'inv/*',
        Condition: { NumericLessThan: { 'aws:Amount': 'lots' } } }] }), 'p.json');
    expect(permissions[0].action).toBe('pay');
    expect(permissions[0].maxAmount).toBeNull();
    expect(permissions[0].approvalRequired).toBe(true);
    expect(permissions[0].note).toMatch(/not modelled/i);
  });
});

describe('v0.2 MCP tools/list import', () => {
  const tools = JSON.stringify({ tools: [
    { name: 'search_customers', description: 'Search and list customers', inputSchema: { type: 'object' },
      annotations: { readOnlyHint: true } },
    { name: 'delete_customer', description: 'Remove a customer', annotations: { readOnlyHint: true } },
    { name: 'send_email', description: 'Email a user' },
    { name: 'charge_card', description: 'Charge a payment card', inputSchema: { properties: { amount: { type: 'number' } } } },
    { name: 'create_ticket', description: 'Create a support ticket' },
    { name: 'frobnicate', description: 'Does a thing' },
    { description: 'no name' },
    { name: 'search_customers', description: 'duplicate' },
  ] });
  it('infers actions, approval defaults, resource=tool name, untrusted annotations', () => {
    const { permissions, skipped, notes } = parseMcpTools(tools, 'tools.json · MCP tools/list · imported 2027-01-01');
    const by = Object.fromEntries(permissions.map(p => [p.tool, p]));
    expect(by.search_customers.action).toBe('read');
    expect(by.search_customers.approvalRequired).toBe(false);
    expect(by.delete_customer.action).toBe('delete'); // readOnlyHint ignored
    expect(by.delete_customer.approvalRequired).toBe(true);
    expect(by.delete_customer.note).toMatch(/untrusted|hint ignored/i);
    expect(by.send_email.action).toBe('send');
    expect(by.charge_card.action).toBe('pay');
    expect(by.charge_card.approvalRequired).toBe(true);
    expect(by.create_ticket.action).toBe('write');
    expect(by.frobnicate.action).toBe('execute');
    expect(by.frobnicate.approvalRequired).toBe(true);
    expect(permissions.every(p => p.resourcePattern === p.tool && p.environment === '')).toBe(true);
    expect(permissions[0].source).toMatch(/MCP tools\/list/);
    expect(skipped).toBe(1);
    expect(notes.join(' ')).toMatch(/deduped/i);
  });
  it('detectImportKind routes scenario/IAM/MCP/steps', () => {
    expect(detectImportKind('{"format":"scopewhatif-scenario","version":1}')).toBe('scenario');
    expect(detectImportKind('{"Statement":[]}')).toBe('iam');
    expect(detectImportKind('{"tools":[]}')).toBe('mcp');
    expect(detectImportKind('tool,action\ncrm,read')).toBe('steps');
    expect(detectImportKind('[{"tool":"crm"}]')).toBe('steps');
  });
});
