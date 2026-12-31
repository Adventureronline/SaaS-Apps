// RotateWise core — metadata only. Secret VALUES are refused everywhere:
// form validation, CSV/JSON import, and the companion API all reject them.
export type Env = 'prod' | 'staging' | 'dev';
export type Kind = 'api-key' | 'api-token' | 'password' | 'certificate' | 'ssh-key' | 'database' | 'other';
export interface ExceptionRec { reason: string; approvedBy: string; expiresAt: string; }
export interface SecretMeta {
  id: string; name: string; system: string; owner: string;
  environment: Env; kind: Kind;
  createdAt: string; lastRotatedAt: string; // '' = never rotated / unknown
  policyDaysOverride: number | null;
  dependents: string[]; // blast radius: what breaks if this rotates
  criticality: 'critical' | 'high' | 'medium' | 'low';
  exception: ExceptionRec | null;
  evidenceUrl: string; notes: string; sample?: boolean;
}
export interface Policies { prod: number; staging: number; dev: number; apiTokenCap: number; passwordCap: number; dueSoonDays: number; }
export const DEFAULT_POLICIES: Policies = { prod: 90, staging: 180, dev: 365, apiTokenCap: 180, passwordCap: 90, dueSoonDays: 14 };
export interface AuditEvent { at: string; action: string; secretName: string; detail: string; }

// ---------- secret-value refusal ----------
const SECRET_PATTERNS: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'private key block'],
  [/\bAKIA[0-9A-Z]{16}\b/, 'AWS access key id'],
  [/\bghp_[A-Za-z0-9]{30,}\b/, 'GitHub personal access token'],
  [/\bgithub_pat_[A-Za-z0-9_]{30,}\b/, 'GitHub fine-grained token'],
  [/\bsk-(ant-)?[A-Za-z0-9_-]{20,}\b/, 'API secret key (sk-…)'],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/, 'Slack token'],
  [/\bAIza[0-9A-Za-z_-]{30,}\b/, 'Google API key'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/, 'JWT'],
  [/\b(password|passwd|secret|token|api[_-]?key)\s*[:=]\s*\S{4,}/i, 'labelled secret value'],
  [/\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s:@]+@/i, 'URL with embedded password'],
];
export function detectSecretValue(text: string): string | null {
  if (!text) return null;
  for (const [re, label] of SECRET_PATTERNS) if (re.test(text)) return label;
  return null;
}
const FORBIDDEN_KEYS = /^(value|secret|secret_value|secretvalue|password|passwd|token|api_key|apikey|private_key|credential|credentials)$/i;
export function validateMeta(s: Partial<SecretMeta>): string[] {
  const errs: string[] = [];
  if (!s.name?.trim()) errs.push('Name is required (a label like "Payments API key", never the key itself).');
  for (const [field, v] of Object.entries(s)) {
    if (typeof v === 'string') {
      const hit = detectSecretValue(v);
      if (hit) errs.push(`Refused: field "${field}" looks like a ${hit}. RotateWise stores metadata only — remove the value.`);
    }
  }
  if (s.evidenceUrl && !safeUrl(s.evidenceUrl)) errs.push('Evidence link must start with http:// or https://.');
  if (s.policyDaysOverride != null && (!Number.isFinite(s.policyDaysOverride) || s.policyDaysOverride <= 0 || s.policyDaysOverride > 3650))
    errs.push('Policy override must be 1–3650 days.');
  if (s.exception) {
    if (!s.exception.reason?.trim() || !s.exception.approvedBy?.trim() || !parseDate(s.exception.expiresAt))
      errs.push('Exception needs a reason, an approver, and a valid expiry date — otherwise it is not honored.');
  }
  return errs;
}
export function safeUrl(u: string): string | null {
  try { const url = new URL(u.trim()); return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null; }
  catch { return null; }
}

// ---------- dates (unknown stays unknown, never a finding) ----------
export function parseDate(s: string | undefined | null): Date | null {
  if (!s) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s.trim());
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] ? d : null;
}
export const DAY = 86400000;
export const iso = (d: Date) => d.toISOString().slice(0, 10);
export const addDays = (d: Date, n: number) => new Date(d.getTime() + n * DAY);
export const daysBetween = (a: Date, b: Date) => Math.round((b.getTime() - a.getTime()) / DAY);

