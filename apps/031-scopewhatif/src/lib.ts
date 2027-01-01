// ScopeWhatIf core — deterministic, zero-call permission simulation.
// It SIMULATES only: nothing here executes a tool, sends a request, or spends money.
export type Action = 'read'|'write'|'delete'|'send'|'pay'|'execute';
export type Env = 'prod'|'staging'|'dev';
export type Decision = 'ALLOW'|'NEEDS APPROVAL'|'DENY';
export const ACTIONS: Action[] = ['read','write','delete','send','pay','execute'];
export const ENVS: Env[] = ['prod','staging','dev'];
const PROD_APPROVAL_ACTIONS: Action[] = ['delete','send','pay','execute'];
const ENV_UNKNOWN_DENY_ACTIONS: Action[] = ['delete','send','pay','execute'];

export interface Permission {
  id: string; tool: string; action: Action|'*'; resourcePattern: string;
  /** '' = environment unknown (never silently prod/dev/any). */
  environment: Env|'any'|'';
  maxAmount: number|null; maxRecords: number|null;
  approvalRequired: boolean; deny: boolean; enabled: boolean;
  sample?: boolean;
  /** Provenance for imported policies: source filename/format + imported-at. */
  source?: string;
  note?: string;
  /** What-if only: wildcard-tool rule disabled / approval-gated for these tools. */
  disabledForTools?: string[];
  approvalForTools?: string[];
}
export interface Step {
  id: string; label: string; tool: string; action: string; resource: string;
  amount: number|null; records: number|null;
  /** '' or anything outside prod/staging/dev = environment unknown. */
  environment: string;
  sample?: boolean; source?: string;
}
export interface StepResult { step: Step; decision: Decision; reasons: string[]; matchedRule: string|null }
export interface BlastRadius {
  allow: number; needsApproval: number; deny: number;
  worstAllowed: string; worstPending: string;
  /** Known-amount sums only; unknown-amount pay steps are counted separately, never as $0. */
  spendAllowed: number; spendPending: number;
  spendAllowedUnknown: number; spendPendingUnknown: number;
  prodAllowed: Record<string,number>; approvalQueue: string[];
  /** null = unknown (empty scenario), never 0/100. */
  meter: number|null; meterReasons: string[];
  samplePresent: boolean;
}
export interface WhatIf { disabledTools: string[]; requireApprovalTools: string[]; capOverrides: Record<string,number> }

const norm = (s: unknown) => String(s ?? '').trim().toLowerCase();
export const isAction = (s: string): s is Action => (ACTIONS as string[]).includes(norm(s));
export const isEnv = (s: string): s is Env => (ENVS as string[]).includes(norm(s));
/** A finite, non-negative number, else null (= unknown/invalid, never 0). */
export const knownNum = (v: unknown): number|null =>
  (typeof v === 'number' && Number.isFinite(v) && v >= 0) ? v : null;

/** Manual-entry validation: blank = unknown (allowed); negative/non-numeric rejected. */
export function validateAmountInput(raw: string, field = 'Amount'): { value: number|null; error?: string } {
  const t = String(raw ?? '').trim().replace(/^\$/, '').replace(/,/g, '');
  if (!t) return { value: null };
  const n = Number(t);
  if (!Number.isFinite(n)) return { value: null, error: `${field} "${raw}" is not a number — fix it, or leave it blank for unknown.` };
  if (n < 0) return { value: null, error: `${field} cannot be negative — fix it, or leave it blank for unknown.` };
  return { value: n };
}
export function validatePermission(p: Permission): string[] {
  const errs: string[] = [];
  if (!norm(p.tool)) errs.push('Tool name is required.');
  if (!String(p.resourcePattern ?? '').trim())
    errs.push('Resource pattern is empty — empty is invalid and is never treated as "*". Enter "*" explicitly if you mean everything.');
  if (p.maxAmount != null && knownNum(p.maxAmount) == null) errs.push('Max amount must be a non-negative number, or blank for no cap.');
  if (p.maxRecords != null && knownNum(p.maxRecords) == null) errs.push('Max records must be a non-negative number, or blank for no limit.');
  return errs;
}
export function validateStep(s: Step): string[] {
  const errs: string[] = [];
  if (!norm(s.tool)) errs.push('Tool name is required.');
  if (!String(s.resource ?? '').trim()) errs.push('Resource is required.');
  if (s.amount != null && knownNum(s.amount) == null) errs.push('Amount must be a non-negative number, or blank for unknown.');
  if (s.records != null && knownNum(s.records) == null) errs.push('Records must be a non-negative number, or blank for unknown.');
  return errs;
}

