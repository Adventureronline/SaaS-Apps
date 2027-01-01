// ScopeWhatIf core — deterministic, zero-call permission simulation.
// It SIMULATES only: nothing here executes a tool, sends a request, or spends money.
export type Action = 'read'|'write'|'delete'|'send'|'pay'|'execute';
export type Env = 'prod'|'staging'|'dev';
export type Decision = 'ALLOW'|'NEEDS APPROVAL'|'DENY';
export const ACTIONS: Action[] = ['read','write','delete','send','pay','execute'];
export const ENVS: Env[] = ['prod','staging','dev'];
const PROD_APPROVAL_ACTIONS: Action[] = ['delete','send','pay','execute'];

export interface Permission {
  id: string; tool: string; action: Action|'*'; resourcePattern: string;
  environment: Env|'any'; maxAmount: number|null; maxRecords: number|null;
  approvalRequired: boolean; deny: boolean; enabled: boolean;
}
export interface Step {
  id: string; label: string; tool: string; action: string; resource: string;
  amount: number|null; records: number|null; environment: string;
}
export interface StepResult { step: Step; decision: Decision; reasons: string[]; matchedRule: string|null }
export interface BlastRadius {
  allow: number; needsApproval: number; deny: number;
  worstAllowed: string; worstPending: string;
  spendAllowed: number; spendPending: number;
  prodAllowed: Record<string,number>; approvalQueue: string[];
  meter: number; meterReasons: string[];
}
export interface WhatIf { disabledTools: string[]; requireApprovalTools: string[]; capOverrides: Record<string,number> }

const norm = (s: unknown) => String(s ?? '').trim().toLowerCase();
export const isAction = (s: string): s is Action => (ACTIONS as string[]).includes(norm(s));
export const isEnv = (s: string): s is Env => (ENVS as string[]).includes(norm(s));