// ---------- policy engine ----------
export function effectivePolicyDays(s: SecretMeta, p: Policies): { days: number; source: string } {
  if (s.policyDaysOverride != null && s.policyDaysOverride > 0)
    return { days: s.policyDaysOverride, source: `per-secret override ${s.policyDaysOverride}d` };
  let days = p[s.environment]; let source = `${s.environment} policy ${days}d`;
  if (s.kind === 'api-token' && p.apiTokenCap < days) { days = p.apiTokenCap; source = `API-token cap ${days}d`; }
  if (s.kind === 'password' && p.passwordCap < days) { days = p.passwordCap; source = `password cap ${days}d`; }
  return { days, source };
}

export type Status = 'overdue' | 'due-soon' | 'ok' | 'exception' | 'unknown';
export interface Assessment {
  secret: SecretMeta; status: Status; policyDays: number; policySource: string;
  ageDays: number | null; dueDate: string | null; daysLeft: number | null;
  neverRotated: boolean; exceptionExpired: boolean; blastScore: number;
}
export function assess(s: SecretMeta, p: Policies, today: Date): Assessment {
  const { days, source } = effectivePolicyDays(s, p);
  const rotated = parseDate(s.lastRotatedAt);
  const created = parseDate(s.createdAt);
  const base = rotated ?? created;
  const blastScore = s.dependents.length * ({ critical: 4, high: 3, medium: 2, low: 1 }[s.criticality]);
  const exc = s.exception;
  const excValid = !!(exc && exc.reason.trim() && exc.approvedBy.trim() && parseDate(exc.expiresAt));
  const excExpired = !!(exc && parseDate(exc.expiresAt) && parseDate(exc.expiresAt)! < today);
  if (!base) return { secret: s, status: 'unknown', policyDays: days, policySource: source, ageDays: null, dueDate: null, daysLeft: null, neverRotated: !rotated, exceptionExpired: excExpired, blastScore };
  const due = addDays(base, days);
  const daysLeft = daysBetween(today, due);
  let status: Status = daysLeft < 0 ? 'overdue' : daysLeft <= p.dueSoonDays ? 'due-soon' : 'ok';
  if (status === 'overdue' && excValid && !excExpired) status = 'exception';
  return { secret: s, status, policyDays: days, policySource: source, ageDays: daysBetween(base, today), dueDate: iso(due), daysLeft, neverRotated: !rotated, exceptionExpired: excExpired, blastScore };
}

export interface Finding { severity: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW'; title: string; secretName: string; detail: string; }
export function findings(list: SecretMeta[], p: Policies, today: Date): Finding[] {
  const out: Finding[] = [];
  for (const s of list) {
    const a = assess(s, p, today);
    if (a.status === 'overdue') {
      const sev = s.environment === 'prod' && (s.criticality === 'critical' || a.blastScore >= 8) ? 'CRITICAL'
        : s.environment === 'prod' ? 'HIGH' : 'MEDIUM';
      out.push({ severity: sev, title: `Overdue rotation: ${s.name}`, secretName: s.name,
        detail: `${Math.abs(a.daysLeft!)}d past due (${a.policySource}); blast radius ${s.dependents.length} dependent(s)${a.neverRotated ? '; never rotated since creation' : ''}.` });
    }
    if (a.exceptionExpired && a.status === 'overdue')
      out.push({ severity: 'HIGH', title: `Exception expired: ${s.name}`, secretName: s.name,
        detail: `Exception approved by ${s.exception!.approvedBy} expired ${s.exception!.expiresAt} — the overdue finding is back in force.` });
    if (a.status === 'due-soon')
      out.push({ severity: 'MEDIUM', title: `Due in ${a.daysLeft}d: ${s.name}`, secretName: s.name, detail: `Rotate by ${a.dueDate} (${a.policySource}).` });
    if (a.status === 'exception')
      out.push({ severity: 'LOW', title: `Under exception until ${s.exception!.expiresAt}: ${s.name}`, secretName: s.name,
        detail: `Approved by ${s.exception!.approvedBy}: ${s.exception!.reason}` });
    if (a.status === 'unknown')
      out.push({ severity: 'MEDIUM', title: `Unknown age: ${s.name}`, secretName: s.name,
        detail: 'No valid created/last-rotated date — cannot judge overdue. Add the date; unknown is not treated as overdue.' });
    if (!s.owner.trim())
      out.push({ severity: 'MEDIUM', title: `No owner: ${s.name}`, secretName: s.name, detail: 'Nobody is accountable for rotating this.' });
    if (s.evidenceUrl && !safeUrl(s.evidenceUrl))
      out.push({ severity: 'LOW', title: `Unsafe evidence link dropped: ${s.name}`, secretName: s.name, detail: 'Only http/https links are kept.' });
  }
  const rank = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };
  return out.sort((x, y) => rank[x.severity] - rank[y.severity]);
}