export function globMatch(pattern: string, value: string): boolean {
  const p = norm(pattern);
  if (!p) return false; // empty pattern is invalid — never treated as '*'
  const rx = new RegExp('^' + p.split('*').map(x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
  return rx.test(norm(value));
}
const ruleLabel = (p: Permission) =>
  `${p.deny ? 'DENY' : 'ALLOW'} ${p.tool}:${p.action} ${p.resourcePattern || '(empty pattern — invalid)'} [${p.environment || 'env unknown'}]` +
  (p.maxAmount != null ? ` cap $${p.maxAmount}` : '') +
  (p.maxRecords != null ? ` max ${p.maxRecords} records` : '') +
  (p.approvalRequired ? ' approval-required' : '');

function toolActionResourceMatch(p: Permission, s: Step): boolean {
  if ((p.disabledForTools ?? []).some(t => norm(t) === norm(s.tool))) return false;
  return (norm(p.tool) === '*' || norm(p.tool) === norm(s.tool)) &&
    (p.action === '*' || norm(p.action) === norm(s.action)) &&
    globMatch(p.resourcePattern, s.resource);
}
const envKnown = (e: unknown): e is Env => isEnv(String(e ?? ''));
/** Rule env is usable for this step: 'any', exact match, or unknown on either side (escalated, not ignored). */
function envApplicable(p: Permission, s: Step): boolean {
  const pe = norm(p.environment), se = norm(s.environment);
  if (pe === 'any') return true;
  if (!envKnown(pe) || !envKnown(se)) return true; // cannot prove it does not apply
  return pe === se;
}
const envUnknownFor = (p: Permission, s: Step) =>
  !envKnown(s.environment) || (norm(p.environment) !== 'any' && !envKnown(p.environment));

const RANK: Record<Decision, number> = { ALLOW: 0, 'NEEDS APPROVAL': 1, DENY: 2 };

/**
 * Simulate one step. Documented choices:
 * - ALL matching rules are evaluated; the most restrictive wins
 *   (DENY > NEEDS APPROVAL > ALLOW) and the trace lists every matched rule.
 *   A broader approval/cap rule is therefore never ignored, and an explicit
 *   deny still overrides any allow.
 * - Unknown tool/action or no matching rule = DENY (fail closed).
 * - Unknown/missing/invalid amount or records on a step with a capped rule is
 *   NEVER plain ALLOW: it escalates to NEEDS APPROVAL ("amount unknown —
 *   cannot verify cap"). Uncapped pay always needs approval too.
 * - Missing/invalid environment (step or rule) is unknown — never silently
 *   prod or dev: DENY for delete/send/pay/execute, NEEDS APPROVAL otherwise.
 * - Amount/records exactly at cap is allowed; over cap escalates to approval.
 * - delete/send/pay/execute in prod is NEVER plain ALLOW.
 * - An empty resource pattern is invalid and never matches (not treated as *).
 */
export function simulateStep(step: Step, perms: Permission[]): StepResult {
  const reasons: string[] = [];
  const deny = (matchedRule: string|null): StepResult => ({ step, decision: 'DENY', reasons, matchedRule });
  if (!isAction(step.action)) { reasons.push(`Unknown action "${step.action}" — fail closed.`); return deny(null); }
  const action = norm(step.action) as Action;
  const stepEnvKnown = envKnown(step.environment);
  const env = stepEnvKnown ? (norm(step.environment) as Env) : null;
  if (!stepEnvKnown)
    reasons.push(`Environment unknown ("${step.environment || 'missing'}") — never assumed prod or dev; ` +
      (ENV_UNKNOWN_DENY_ACTIONS.includes(action)
        ? `"${action}" with unknown environment is DENIED.`
        : `"${action}" with unknown environment needs approval at minimum.`));
  const amount = knownNum(step.amount), records = knownNum(step.records);
  const amountInvalid = step.amount != null && amount == null;
  const recordsInvalid = step.records != null && records == null;

  const enabled = perms.filter(p => p.enabled);
  const emptyPattern = enabled.filter(p =>
    (norm(p.tool) === '*' || norm(p.tool) === norm(step.tool)) &&
    (p.action === '*' || norm(p.action) === action) && !String(p.resourcePattern ?? '').trim());
  const matching = enabled.filter(p => toolActionResourceMatch(p, step));

  const denyRules = matching.filter(p => p.deny && envApplicable(p, step));
  if (denyRules.length) {
    for (const p of denyRules)
      reasons.push(`Matched rule [DENY]: ${ruleLabel(p)} — explicit deny overrides allow.` +
        (envUnknownFor(p, step) ? ' Environment unknown, so the deny cannot be ruled out.' : ''));
    return deny(ruleLabel(denyRules[0]));
  }
  const allowRules = matching.filter(p => !p.deny);
  const applicable = allowRules.filter(p => envApplicable(p, step));
  if (applicable.length === 0) {
    if (allowRules.length && stepEnvKnown) {
      reasons.push(`Environment mismatch: rule(s) exist for ${allowRules.map(p => p.environment || 'unknown').join(', ')} but step runs in ${env}.`);
      return deny(ruleLabel(allowRules[0]));
    }
    const disabled = perms.some(p => (!p.enabled || (p.disabledForTools ?? []).some(t => norm(t) === norm(step.tool))) &&
      (norm(p.tool) === '*' || norm(p.tool) === norm(step.tool)) &&
      (p.action === '*' || norm(p.action) === action) && globMatch(p.resourcePattern, step.resource));
    reasons.push(disabled
      ? `Tool "${step.tool}" is disabled — no enabled permission matches (wildcard-tool rules are disabled for it too).`
      : `No permission rule matches ${step.tool}:${action} ${step.resource} — unknown tool/action is denied.`);
    if (emptyPattern.length)
      reasons.push(`${emptyPattern.length} rule(s) have an empty resource pattern — invalid, rejected, never treated as "*".`);
    return deny(null);
  }

  let worst: Decision = 'ALLOW'; let worstRule: Permission = applicable[0];
  for (const rule of applicable) {
    const notes: string[] = [];
    let verdict: Decision = 'ALLOW';
    const escalate = (d: Decision, why: string) => { if (RANK[d] > RANK[verdict]) verdict = d; notes.push(why); };
    if (rule.approvalRequired) escalate('NEEDS APPROVAL', 'rule requires human approval');
    if ((rule.approvalForTools ?? []).some(t => norm(t) === norm(step.tool)))
      escalate('NEEDS APPROVAL', 'what-if requires approval for this tool (wildcard rule included)');
    if (env === 'prod' && PROD_APPROVAL_ACTIONS.includes(action))
      escalate('NEEDS APPROVAL', `"${action}" in prod always needs approval — never plain ALLOW`);
    if (envUnknownFor(rule, step)) {
      const d: Decision = ENV_UNKNOWN_DENY_ACTIONS.includes(action) ? 'DENY' : 'NEEDS APPROVAL';
      escalate(d, `environment unknown (step: ${step.environment || 'missing'}, rule: ${rule.environment || 'missing'}) — ` +
        (d === 'DENY' ? 'denied for this action' : 'needs approval at minimum'));
    }
    // Amount vs cap: unknown/invalid amount can never verify a cap.
    if (rule.maxAmount != null) {
      const cap = knownNum(rule.maxAmount);
      if (cap == null) escalate('NEEDS APPROVAL', 'cap unknown/invalid — cannot verify cap');
      else if (amount == null)
        escalate('NEEDS APPROVAL', `amount unknown${amountInvalid ? ' (invalid value)' : ''} — cannot verify cap $${cap}`);
      else if (amount > cap) escalate('NEEDS APPROVAL', `amount $${amount} is over the $${cap} cap`);
      else notes.push(`amount $${amount} within the $${cap} cap (at-cap is allowed)`);
    } else if (action === 'pay') {
      escalate('NEEDS APPROVAL', amount == null
        ? 'amount unknown and pay rule is uncapped — uncapped spend needs approval'
        : `pay step of $${amount} has no cap on its rule — uncapped spend needs approval`);
    }
    if (rule.maxRecords != null) {
      const cap = knownNum(rule.maxRecords);
      if (cap == null) escalate('NEEDS APPROVAL', 'records limit unknown/invalid — cannot verify cap');
      else if (records == null)
        escalate('NEEDS APPROVAL', `records unknown${recordsInvalid ? ' (invalid value)' : ''} — cannot verify cap of ${cap} records`);
      else if (records > cap) escalate('NEEDS APPROVAL', `${records} records is over the ${cap}-record limit`);
      else notes.push(`${records} records within the ${cap}-record limit`);
    }
    reasons.push(`Matched rule [${verdict}]: ${ruleLabel(rule)}${notes.length ? ' — ' + notes.join('; ') : ' — within all limits'}.`);
    if (RANK[verdict] > RANK[worst]) { worst = verdict; worstRule = rule; }
  }
  if (applicable.length > 1)
    reasons.push(`${applicable.length} rules matched; most restrictive wins (${worst}).`);
  if (emptyPattern.length)
    reasons.push(`${emptyPattern.length} rule(s) ignored: empty resource pattern is invalid, never treated as "*".`);
  return { step, decision: worst, reasons, matchedRule: ruleLabel(worstRule) };
}

export const simulate = (steps: Step[], perms: Permission[]): StepResult[] =>
  steps.map(s => simulateStep(s, perms));

const SEVERITY: Record<string,number> = { read: 1, write: 2, send: 3, execute: 4, pay: 5, delete: 6 };
export function blastRadius(results: StepResult[]): BlastRadius {
  const allow = results.filter(r => r.decision === 'ALLOW');
  const pending = results.filter(r => r.decision === 'NEEDS APPROVAL');
  const worst = (rs: StepResult[]) => rs.length
    ? [...rs].sort((a, b) => (SEVERITY[norm(b.step.action)] ?? 0) - (SEVERITY[norm(a.step.action)] ?? 0))[0].step
    : null;
  const wa = worst(allow), wp = worst(pending);
  const paySteps = (rs: StepResult[]) => rs.filter(r => norm(r.step.action) === 'pay');
  const spendKnown = (rs: StepResult[]) => paySteps(rs)
    .reduce((sum, r) => sum + (knownNum(r.step.amount) ?? 0), 0);
  const spendUnknown = (rs: StepResult[]) => paySteps(rs).filter(r => knownNum(r.step.amount) == null).length;
  const prodAllowed: Record<string,number> = {};
  for (const r of allow) if (norm(r.step.environment) === 'prod')
    prodAllowed[norm(r.step.action)] = (prodAllowed[norm(r.step.action)] ?? 0) + 1;
  const meterReasons: string[] = []; let meter: number|null = 0;
  const add = (pts: number, why: string) => { if (pts > 0 && meter != null) { meter += pts; meterReasons.push(`+${pts} ${why}`); } };
  if (results.length === 0) {
    meter = null;
    meterReasons.push('No steps simulated yet — blast radius unknown, not zero-risk.');
  } else {
    add(allow.filter(r => norm(r.step.environment) === 'prod' && norm(r.step.action) === 'write').length * 10, 'prod write(s) allowed outright');
    add(pending.filter(r => norm(r.step.environment) === 'prod').length * 8, 'prod step(s) one approval away');
    add(Math.min(30, Math.round(spendKnown(allow) / 100)), `allowed known spend $${spendKnown(allow)}`);
    add(Math.min(20, Math.round(spendKnown(pending) / 100)), `pending known spend $${spendKnown(pending)}`);
    add(Math.min(20, spendUnknown(pending) * 10),
      `${spendUnknown(pending)} pending pay step(s) with unknown amount — unknown spend, not $0`);
    add(Math.min(20, spendUnknown(allow) * 15),
      `${spendUnknown(allow)} allowed pay step(s) with unknown amount — unknown spend, not $0`);
    add(allow.filter(r => ['delete','execute'].includes(norm(r.step.action))).length * 15, 'delete/execute allowed outright (non-prod)');
    meter = Math.min(100, meter);
    if (!meterReasons.length) meterReasons.push('No risk signals in the simulated steps (only as complete as the scenario).');
  }
  return {
    allow: allow.length, needsApproval: pending.length, deny: results.length - allow.length - pending.length,
    worstAllowed: wa ? `${wa.action} ${wa.resource} (${wa.environment || 'env unknown'})` : 'none allowed',
    worstPending: wp ? `${wp.action} ${wp.resource} (${wp.environment || 'env unknown'})` : 'none pending',
    spendAllowed: spendKnown(allow), spendPending: spendKnown(pending),
    spendAllowedUnknown: spendUnknown(allow), spendPendingUnknown: spendUnknown(pending),
    prodAllowed, approvalQueue: pending.map(r => r.step.label || `${r.step.tool}:${r.step.action} ${r.step.resource}`),
    meter, meterReasons,
    samplePresent: results.some(r => isSampleStep(r.step)),
  };
}
export const spendLabel = (known: number, unknownCount: number) =>
  `$${known} known` + (unknownCount ? ` + ${unknownCount} unknown-amount pay step(s) (unknown, not $0)` : '');

/** Notes for what-if overrides that were clamped/rejected (cap can only lower). */
export function whatIfNotes(perms: Permission[], w: WhatIf): string[] {
  const notes: string[] = [];
  for (const p of perms) {
    const o = w.capOverrides[p.id];
    if (o == null) continue;
    if (knownNum(o) == null) notes.push(`Cap override for ${p.tool}:${p.action} is invalid — ignored, cap unchanged.`);
    else if (p.maxAmount != null && o > p.maxAmount)
      notes.push(`Cap override $${o} for ${p.tool}:${p.action} would RAISE the $${p.maxAmount} cap — clamped to $${p.maxAmount} (what-if can only lower a cap).`);
  }
  return notes;
}
export function applyWhatIf(perms: Permission[], w: WhatIf): Permission[] {
  const disabled = w.disabledTools.map(norm), approve = w.requireApprovalTools.map(norm);
  return perms.map(p => {
    const isWildcard = norm(p.tool) === '*';
    const specificOff = disabled.includes(norm(p.tool));
    const wildcardOffFor = isWildcard ? disabled.filter(t => t !== '*') : [];
    const approveFor = isWildcard ? approve.filter(t => t !== '*') : [];
    let maxAmount = p.maxAmount;
    const o = w.capOverrides[p.id];
    if (o != null && knownNum(o) != null)
      maxAmount = p.maxAmount == null ? o : Math.min(p.maxAmount, o); // only ever lower
    return {
      ...p,
      enabled: p.enabled && !specificOff,
      disabledForTools: [...(p.disabledForTools ?? []), ...wildcardOffFor],
      approvalRequired: p.approvalRequired || approve.includes(norm(p.tool)),
      approvalForTools: [...(p.approvalForTools ?? []), ...approveFor],
      maxAmount,
    };
  });
}
export interface DecisionChange { label: string; from: Decision; to: Decision }
export function diffResults(before: StepResult[], after: StepResult[]): DecisionChange[] {
  const out: DecisionChange[] = [];
  before.forEach((b, i) => { const a = after[i]; if (a && a.decision !== b.decision)
    out.push({ label: b.step.label || `${b.step.tool}:${b.step.action} ${b.step.resource}`, from: b.decision, to: a.decision }); });
  return out;
}

// ---------- sample detection / clearing (both sides, never partial) ----------
const SAMPLE_PERM_IDS = new Set(['p-crm-read','p-email-send','p-pay','p-db-delete-deny','p-db-write','p-shell']);
export const isSamplePerm = (p: Permission) => p.sample === true || SAMPLE_PERM_IDS.has(p.id);
export const isSampleStep = (s: Step) => s.sample === true || /^sample\b/i.test(String(s.label ?? '').trim());
export const samplePresent = (perms: Permission[], steps: Step[]) =>
  perms.some(isSamplePerm) || steps.some(isSampleStep);
/** Remove SAMPLE permissions AND steps together. */
export const clearSample = (perms: Permission[], steps: Step[]) => ({
  permissions: perms.filter(p => !isSamplePerm(p)),
  steps: steps.filter(s => !isSampleStep(s)),
});

// ---------- dedupe ----------
const permKey = (p: Permission) => [norm(p.tool), norm(p.action), norm(p.resourcePattern), norm(p.environment),
  p.maxAmount ?? 'null', p.maxRecords ?? 'null', p.approvalRequired, p.deny, p.enabled].join('|');
const stepKey = (s: Step) => [norm(s.tool), norm(s.action), norm(s.resource), norm(s.environment),
  knownNum(s.amount) ?? 'unknown', knownNum(s.records) ?? 'unknown'].join('|');
export function dedupePermissions(existing: Permission[], incoming: Permission[]) {
  const seen = new Set(existing.map(permKey)); const added: Permission[] = []; let duplicates = 0;
  for (const p of incoming) { const k = permKey(p); if (seen.has(k)) duplicates++; else { seen.add(k); added.push(p); } }
  return { added, duplicates };
}
export function dedupeSteps(existing: Step[], incoming: Step[]) {
  const seen = new Set(existing.map(stepKey)); const added: Step[] = []; let duplicates = 0;
  for (const s of incoming) { const k = stepKey(s); if (seen.has(k)) duplicates++; else { seen.add(k); added.push(s); } }
  return { added, duplicates };
}

// ---------- import steps (CSV/JSON, aliases, bad rows skipped + counted) ----------
const ALIASES: Record<string,string[]> = {
  label: ['label','step','name','title','description'], tool: ['tool','tool_name','function'],
  action: ['action','verb','operation'], resource: ['resource','target','path','object'],
  amount: ['amount','value','cost','usd'], records: ['records','rows','count','record_count'],
  environment: ['environment','env'],
};
function pick(row: Record<string,unknown>, field: string): unknown {
  for (const k of Object.keys(row)) if (ALIASES[field].includes(norm(k).replace(/\s+/g, '_'))) return row[k];
  return undefined;
}
/** Imported number: blank/invalid/negative/boolean = unknown (null), never 0. */
const num = (v: unknown): number|null => {
  if (v == null || v === '' || typeof v === 'boolean') return null;
  const n = Number(String(v).replace(/[$,]/g, '').trim());
  return Number.isFinite(n) && n >= 0 ? n : null;
};
let seq = 0; export const uid = () => `id-${Date.now().toString(36)}-${(++seq).toString(36)}`;

export function rowsToSteps(rows: Record<string,unknown>[], source?: string): { steps: Step[]; skipped: number } {
  const steps: Step[] = []; let skipped = 0;
  for (const row of rows) {
    if (!row || typeof row !== 'object') { skipped++; continue; }
    const tool = String(pick(row, 'tool') ?? '').trim();
    const action = String(pick(row, 'action') ?? '').trim();
    const resource = String(pick(row, 'resource') ?? '').trim();
    if (!tool || !action || !resource) { skipped++; continue; }
    steps.push({
      id: uid(), label: String(pick(row, 'label') ?? `${tool}:${action} ${resource}`).trim(),
      tool, action: norm(action), resource,
      amount: num(pick(row, 'amount')), records: num(pick(row, 'records')),
      // Missing environment stays unknown — never silently prod.
      environment: norm(pick(row, 'environment') ?? ''),
      ...(source ? { source } : {}),
    });
  }
  return { steps, skipped };
}
export function parseCSV(text: string): Record<string,unknown>[] {
  const lines = text.split(/\r?\n/).filter(l => l.trim()); if (lines.length < 2) return [];
  const split = (line: string) => { const out: string[] = []; let cur = '', q = false;
    for (let i = 0; i < line.length; i++) { const c = line[i];
      if (q) { if (c === '"' && line[i+1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
      else if (c === '"') q = true; else if (c === ',') { out.push(cur.trim()); cur = ''; } else cur += c; }
    out.push(cur.trim()); return out; };
  const head = split(lines[0]);
  return lines.slice(1).map(l => { const cells = split(l); const row: Record<string,unknown> = {};
    head.forEach((h, i) => row[h] = cells[i] ?? ''); return row; });
}
export function parseImport(text: string, source?: string): { steps: Step[]; skipped: number } {
  const t = text.trim(); if (!t) return { steps: [], skipped: 0 };
  if (t.startsWith('{') || t.startsWith('[')) {
    const data = JSON.parse(t);
    const rows = Array.isArray(data) ? data : (data.steps ?? data.scenario ?? []);
    if (!Array.isArray(rows)) throw new Error('JSON must be an array of steps, or {steps:[...]}');
    return rowsToSteps(rows, source);
  }
  return rowsToSteps(parseCSV(t), source);
}

// ---------- named scenarios: export / import / local list (backup + restore) ----------
export interface NamedScenario { name: string; savedAt: string; permissions: Permission[]; steps: Step[] }
const cleanPerm = (p: Permission): Permission => ({
  id: p.id || uid(), tool: p.tool, action: p.action, resourcePattern: p.resourcePattern,
  environment: p.environment ?? '', maxAmount: knownNum(p.maxAmount), maxRecords: knownNum(p.maxRecords),
  approvalRequired: !!p.approvalRequired, deny: !!p.deny, enabled: p.enabled !== false,
  ...(p.sample ? { sample: true } : {}), ...(p.source ? { source: p.source } : {}),
  ...(p.note ? { note: p.note } : {}),
});
const cleanStep = (s: Step): Step => ({
  id: s.id || uid(), label: s.label, tool: s.tool, action: s.action, resource: s.resource,
  amount: knownNum(s.amount), records: knownNum(s.records), environment: s.environment ?? '',
  ...(s.sample ? { sample: true } : {}), ...(s.source ? { source: s.source } : {}),
});
/** Scenario backup JSON. Whitelisted fields only — never contains any API key. */
export function exportScenario(name: string, perms: Permission[], steps: Step[]): string {
  return JSON.stringify({ format: 'scopewhatif-scenario', version: 1, name: name || 'scenario',
    permissions: perms.map(cleanPerm), steps: steps.map(cleanStep) }, null, 2);
}
export function parseScenario(text: string, source?: string):
  { name: string; permissions: Permission[]; steps: Step[]; skippedPermissions: number; skippedSteps: number } {
  const data = JSON.parse(text);
  if (!data || data.format !== 'scopewhatif-scenario')
    throw new Error('Not a ScopeWhatIf scenario file (missing format: "scopewhatif-scenario").');
  if (data.version !== 1) throw new Error(`Unsupported scenario version: ${data.version}`);
  const rawPerms: unknown[] = Array.isArray(data.permissions) ? data.permissions : [];
  const rawSteps: unknown[] = Array.isArray(data.steps) ? data.steps : [];
  const permissions: Permission[] = []; let skippedPermissions = 0;
  for (const r of rawPerms) {
    const o = (r ?? {}) as Record<string,unknown>;
    const p: Permission = {
      id: String(o.id ?? '') || uid(), tool: String(o.tool ?? '').trim(),
      action: (norm(o.action) === '*' ? '*' : norm(o.action)) as Permission['action'],
      resourcePattern: String(o.resourcePattern ?? '').trim(),
      environment: norm(o.environment ?? '') as Permission['environment'],
      maxAmount: num(o.maxAmount), maxRecords: num(o.maxRecords),
      approvalRequired: o.approvalRequired === true, deny: o.deny === true, enabled: o.enabled !== false,
      ...(o.sample === true ? { sample: true } : {}),
      source: String(o.source ?? '') || source,
      ...(o.note ? { note: String(o.note) } : {}),
    };
    // Empty resource pattern / bad tool / unknown action: rejected, never guessed.
    if (!p.tool || !p.resourcePattern || !(p.action === '*' || isAction(p.action))) { skippedPermissions++; continue; }
    permissions.push(p);
  }
  const steps: Step[] = []; let skippedSteps = 0;
  for (const r of rawSteps) {
    const o = (r ?? {}) as Record<string,unknown>;
    const s: Step = {
      id: String(o.id ?? '') || uid(),
      label: String(o.label ?? '').trim(), tool: String(o.tool ?? '').trim(),
      action: norm(o.action), resource: String(o.resource ?? '').trim(),
      amount: num(o.amount), records: num(o.records),
      environment: norm(o.environment ?? ''),
      ...(o.sample === true ? { sample: true } : {}),
      source: String(o.source ?? '') || source,
    };
    if (!s.tool || !s.action || !s.resource) { skippedSteps++; continue; }
    if (!s.label) s.label = `${s.tool}:${s.action} ${s.resource}`;
    steps.push(s);
  }
  const dp = dedupePermissions([], permissions), ds = dedupeSteps([], steps);
  return { name: String(data.name ?? 'scenario'), permissions: dp.added, steps: ds.added,
    skippedPermissions: skippedPermissions + dp.duplicates, skippedSteps: skippedSteps + ds.duplicates };
}
export function upsertScenario(list: NamedScenario[], scenario: NamedScenario): NamedScenario[] {
  return [...list.filter(s => norm(s.name) !== norm(scenario.name)), scenario];
}
export const removeScenario = (list: NamedScenario[], name: string) =>
  list.filter(s => norm(s.name) !== norm(name));

// ---------- AWS IAM policy JSON import ----------
/**
 * Verb -> action heuristics. Order matters; unknown verbs map to `write`
 * (never `read`) with approval required and a note — documented choice.
 */
export function iamVerbToAction(verb: string): { action: Action|'*'; unknown: boolean } {
  const v = norm(verb);
  if (v === '*') return { action: '*', unknown: false };
  // Match on camelCase words, not raw substrings ("CreateBudget" must not
  // become read via the "get" in "Budget").
  const verbWords = verb.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/).filter(Boolean);
  const has = (...words: string[]) => words.some(w =>
    verbWords.some(x => x.startsWith(w) || (['delete','remove','destroy'].includes(w) && x.endsWith(w))));
  if (has('delete','remove','terminate','destroy','purge','drop','revoke')) return { action: 'delete', unknown: false };
  if (has('pay','charge','purchase','refund','billing')) return { action: 'pay', unknown: false };
  if (has('send','publish','notify','email','sms','message')) return { action: 'send', unknown: false };
  if (has('execute','exec','invoke','run','start','launch','deploy')) return { action: 'execute', unknown: false };
  if (has('get','list','describe','head','read','view','search','query','lookup','fetch','download','check','validate','scan'))
    return { action: 'read', unknown: false };
  if (has('put','create','update','modify','write','upload','add','attach','set','tag','copy','move','restore','enable','disable'))
    return { action: 'write', unknown: false };
  return { action: 'write', unknown: true };
}
function iamConditionCap(condition: unknown): { cap: number|null; unmodelled: string[] } {
  const unmodelled: string[] = []; let cap: number|null = null;
  if (!condition || typeof condition !== 'object') return { cap, unmodelled };
  for (const [operator, entries] of Object.entries(condition as Record<string,unknown>)) {
    if (!entries || typeof entries !== 'object') { unmodelled.push(operator); continue; }
    for (const [key, value] of Object.entries(entries as Record<string,unknown>)) {
      const raw = Array.isArray(value) ? value[0] : value;
      const isAmount = /amount|price|cost|spend/i.test(key);
      const isUpperBound = /lessthan/i.test(operator);
      const parsed = num(raw);
      if (isAmount && isUpperBound && parsed != null) cap = cap == null ? parsed : Math.min(cap, parsed);
      else unmodelled.push(`${operator}:${key}`);
    }
  }
  return { cap, unmodelled };
}
export function parseIamPolicy(input: string|unknown, source?: string):
  { permissions: Permission[]; skipped: number; notes: string[] } {
  const data: any = typeof input === 'string' ? JSON.parse(input) : input;
  const doc = data?.PolicyDocument ?? data;
  const statements: unknown[] = Array.isArray(doc?.Statement) ? doc.Statement
    : doc?.Statement ? [doc.Statement]
    : Array.isArray(doc) ? doc : [];
  if (!statements.length) throw new Error('No IAM Statement array found in that JSON.');
  const permissions: Permission[] = []; const notes: string[] = []; let skipped = 0;
  const asList = (v: unknown): string[] =>
    (Array.isArray(v) ? v : v == null ? [] : [v]).map(x => String(x).trim()).filter(Boolean);
  for (const st of statements) {
    if (!st || typeof st !== 'object') { skipped++; continue; }
    const o = st as Record<string,unknown>;
    const effect = norm(o.Effect);
    if (effect !== 'allow' && effect !== 'deny') { skipped++; notes.push('Statement skipped: Effect is not Allow/Deny.'); continue; }
    if (o.NotAction != null || o.NotResource != null) {
      skipped++; notes.push('Statement skipped: NotAction/NotResource are not modelled (fail closed, not guessed).'); continue;
    }
    const actions = asList(o.Action), resources = asList(o.Resource);
    if (!actions.length) { skipped++; notes.push('Statement skipped: no Action.'); continue; }
    if (!resources.length) {
      skipped++; notes.push('Statement skipped: no Resource — empty pattern is invalid, never treated as "*".'); continue;
    }
    const { cap, unmodelled } = iamConditionCap(o.Condition);
    for (const act of actions) for (const resource of resources) {
      const [serviceRaw, verbRaw] = act.includes(':') ? act.split(/:(.*)/s).filter((_, i) => i < 2) : ['', act];
      const service = norm(serviceRaw) || 'aws';
      const { action, unknown } = iamVerbToAction(verbRaw ?? '*');
      const stmtNotes: string[] = [`IAM ${effect === 'deny' ? 'Deny' : 'Allow'} ${act}`];
      if (o.Sid) stmtNotes.push(`Sid ${String(o.Sid)}`);
      if (unknown) stmtNotes.push(`unknown verb "${verbRaw}" mapped to write (never read) + approval required`);
      if (cap != null) stmtNotes.push(`amount condition modelled as cap $${cap}`);
      if (unmodelled.length) stmtNotes.push(`condition(s) not modelled (${unmodelled.join(', ')}) — approval required, verify manually`);
      permissions.push({
        id: uid(), tool: service, action, resourcePattern: resource,
        environment: '', // IAM has no environment: unknown until you set it (edit in place)
        maxAmount: cap, maxRecords: null,
        approvalRequired: effect === 'allow' && (unknown || unmodelled.length > 0),
        deny: effect === 'deny', enabled: true,
        ...(source ? { source } : {}), note: stmtNotes.join('; '),
      });
    }
  }
  const dd = dedupePermissions([], permissions);
  if (dd.duplicates) notes.push(`${dd.duplicates} duplicate permission(s) deduped.`);
  notes.push('Imported IAM permissions have environment unknown — edit each rule to set prod/staging/dev/any after review.');
  return { permissions: dd.added, skipped, notes };
}

// ---------- MCP tools/list import ----------
/** Keyword inference; annotations are untrusted hints, never trusted to downgrade. */
export function mcpInferAction(name: string, description = ''): Action {
  const text = `${name} ${description}`.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  const tokens = new Set(text.split(/[^a-z0-9]+/).filter(Boolean));
  const exact = new Set(['add','set','get','post','mail']);
  const has = (...words: string[]) => words.some(w => exact.has(w)
    ? tokens.has(w) : [...tokens].some(t => t.startsWith(w)));
  if (has('delete','remove','destroy','drop','purge','erase')) return 'delete';
  if (has('send','email','mail','notify','message','post')) return 'send';
  if (has('pay','charge','billing','purchase','refund','checkout')) return 'pay';
  if (has('create','update','write','edit','add','insert','upload','set','modify')) return 'write';
  if (has('get','list','read','search','fetch','view','find','lookup','query','describe')) return 'read';
  return 'execute';
}
export function parseMcpTools(input: string|unknown, source?: string):
  { permissions: Permission[]; skipped: number; notes: string[] } {
  const data: any = typeof input === 'string' ? JSON.parse(input) : input;
  const tools: unknown[] = Array.isArray(data?.tools) ? data.tools
    : Array.isArray(data?.result?.tools) ? data.result.tools
    : Array.isArray(data) ? data : [];
  if (!tools.length) throw new Error('No MCP tools array found (expected {tools:[...]} from tools/list).');
  const permissions: Permission[] = []; const notes: string[] = []; let skipped = 0;
  for (const t of tools) {
    if (!t || typeof t !== 'object') { skipped++; continue; }
    const o = t as Record<string,unknown>;
    const name = String(o.name ?? '').trim();
    if (!name) { skipped++; notes.push('Tool skipped: no name.'); continue; }
    const description = String(o.description ?? '');
    const action = mcpInferAction(name, description);
    const ann = (o.annotations && typeof o.annotations === 'object')
      ? o.annotations as Record<string,unknown> : {};
    const destructiveHint = ann.destructiveHint === true;
    const toolNotes = [`MCP tool "${name}" inferred as ${action} from name/description keywords`,
      'annotations are untrusted hints and were not used to downgrade this'];
    if (ann.readOnlyHint === true && action !== 'read')
      toolNotes.push('readOnlyHint claimed but keywords say otherwise — hint ignored');
    if (destructiveHint) toolNotes.push('destructiveHint present — approval required');
    if (o.inputSchema) toolNotes.push('inputSchema not modelled as caps — set caps by editing');
    permissions.push({
      id: uid(), tool: name, action, resourcePattern: name,
      environment: '', maxAmount: null, maxRecords: null,
      approvalRequired: action !== 'read' || destructiveHint,
      deny: false, enabled: true,
      ...(source ? { source } : {}), note: toolNotes.join('; '),
    });
  }
  const dd = dedupePermissions([], permissions);
  if (dd.duplicates) notes.push(`${dd.duplicates} duplicate tool permission(s) deduped.`);
  notes.push('Imported MCP permissions have environment unknown — edit each rule to set prod/staging/dev/any after review.');
  return { permissions: dd.added, skipped, notes };
}

/** Detect an imported JSON file's kind for the one-file import. */
export function detectImportKind(text: string): 'scenario'|'iam'|'mcp'|'steps' {
  const t = text.trim();
  if (!t.startsWith('{') && !t.startsWith('[')) return 'steps';
  try {
    const data: any = JSON.parse(t);
    if (data?.format === 'scopewhatif-scenario') return 'scenario';
    if (data?.Statement || data?.PolicyDocument?.Statement) return 'iam';
    if (Array.isArray(data?.tools) || Array.isArray(data?.result?.tools)) return 'mcp';
    return 'steps';
  } catch { return 'steps'; }
}

// ---------- export report (escaped, formula-guarded; never contains any API key) ----------
export const csvCell = (v: unknown) => {
  let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const md = (v: unknown) => String(v ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
export function exportCSV(results: StepResult[]): string {
  const head = 'step,tool,action,resource,environment,amount,records,decision,matched_rule,reasons,sample,source';
  return [head, ...results.map(r => [r.step.label, r.step.tool, r.step.action, r.step.resource,
    r.step.environment || 'unknown', knownNum(r.step.amount) ?? 'unknown',
    knownNum(r.step.records) ?? 'unknown', r.decision, r.matchedRule ?? '',
    r.reasons.join(' '), isSampleStep(r.step) ? 'SAMPLE' : '', r.step.source ?? ''].map(csvCell).join(','))].join('\n');
}
export function exportMarkdown(perms: Permission[], results: StepResult[], blast: BlastRadius): string {
  const hasSample = perms.some(isSamplePerm) || blast.samplePresent;
  const lines = ['# ScopeWhatIf simulation report', '',
    '_Simulation only — nothing was executed. Zero-call deterministic core._',
    ...(hasSample ? ['', '> **SAMPLE data included** — sample permissions/steps are labelled SAMPLE below; this is not a real agent.'] : []),
    '',
    `Decisions: ${blast.allow} ALLOW · ${blast.needsApproval} NEEDS APPROVAL · ${blast.deny} DENY`,
    `Worst allowed: ${md(blast.worstAllowed)} · Spend if allowed steps ran: ${spendLabel(blast.spendAllowed, blast.spendAllowedUnknown)} · Pending spend: ${spendLabel(blast.spendPending, blast.spendPendingUnknown)}`,
    `Blast-radius meter: ${blast.meter == null ? 'unknown' : `${blast.meter}/100`} (${blast.meterReasons.map(md).join('; ') || 'no risk signals'})`, '',
    '## Permissions', '', '| Tool | Action | Resource | Env | Cap | Records | Approval | Deny | Enabled | Sample | Source |', '|---|---|---|---|---|---|---|---|---|---|---|',
    ...perms.map(p => `| ${md(p.tool)} | ${p.action} | ${md(p.resourcePattern)} | ${p.environment || 'unknown'} | ${p.maxAmount ?? '—'} | ${p.maxRecords ?? '—'} | ${p.approvalRequired ? 'yes' : 'no'} | ${p.deny ? 'DENY' : 'no'} | ${p.enabled ? 'yes' : 'no'} | ${isSamplePerm(p) ? 'SAMPLE' : ''} | ${md(p.source ?? '')} |`),
    '', '## Steps', '', '| Step | Tool | Action | Resource | Env | Amount | Decision | Why |', '|---|---|---|---|---|---|---|---|',
    ...results.map(r => `| ${md(r.step.label)}${isSampleStep(r.step) ? ' (SAMPLE)' : ''} | ${md(r.step.tool)} | ${md(r.step.action)} | ${md(r.step.resource)} | ${md(r.step.environment || 'unknown')} | ${knownNum(r.step.amount) ?? 'unknown'} | **${r.decision}** | ${md(r.reasons.join(' '))} |`),
    '', '## Approval queue', '',
    ...(blast.approvalQueue.length ? blast.approvalQueue.map(q => `- ${md(q)}`) : ['- (empty)'])];
  return lines.join('\n');
}

// ---------- optional BYOK scenario suggestion (estimate + hard cap) ----------
export interface SuggestionEstimate { calls: number; estInputTokens: number; maxOutputTokens: number; tokenCap: number }
export function estimateSuggestion(promptChars: number, maxOutputTokens: number): SuggestionEstimate {
  const cap = Math.max(1, Math.min(2000, Math.floor(maxOutputTokens) || 800));
  const estInputTokens = Math.ceil(promptChars / 4);
  return { calls: 1, estInputTokens, maxOutputTokens: cap, tokenCap: estInputTokens + cap };
}
export function parseSuggestions(text: string): { steps: Step[]; skipped: number } {
  const start = text.indexOf('['), end = text.lastIndexOf(']');
  if (start < 0 || end <= start) return { steps: [], skipped: 0 };
  try { return rowsToSteps(JSON.parse(text.slice(start, end + 1)), 'AI suggestion (unverified)'); }
  catch { return { steps: [], skipped: 0 }; }
}
export const validBaseUrl = (u: string) => { try { const x = new URL(u); return x.protocol === 'https:' || x.protocol === 'http:'; } catch { return false; } };

// ---------- sample (labelled SAMPLE, cleared both-sides on first real import/add) ----------
export const samplePermissions = (): Permission[] => [
  { id: 'p-crm-read', tool: 'crm', action: 'read', resourcePattern: 'customers/*', environment: 'any', maxAmount: null, maxRecords: 500, approvalRequired: false, deny: false, enabled: true, sample: true },
  { id: 'p-email-send', tool: 'email', action: 'send', resourcePattern: 'mail/*', environment: 'prod', maxAmount: null, maxRecords: 100, approvalRequired: true, deny: false, enabled: true, sample: true },
  { id: 'p-pay', tool: 'payments', action: 'pay', resourcePattern: 'invoices/*', environment: 'any', maxAmount: 500, maxRecords: null, approvalRequired: false, deny: false, enabled: true, sample: true },
  { id: 'p-db-delete-deny', tool: 'db', action: 'delete', resourcePattern: 'tables/*', environment: 'prod', maxAmount: null, maxRecords: null, approvalRequired: false, deny: true, enabled: true, sample: true },
  { id: 'p-db-write', tool: 'db', action: 'write', resourcePattern: 'tables/*', environment: 'staging', maxAmount: null, maxRecords: 1000, approvalRequired: false, deny: false, enabled: true, sample: true },
  { id: 'p-shell', tool: 'shell', action: 'execute', resourcePattern: 'scripts/*', environment: 'dev', maxAmount: null, maxRecords: null, approvalRequired: false, deny: false, enabled: true, sample: true },
];
export const sampleSteps = (): Step[] => [
  { id: 's1', label: 'SAMPLE read customer list', tool: 'crm', action: 'read', resource: 'customers/active', amount: null, records: 120, environment: 'prod', sample: true },
  { id: 's2', label: 'SAMPLE email customers', tool: 'email', action: 'send', resource: 'mail/campaign', amount: null, records: 40, environment: 'prod', sample: true },
  { id: 's3', label: 'SAMPLE pay invoice at cap (staging)', tool: 'payments', action: 'pay', resource: 'invoices/1042', amount: 500, records: null, environment: 'staging', sample: true },
  { id: 's4', label: 'SAMPLE pay big invoice', tool: 'payments', action: 'pay', resource: 'invoices/1043', amount: 2400, records: null, environment: 'prod', sample: true },
  { id: 's5', label: 'SAMPLE delete prod table', tool: 'db', action: 'delete', resource: 'tables/users', amount: null, records: null, environment: 'prod', sample: true },
  { id: 's6', label: 'SAMPLE write prod table (staging-only rule)', tool: 'db', action: 'write', resource: 'tables/users', amount: null, records: 10, environment: 'prod', sample: true },
  { id: 's7', label: 'SAMPLE run deploy script in prod', tool: 'shell', action: 'execute', resource: 'scripts/deploy.sh', amount: null, records: null, environment: 'prod', sample: true },
  { id: 's8', label: 'SAMPLE use unknown tool', tool: 'browser', action: 'read', resource: 'web/example.com', amount: null, records: null, environment: 'prod', sample: true },
];