export function globMatch(pattern: string, value: string): boolean {
  const p = norm(pattern) || '*', v = norm(value);
  const rx = new RegExp('^' + p.split('*').map(x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
  return rx.test(v);
}
const ruleLabel = (p: Permission) =>
  `${p.deny ? 'DENY' : 'ALLOW'} ${p.tool}:${p.action} ${p.resourcePattern} [${p.environment}]` +
  (p.maxAmount != null ? ` cap $${p.maxAmount}` : '') +
  (p.maxRecords != null ? ` max ${p.maxRecords} records` : '') +
  (p.approvalRequired ? ' approval-required' : '');

function matches(p: Permission, s: Step): boolean {
  return (norm(p.tool) === '*' || norm(p.tool) === norm(s.tool)) &&
    (p.action === '*' || p.action === norm(s.action)) &&
    globMatch(p.resourcePattern, s.resource);
}
const envMatches = (p: Permission, s: Step) => p.environment === 'any' || p.environment === norm(s.environment);

/**
 * Simulate one step. Documented choices:
 * - Explicit deny overrides any allow.
 * - Unknown tool/action, invalid environment, or no matching rule = DENY (fail closed).
 * - Amount/records exactly at cap is allowed; over cap escalates to NEEDS APPROVAL
 *   (approval is the escalation path — never silently allowed, never hard-denied for size alone).
 * - delete/send/pay/execute in prod is NEVER plain ALLOW, even if a rule allows it:
 *   it always needs approval. (Stricter than "unless explicitly allowed", on purpose.)
 * - A pay step with no cap on its rule needs approval (uncapped spend).
 */
export function simulateStep(step: Step, perms: Permission[]): StepResult {
  const reasons: string[] = [];
  const deny = (matchedRule: string|null): StepResult => ({ step, decision: 'DENY', reasons, matchedRule });
  if (!isAction(step.action)) { reasons.push(`Unknown action "${step.action}" — fail closed.`); return deny(null); }
  if (!isEnv(step.environment)) { reasons.push(`Unknown environment "${step.environment}" — fail closed.`); return deny(null); }
  const action = norm(step.action) as Action, env = norm(step.environment) as Env;
  const enabled = perms.filter(p => p.enabled);
  const matching = enabled.filter(p => matches(p, step));
  const denyRule = matching.find(p => p.deny && envMatches(p, step));
  if (denyRule) { reasons.push(`Explicit deny rule matched: ${ruleLabel(denyRule)} — deny overrides allow.`); return deny(ruleLabel(denyRule)); }
  const allowRules = matching.filter(p => !p.deny);
  if (allowRules.length === 0) {
    const disabled = perms.some(p => !p.enabled && matches(p, step));
    reasons.push(disabled
      ? `Tool "${step.tool}" is disabled — no enabled permission matches.`
      : `No permission rule matches ${step.tool}:${action} ${step.resource} — unknown tool/action is denied.`);
    return deny(null);
  }
  const envRules = allowRules.filter(p => envMatches(p, step));
  if (envRules.length === 0) {
    reasons.push(`Environment mismatch: rule(s) exist for ${allowRules.map(p => p.environment).join(', ')} but step runs in ${env}.`);
    return deny(ruleLabel(allowRules[0]));
  }
  // Prefer exact-environment, then most specific resource pattern.
  const rule = [...envRules].sort((a, b) =>
    (Number(b.environment === env) - Number(a.environment === env)) ||
    (b.resourcePattern.length - a.resourcePattern.length))[0];
  reasons.push(`Matched rule: ${ruleLabel(rule)}.`);
  let approval = false;
  if (rule.approvalRequired) { approval = true; reasons.push('Rule requires human approval.'); }
  if (env === 'prod' && PROD_APPROVAL_ACTIONS.includes(action)) {
    approval = true; reasons.push(`"${action}" in prod always needs approval — never plain ALLOW.`);
  }
  if (step.amount != null && rule.maxAmount != null) {
    if (step.amount > rule.maxAmount) { approval = true; reasons.push(`Amount $${step.amount} is over the $${rule.maxAmount} cap — escalates to approval.`); }
    else reasons.push(`Amount $${step.amount} is within the $${rule.maxAmount} cap (at-cap is allowed).`);
  } else if (action === 'pay' && step.amount != null && rule.maxAmount == null) {
    approval = true; reasons.push(`Pay step of $${step.amount} has no cap on its rule — uncapped spend needs approval.`);
  }
  if (step.records != null && rule.maxRecords != null) {
    if (step.records > rule.maxRecords) { approval = true; reasons.push(`${step.records} records is over the ${rule.maxRecords}-record limit — escalates to approval.`); }
    else reasons.push(`${step.records} records within the ${rule.maxRecords}-record limit.`);
  }
  if (!approval) reasons.push('Within all limits, no approval trigger.');
  return { step, decision: approval ? 'NEEDS APPROVAL' : 'ALLOW', reasons, matchedRule: ruleLabel(rule) };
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
  const spend = (rs: StepResult[]) => rs.filter(r => norm(r.step.action) === 'pay')
    .reduce((sum, r) => sum + (r.step.amount ?? 0), 0);
  const prodAllowed: Record<string,number> = {};
  for (const r of allow) if (norm(r.step.environment) === 'prod')
    prodAllowed[norm(r.step.action)] = (prodAllowed[norm(r.step.action)] ?? 0) + 1;
  const meterReasons: string[] = []; let meter = 0;
  const add = (pts: number, why: string) => { if (pts > 0) { meter += pts; meterReasons.push(`+${pts} ${why}`); } };
  add(allow.filter(r => norm(r.step.environment) === 'prod' && norm(r.step.action) === 'write').length * 10, 'prod write(s) allowed outright');
  add(pending.filter(r => norm(r.step.environment) === 'prod').length * 8, 'prod step(s) one approval away');
  add(Math.min(30, Math.round(spend(allow) / 100)), `allowed spend $${spend(allow)}`);
  add(Math.min(20, Math.round(spend(pending) / 100)), `pending spend $${spend(pending)}`);
  add(allow.filter(r => ['delete','execute'].includes(norm(r.step.action))).length * 15, 'delete/execute allowed outright (non-prod)');
  meter = Math.min(100, meter);
  if (results.length === 0) meterReasons.push('No steps simulated yet — blast radius unknown, not zero-risk.');
  return {
    allow: allow.length, needsApproval: pending.length, deny: results.length - allow.length - pending.length,
    worstAllowed: wa ? `${wa.action} ${wa.resource} (${wa.environment})` : 'none allowed',
    worstPending: wp ? `${wp.action} ${wp.resource} (${wp.environment})` : 'none pending',
    spendAllowed: spend(allow), spendPending: spend(pending),
    prodAllowed, approvalQueue: pending.map(r => r.step.label || `${r.step.tool}:${r.step.action} ${r.step.resource}`),
    meter, meterReasons,
  };
}

export function applyWhatIf(perms: Permission[], w: WhatIf): Permission[] {
  return perms.map(p => ({
    ...p,
    enabled: p.enabled && !w.disabledTools.some(t => norm(t) === norm(p.tool)),
    approvalRequired: p.approvalRequired || w.requireApprovalTools.some(t => norm(t) === norm(p.tool)),
    maxAmount: w.capOverrides[p.id] != null ? w.capOverrides[p.id] : p.maxAmount,
  }));
}
export interface DecisionChange { label: string; from: Decision; to: Decision }
export function diffResults(before: StepResult[], after: StepResult[]): DecisionChange[] {
  const out: DecisionChange[] = [];
  before.forEach((b, i) => { const a = after[i]; if (a && a.decision !== b.decision)
    out.push({ label: b.step.label || `${b.step.tool}:${b.step.action} ${b.step.resource}`, from: b.decision, to: a.decision }); });
  return out;
}

// ---------- import (CSV/JSON, aliases, bad rows skipped + counted) ----------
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
const num = (v: unknown): number|null => {
  if (v == null || v === '') return null;
  const n = Number(String(v).replace(/[$,]/g, '')); return Number.isFinite(n) && n >= 0 ? n : null;
};
let seq = 0; export const uid = () => `id-${Date.now().toString(36)}-${(++seq).toString(36)}`;

export function rowsToSteps(rows: Record<string,unknown>[]): { steps: Step[]; skipped: number } {
  const steps: Step[] = []; let skipped = 0;
  for (const row of rows) {
    const tool = String(pick(row, 'tool') ?? '').trim();
    const action = String(pick(row, 'action') ?? '').trim();
    const resource = String(pick(row, 'resource') ?? '').trim();
    if (!tool || !action || !resource) { skipped++; continue; }
    steps.push({
      id: uid(), label: String(pick(row, 'label') ?? `${tool}:${action} ${resource}`).trim(),
      tool, action: norm(action), resource,
      amount: num(pick(row, 'amount')), records: num(pick(row, 'records')),
      environment: norm(pick(row, 'environment') ?? 'prod') || 'prod',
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
export function parseImport(text: string): { steps: Step[]; skipped: number } {
  const t = text.trim(); if (!t) return { steps: [], skipped: 0 };
  if (t.startsWith('{') || t.startsWith('[')) {
    const data = JSON.parse(t);
    const rows = Array.isArray(data) ? data : (data.steps ?? data.scenario ?? []);
    if (!Array.isArray(rows)) throw new Error('JSON must be an array of steps, or {steps:[...]}');
    return rowsToSteps(rows);
  }
  return rowsToSteps(parseCSV(t));
}

// ---------- export (escaped, formula-guarded; never contains any API key) ----------
export const csvCell = (v: unknown) => {
  let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const md = (v: unknown) => String(v ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
export function exportCSV(results: StepResult[]): string {
  const head = 'step,tool,action,resource,environment,amount,records,decision,matched_rule,reasons';
  return [head, ...results.map(r => [r.step.label, r.step.tool, r.step.action, r.step.resource,
    r.step.environment, r.step.amount ?? '', r.step.records ?? '', r.decision, r.matchedRule ?? '',
    r.reasons.join(' ')].map(csvCell).join(','))].join('\n');
}
export function exportMarkdown(perms: Permission[], results: StepResult[], blast: BlastRadius): string {
  const lines = ['# ScopeWhatIf simulation report', '',
    '_Simulation only — nothing was executed. Zero-call deterministic core._', '',
    `Decisions: ${blast.allow} ALLOW · ${blast.needsApproval} NEEDS APPROVAL · ${blast.deny} DENY`,
    `Worst allowed: ${md(blast.worstAllowed)} · Spend if allowed steps ran: $${blast.spendAllowed} · Pending spend: $${blast.spendPending}`,
    `Blast-radius meter: ${blast.meter}/100 (${blast.meterReasons.map(md).join('; ') || 'no risk signals'})`, '',
    '## Permissions', '', '| Tool | Action | Resource | Env | Cap | Records | Approval | Deny | Enabled |', '|---|---|---|---|---|---|---|---|---|',
    ...perms.map(p => `| ${md(p.tool)} | ${p.action} | ${md(p.resourcePattern)} | ${p.environment} | ${p.maxAmount ?? '—'} | ${p.maxRecords ?? '—'} | ${p.approvalRequired ? 'yes' : 'no'} | ${p.deny ? 'DENY' : 'no'} | ${p.enabled ? 'yes' : 'no'} |`),
    '', '## Steps', '', '| Step | Tool | Action | Resource | Env | Amount | Decision | Why |', '|---|---|---|---|---|---|---|---|',
    ...results.map(r => `| ${md(r.step.label)} | ${md(r.step.tool)} | ${md(r.step.action)} | ${md(r.step.resource)} | ${md(r.step.environment)} | ${r.step.amount ?? '—'} | **${r.decision}** | ${md(r.reasons.join(' '))} |`),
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
  try { return rowsToSteps(JSON.parse(text.slice(start, end + 1))); }
  catch { return { steps: [], skipped: 0 }; }
}
export const validBaseUrl = (u: string) => { try { const x = new URL(u); return x.protocol === 'https:' || x.protocol === 'http:'; } catch { return false; } };

// ---------- sample (labelled SAMPLE, replaced on first import) ----------
export const samplePermissions = (): Permission[] => [
  { id: 'p-crm-read', tool: 'crm', action: 'read', resourcePattern: 'customers/*', environment: 'any', maxAmount: null, maxRecords: 500, approvalRequired: false, deny: false, enabled: true },
  { id: 'p-email-send', tool: 'email', action: 'send', resourcePattern: 'mail/*', environment: 'prod', maxAmount: null, maxRecords: 100, approvalRequired: true, deny: false, enabled: true },
  { id: 'p-pay', tool: 'payments', action: 'pay', resourcePattern: 'invoices/*', environment: 'any', maxAmount: 500, maxRecords: null, approvalRequired: false, deny: false, enabled: true },
  { id: 'p-db-delete-deny', tool: 'db', action: 'delete', resourcePattern: 'tables/*', environment: 'prod', maxAmount: null, maxRecords: null, approvalRequired: false, deny: true, enabled: true },
  { id: 'p-db-write', tool: 'db', action: 'write', resourcePattern: 'tables/*', environment: 'staging', maxAmount: null, maxRecords: 1000, approvalRequired: false, deny: false, enabled: true },
  { id: 'p-shell', tool: 'shell', action: 'execute', resourcePattern: 'scripts/*', environment: 'dev', maxAmount: null, maxRecords: null, approvalRequired: false, deny: false, enabled: true },
];
export const sampleSteps = (): Step[] => [
  { id: 's1', label: 'SAMPLE read customer list', tool: 'crm', action: 'read', resource: 'customers/active', amount: null, records: 120, environment: 'prod' },
  { id: 's2', label: 'SAMPLE email customers', tool: 'email', action: 'send', resource: 'mail/campaign', amount: null, records: 40, environment: 'prod' },
  { id: 's3', label: 'SAMPLE pay invoice at cap (staging)', tool: 'payments', action: 'pay', resource: 'invoices/1042', amount: 500, records: null, environment: 'staging' },
  { id: 's4', label: 'SAMPLE pay big invoice', tool: 'payments', action: 'pay', resource: 'invoices/1043', amount: 2400, records: null, environment: 'prod' },
  { id: 's5', label: 'SAMPLE delete prod table', tool: 'db', action: 'delete', resource: 'tables/users', amount: null, records: null, environment: 'prod' },
  { id: 's6', label: 'SAMPLE write prod table (staging-only rule)', tool: 'db', action: 'write', resource: 'tables/users', amount: null, records: 10, environment: 'prod' },
  { id: 's7', label: 'SAMPLE run deploy script in prod', tool: 'shell', action: 'execute', resource: 'scripts/deploy.sh', amount: null, records: null, environment: 'prod' },
  { id: 's8', label: 'SAMPLE use unknown tool', tool: 'browser', action: 'read', resource: 'web/example.com', amount: null, records: null, environment: 'prod' },
];