export function calendar(list: SecretMeta[], p: Policies, today: Date, horizonDays = 90) {
  return list.map(s => assess(s, p, today))
    .filter(a => a.dueDate && a.daysLeft !== null && a.daysLeft <= horizonDays)
    .sort((a, b) => a.dueDate!.localeCompare(b.dueDate!));
}
export function rotationChecklist(s: SecretMeta): string[] {
  const deps = s.dependents.length ? s.dependents.join(', ') : 'no dependents recorded — confirm before rotating';
  return [
    `Notify owner ${s.owner || '(unassigned!)'} and dependents: ${deps}.`,
    'Create the new credential alongside the old one (overlap window) where the system allows it.',
    'Deploy the new credential to every dependent; watch error rates.',
    'Revoke/delete the OLD credential — rotation is not done until the old one is dead.',
    'Verify the old credential is rejected, then mark rotated here with the date.',
  ];
}

// ---------- import / export (hostile-input safe) ----------
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = []; let row: string[] = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some(x => x.trim())) rows.push(row); row = []; }
    else cell += c;
  }
  row.push(cell); if (row.some(x => x.trim())) rows.push(row);
  if (rows.length < 2) return [];
  const head = rows[0].map(h => h.trim().toLowerCase().replace(/[\s-]+/g, '_'));
  return rows.slice(1).map(r => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));
}
const pick = (r: Record<string, any>, names: string[]) => {
  for (const n of names) { const v = r[n] ?? r[n.replace(/_/g, '')]; if (v !== undefined && v !== '') return String(v); }
  return '';
};
export function importInventory(text: string): { items: SecretMeta[]; errors: string[] } {
  const errors: string[] = []; let records: Record<string, any>[] = [];
  const trimmed = text.trim();
  if (!trimmed) return { items: [], errors: ['Nothing to import.'] };
  try {
    const j = JSON.parse(trimmed);
    records = Array.isArray(j) ? j : (j.secrets ?? j.items ?? []);
    if (!Array.isArray(records) || !records.length) errors.push('JSON must be an array of secret metadata (or {secrets:[…]}).');
  } catch { records = parseCsv(trimmed); if (!records.length) errors.push('Could not parse CSV (header + at least one row) or JSON.'); }
  const items: SecretMeta[] = [];
  records.forEach((r, i) => {
    const badKey = Object.keys(r).find(k => FORBIDDEN_KEYS.test(k.trim()) && String(r[k]).trim());
    if (badKey) { errors.push(`Row ${i + 1} refused: it contains a "${badKey}" field. RotateWise never imports secret values — remove that column and retry.`); return; }
    const envRaw = pick(r, ['environment', 'env']).toLowerCase();
    const env: Env = envRaw.startsWith('prod') ? 'prod' : envRaw.startsWith('stag') || envRaw === 'stage' ? 'staging' : 'dev';
    const kindRaw = pick(r, ['kind', 'type']).toLowerCase().replace(/[\s_]+/g, '-');
    const kind: Kind = (['api-key', 'api-token', 'password', 'certificate', 'ssh-key', 'database'].includes(kindRaw) ? kindRaw : 'other') as Kind;
    const critRaw = pick(r, ['criticality']).toLowerCase();
    const s: SecretMeta = {
      id: `imp-${Date.now()}-${i}`,
      name: pick(r, ['name', 'label', 'secret_name']), system: pick(r, ['system', 'service', 'provider']),
      owner: pick(r, ['owner', 'team']), environment: env, kind,
      createdAt: pick(r, ['created_at', 'created', 'createdat']).slice(0, 10),
      lastRotatedAt: pick(r, ['last_rotated_at', 'last_rotated', 'rotated_at', 'lastrotatedat']).slice(0, 10),
      policyDaysOverride: (() => { const v = parseInt(pick(r, ['policy_days', 'policy_days_override']), 10); return Number.isFinite(v) && v > 0 ? v : null; })(),
      dependents: pick(r, ['dependents', 'blast_radius', 'used_by']).split(/[;|]/).map(x => x.trim()).filter(Boolean),
      criticality: (['critical', 'high', 'medium', 'low'].includes(critRaw) ? critRaw : 'medium') as SecretMeta['criticality'],
      exception: pick(r, ['exception_expires_at', 'exception_expires'])
        ? { reason: pick(r, ['exception_reason']), approvedBy: pick(r, ['exception_approved_by', 'approved_by']), expiresAt: pick(r, ['exception_expires_at', 'exception_expires']).slice(0, 10) }
        : null,
      evidenceUrl: pick(r, ['evidence_url', 'evidence', 'link']), notes: pick(r, ['notes', 'note']),
    };
    const errs = validateMeta(s);
    if (errs.length) { errors.push(`Row ${i + 1} (${s.name || 'unnamed'}): ${errs.join(' ')}`); return; }
    if (s.evidenceUrl && !safeUrl(s.evidenceUrl)) s.evidenceUrl = '';
    items.push(s);
  });
  return { items, errors };
}
export const csvCell = (v: string | number) => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // spreadsheet formula guard
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
export function auditCsv(list: SecretMeta[], p: Policies, today: Date): string {
  const head = ['name', 'system', 'owner', 'environment', 'kind', 'created_at', 'last_rotated_at', 'policy_days', 'policy_source', 'due_date', 'status', 'days_left', 'dependents', 'exception_expires_at', 'exception_approved_by'];
  const lines = list.map(s => { const a = assess(s, p, today);
    return [s.name, s.system, s.owner, s.environment, s.kind, s.createdAt, s.lastRotatedAt || 'never', a.policyDays, a.policySource, a.dueDate ?? 'unknown', a.status, a.daysLeft ?? 'unknown', s.dependents.join('; '), s.exception?.expiresAt ?? '', s.exception?.approvedBy ?? ''].map(csvCell).join(','); });
  return [head.join(','), ...lines].join('\n');
}

export function sampleData(today = new Date()): SecretMeta[] {
  const d = (offset: number) => iso(addDays(today, offset));
  const base = { policyDaysOverride: null, evidenceUrl: '', notes: '', sample: true } as const;
  return [
    { ...base, id: 's1', name: 'Payments API key (SAMPLE)', system: 'Stripe-like payments', owner: 'platform-team', environment: 'prod', kind: 'api-key', createdAt: d(-400), lastRotatedAt: d(-140), dependents: ['checkout-api', 'billing-worker', 'refunds-job'], criticality: 'critical', exception: null },
    { ...base, id: 's2', name: 'Legacy reporting DB password (SAMPLE)', system: 'PostgreSQL reporting', owner: 'data-team', environment: 'prod', kind: 'database', createdAt: d(-500), lastRotatedAt: d(-200), dependents: ['nightly-reports'], criticality: 'high', exception: { reason: 'Vendor freeze during migration', approvedBy: 'ciso-office', expiresAt: d(-10) } },
    { ...base, id: 's3', name: 'CI deploy token (SAMPLE)', system: 'GitHub Actions', owner: 'platform-team', environment: 'prod', kind: 'api-token', createdAt: d(-80), lastRotatedAt: d(-80), dependents: ['release-pipeline'], criticality: 'high', exception: null },
    { ...base, id: 's4', name: 'Staging webhook signing secret (SAMPLE)', system: 'Webhooks', owner: '', environment: 'staging', kind: 'other', createdAt: d(-30), lastRotatedAt: d(-30), dependents: [], criticality: 'low', exception: null },
    { ...base, id: 's5', name: 'TLS certificate — api.example.com (SAMPLE)', system: 'Load balancer', owner: 'infra', environment: 'prod', kind: 'certificate', createdAt: d(-60), lastRotatedAt: d(-60), dependents: ['api-gateway'], criticality: 'high', exception: null, policyDaysOverride: 365 },
  ];
}
