// RotateWise core — metadata only. Secret VALUES are refused/stripped everywhere:
// form validation rejects them, importers strip value-shaped fields (counted,
// never stored), exports are built from known metadata fields only, and the
// companion API mirrors this. There is no field that can hold a value.
//
// Honesty rules (v0.2.0 advance pass):
// - SAMPLE rows are labelled, excluded from totals/calendar/findings/exports,
//   and purged when the first real secret is added/imported.
// - Unknown environment = unknown policy. It is flagged needs-classification,
//   never silently given the laxest (dev) policy and never read as ok.
// - Future / impossible dates read invalid/unknown, never ok.
// - Exception expiry is a LOCAL calendar date: an exception expiring
//   2027-01-01 is honored through the end of 2027-01-01 local time and is
//   expired from 2027-01-02 local. All "today" comparisons use the local
//   calendar day, not the UTC instant.
export const VERSION = '0.2.0';
export type Env = 'prod' | 'staging' | 'dev' | 'unknown';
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
  source: string; // provenance: manual | import:<format> | backup-restore | sample
  importedAt: string; // ISO date this record entered / was last refreshed
  rotationEnabled: boolean | null; // cloud-reported auto-rotation, null = not reported
}
export interface Policies { prod: number; staging: number; dev: number; apiTokenCap: number; passwordCap: number; dueSoonDays: number; }
export const DEFAULT_POLICIES: Policies = { prod: 90, staging: 180, dev: 365, apiTokenCap: 180, passwordCap: 90, dueSoonDays: 14 };
export interface AuditEvent { at: string; action: string; secretName: string; detail: string; }

// ---------- secret-value refusal ----------
const SECRET_PATTERNS: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'private key block'],
  [/\bA[KS]IA[0-9A-Z]{16}\b/, 'AWS access key id'],
  [/\bghp_[A-Za-z0-9]{30,}\b/, 'GitHub personal access token'],
  [/\bgithub_pat_[A-Za-z0-9_]{30,}\b/, 'GitHub fine-grained token'],
  [/\bglpat-[A-Za-z0-9_-]{15,}\b/, 'GitLab personal access token'],
  [/\bsk-(ant-)?[A-Za-z0-9_-]{20,}\b/, 'API secret key (sk-…)'],
  [/\b[sr]k_(live|test)_[A-Za-z0-9]{16,}\b/, 'Stripe secret key'],
  [/\bwhsec_[A-Za-z0-9]{16,}\b/, 'webhook signing secret'],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/, 'Slack token'],
  [/\bxapp-[A-Za-z0-9-]{10,}\b/, 'Slack app token'],
  [/\bAIza[0-9A-Za-z_-]{30,}\b/, 'Google API key'],
  [/\bnpm_[A-Za-z0-9]{30,}\b/, 'npm token'],
  [/\bpypi-[A-Za-z0-9_-]{30,}\b/, 'PyPI token'],
  [/\bhf_[A-Za-z0-9]{30,}\b/, 'Hugging Face token'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/, 'JWT'],
  [/\bbearer\s+[A-Za-z0-9._-]{16,}/i, 'bearer token'],
  [/\b(password|passwd|secret|token|api[_-]?key|client[_-]?secret)\s*[:=]\s*\S{4,}/i, 'labelled secret value'],
  [/\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s:@]+@/i, 'URL with embedded password'],
];
export function detectSecretValue(text: string): string | null {
  if (!text) return null;
  // ARNs are metadata, and "...:secret:prod/payments" must not trip the
  // labelled-secret pattern.
  const scanned = text.replace(/\barn:[a-z0-9-]+:[a-z0-9-]+:[^:\s]*:[^:\s]*:[^\s]+/gi, ' ');
  for (const [re, label] of SECRET_PATTERNS) if (re.test(scanned)) return label;
  return null;
}
// Field names that would hold a value. Compared after lower-casing and removing
// _/- /spaces, so secret_value / SecretString / api-key all match. Anchored by
// exact set membership: secret_name, password_last_changed, password_enabled
// (metadata) do NOT match.
const FORBIDDEN_KEYS = new Set([
  'value', 'secret', 'secretvalue', 'secretstring', 'secretbinary', 'password',
  'passwd', 'pwd', 'passphrase', 'token', 'accesstoken', 'refreshtoken',
  'idtoken', 'sessiontoken', 'apikey', 'apisecret', 'clientsecret',
  'privatekey', 'signingkey', 'encryptionkey', 'masterkey', 'credential',
  'credentials', 'authorization', 'auth', 'bearer', 'connectionstring',
  'otp', 'totp', 'seed', 'mnemonic',
]);
const normKey = (k: string) => k.toLowerCase().replace(/[_\-\s]/g, '');
export const isForbiddenKey = (k: string) => FORBIDDEN_KEYS.has(normKey(k));

/** Recursively remove value-shaped fields; returns how many non-empty ones were
 * stripped. `tags` subtrees are metadata (Key/Value pairs) and are left alone. */
export function stripSecretFields(raw: any): { clean: any; stripped: number } {
  let stripped = 0;
  const walk = (v: any, key: string): any => {
    if (Array.isArray(v)) return v.map(x => walk(x, key));
    if (v && typeof v === 'object') {
      const out: Record<string, any> = {};
      for (const [k, val] of Object.entries(v)) {
        if (key !== 'tags' && isForbiddenKey(k)) {
          if (val !== null && val !== undefined && String(val).trim() !== '') stripped++;
          continue;
        }
        out[k] = walk(val, normKey(k));
      }
      return out;
    }
    return v;
  };
  return { clean: walk(raw, ''), stripped };
}

export function validateMeta(s: Partial<SecretMeta>): string[] {
  const errs: string[] = [];
  if (!s.name?.trim()) errs.push('Name is required (a label like "Payments API key", never the key itself).');
  const scan = (field: string, v: unknown) => {
    if (typeof v === 'string') {
      const hit = detectSecretValue(v);
      if (hit) errs.push(`Refused: field "${field}" looks like a ${hit}. RotateWise stores metadata only — remove the value.`);
    }
  };
  for (const [field, v] of Object.entries(s)) scan(field, v);
  (s.dependents ?? []).forEach((d, i) => scan(`dependents[${i}]`, d));
  if (s.exception) { scan('exception.reason', s.exception.reason); scan('exception.approvedBy', s.exception.approvedBy); }
  if (s.environment && !['prod', 'staging', 'dev', 'unknown'].includes(s.environment))
    errs.push('Environment must be prod, staging, dev, or unknown (unknown is flagged for classification, never treated as dev).');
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

// ---------- dates (unknown stays unknown, never a finding of "ok") ----------
export function parseDate(s: string | undefined | null): Date | null {
  if (!s) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s).trim());
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] ? d : null;
}
export const DAY = 86400000;
export const iso = (d: Date) => d.toISOString().slice(0, 10);
export const addDays = (d: Date, n: number) => new Date(d.getTime() + n * DAY);
export const daysBetween = (a: Date, b: Date) => Math.round((b.getTime() - a.getTime()) / DAY);
/** The local calendar day of `d`, as UTC midnight — the unit all policy maths
 * uses, so exception/due boundaries follow the user's local date. */
export const localDay = (d: Date) => new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
export const todayLocalIso = () => iso(localDay(new Date()));
/** Cloud timestamps arrive as ISO strings or epoch seconds/milliseconds. */
export function cloudDate(v: unknown): string {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v === 'number' && Number.isFinite(v)) {
    const ms = v > 1e11 ? v : v * 1000;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? '' : iso(d); // epoch → UTC calendar date
  }
  const s = String(v).trim();
  if (/^(n\/a|not_supported|no_information|never|none)$/i.test(s)) return '';
  return parseDate(s) ? s.slice(0, 10) : '';
}

// ---------- policy engine ----------
export function effectivePolicyDays(s: SecretMeta, p: Policies): { days: number | null; source: string; needsClassification: boolean } {
  const needsClassification = s.environment === 'unknown';
  if (s.policyDaysOverride != null && s.policyDaysOverride > 0)
    return { days: s.policyDaysOverride, source: `per-secret override ${s.policyDaysOverride}d`, needsClassification };
  if (needsClassification)
    return { days: null, source: 'environment unknown — no policy until classified (never assumed dev)', needsClassification };
  let days = p[s.environment as 'prod' | 'staging' | 'dev'];
  let source = `${s.environment} policy ${days}d`;
  if (s.kind === 'api-token' && p.apiTokenCap < days) { days = p.apiTokenCap; source = `API-token cap ${days}d`; }
  if (s.kind === 'password' && p.passwordCap < days) { days = p.passwordCap; source = `password cap ${days}d`; }
  return { days, source, needsClassification };
}

export type Status = 'overdue' | 'due-soon' | 'ok' | 'exception' | 'unknown' | 'needs-classification';
export interface Assessment {
  secret: SecretMeta; status: Status; policyDays: number | null; policySource: string;
  ageDays: number | null; dueDate: string | null; daysLeft: number | null;
  neverRotated: boolean; exceptionExpired: boolean; blastScore: number;
  needsClassification: boolean; invalidDate: string | null;
}
export function assess(s: SecretMeta, p: Policies, today: Date): Assessment {
  const t = localDay(today);
  const { days, source, needsClassification } = effectivePolicyDays(s, p);
  const rotated = parseDate(s.lastRotatedAt);
  const created = parseDate(s.createdAt);
  const blastScore = s.dependents.length * ({ critical: 4, high: 3, medium: 2, low: 1 }[s.criticality]);
  const exc = s.exception;
  const excExp = exc ? parseDate(exc.expiresAt) : null;
  const excValid = !!(exc && exc.reason.trim() && exc.approvedBy.trim() && excExp);
  // Local-date boundary: honored through the expiry day itself, expired after.
  const excExpired = !!(excExp && excExp < t);
  const base = { secret: s, policyDays: days, policySource: source, neverRotated: !rotated,
    exceptionExpired: excExpired, blastScore, needsClassification };
  // Impossible dates are invalid/unknown — a future rotation must never read ok.
  let invalidDate: string | null = null;
  if (rotated && rotated > t) invalidDate = `last-rotated date ${s.lastRotatedAt.slice(0, 10)} is in the future`;
  else if (created && created > t) invalidDate = `created date ${s.createdAt.slice(0, 10)} is in the future`;
  else if (rotated && created && rotated < created) invalidDate = 'last-rotated date is before the created date';
  if (invalidDate)
    return { ...base, status: needsClassification ? 'needs-classification' : 'unknown',
      ageDays: null, dueDate: null, daysLeft: null, invalidDate };
  const baseDate = rotated ?? created;
  if (!baseDate || days === null)
    return { ...base, status: needsClassification ? 'needs-classification' : 'unknown',
      ageDays: baseDate ? daysBetween(baseDate, t) : null, dueDate: null, daysLeft: null, invalidDate: null };
  const due = addDays(baseDate, days);
  const daysLeft = daysBetween(t, due);
  let status: Status = daysLeft < 0 ? 'overdue' : daysLeft <= p.dueSoonDays ? 'due-soon' : 'ok';
  if (status === 'overdue' && excValid && !excExpired) status = 'exception';
  // Unknown environment is never ok/exception-cleared, even with an override:
  // classification comes first (due maths still shown for triage).
  if (needsClassification) status = 'needs-classification';
  return { ...base, status, ageDays: daysBetween(baseDate, t), dueDate: iso(due), daysLeft, invalidDate: null };
}

export interface Finding { severity: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW'; title: string; secretName: string; detail: string; }
export const realItems = (list: SecretMeta[]) => list.filter(s => !s.sample);
export const sampleItems = (list: SecretMeta[]) => list.filter(s => s.sample);
export const clearSamples = (list: SecretMeta[]) => realItems(list);

export function findings(list: SecretMeta[], p: Policies, today: Date, opts: { includeSample?: boolean } = {}): Finding[] {
  const scoped = opts.includeSample ? list : realItems(list);
  const out: Finding[] = [];
  for (const s of scoped) {
    const a = assess(s, p, today);
    if (a.needsClassification)
      out.push({ severity: 'HIGH', title: `Needs classification: ${s.name}`, secretName: s.name,
        detail: `Environment is unknown, so no rotation policy applies yet — it is not assumed dev and not counted as ok. Classify it (prod/staging/dev)${a.daysLeft !== null && a.daysLeft < 0 ? `; on its override it is already ${Math.abs(a.daysLeft)}d past due` : ''}.` });
    if (a.invalidDate)
      out.push({ severity: 'HIGH', title: `Invalid date: ${s.name}`, secretName: s.name,
        detail: `The ${a.invalidDate} — age cannot be judged, so this reads unknown, never ok. Fix the date.` });
    if (a.status === 'overdue') {
      const sev = s.environment === 'prod' && (s.criticality === 'critical' || a.blastScore >= 8) ? 'CRITICAL'
        : s.environment === 'prod' ? 'HIGH' : 'MEDIUM';
      out.push({ severity: sev, title: `Overdue rotation: ${s.name}`, secretName: s.name,
        detail: `${Math.abs(a.daysLeft!)}d past due (${a.policySource}); blast radius ${s.dependents.length} dependent(s)${a.neverRotated ? '; never rotated since creation' : ''}.` });
    }
    if (a.exceptionExpired && a.status === 'overdue')
      out.push({ severity: 'HIGH', title: `Exception expired: ${s.name}`, secretName: s.name,
        detail: `Exception approved by ${s.exception!.approvedBy} expired ${s.exception!.expiresAt} (local date) — the overdue finding is back in force.` });
    if (a.status === 'due-soon')
      out.push({ severity: 'MEDIUM', title: `Due in ${a.daysLeft}d: ${s.name}`, secretName: s.name, detail: `Rotate by ${a.dueDate} (${a.policySource}).` });
    if (a.status === 'exception')
      out.push({ severity: 'LOW', title: `Under exception until ${s.exception!.expiresAt}: ${s.name}`, secretName: s.name,
        detail: `Approved by ${s.exception!.approvedBy}: ${s.exception!.reason} (honored through that local date).` });
    if (a.status === 'unknown' && !a.invalidDate)
      out.push({ severity: 'MEDIUM', title: `Unknown age: ${s.name}`, secretName: s.name,
        detail: 'No valid created/last-rotated date — cannot judge overdue. Add the date; unknown is not treated as overdue or as ok.' });
    if (s.rotationEnabled === false)
      out.push({ severity: 'MEDIUM', title: `Auto-rotation off: ${s.name}`, secretName: s.name,
        detail: 'The source system reports automatic rotation disabled — this only changes when someone rotates it by hand.' });
    if (!s.owner.trim())
      out.push({ severity: 'MEDIUM', title: `No owner: ${s.name}`, secretName: s.name, detail: 'Nobody is accountable for rotating this.' });
    if (s.evidenceUrl && !safeUrl(s.evidenceUrl))
      out.push({ severity: 'LOW', title: `Unsafe evidence link dropped: ${s.name}`, secretName: s.name, detail: 'Only http/https links are kept.' });
  }
  const rank = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };
  return out.sort((x, y) => rank[x.severity] - rank[y.severity]);
}

export function calendar(list: SecretMeta[], p: Policies, today: Date, horizonDays = 90, opts: { includeSample?: boolean } = {}) {
  const scoped = opts.includeSample ? list : realItems(list);
  return scoped.map(s => assess(s, p, today))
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

// ---------- dedupe / upsert / sample purge ----------
export const dedupeKey = (s: Pick<SecretMeta, 'name' | 'system' | 'environment'>) =>
  `${s.name.trim().toLowerCase()}|${s.system.trim().toLowerCase()}|${s.environment}`;
const nameSystemKey = (s: Pick<SecretMeta, 'name' | 'system'>) =>
  `${s.name.trim().toLowerCase()}|${s.system.trim().toLowerCase()}`;
const CRIT_RANK = { critical: 4, high: 3, medium: 2, low: 1 } as const;
/** Merge an incoming record over an existing one: fresh non-empty metadata
 * wins, but a re-import never wipes dependents/exceptions/owner/classification
 * it simply didn't mention. */
export function mergeRecord(existing: SecretMeta, incoming: SecretMeta): SecretMeta {
  return {
    ...existing,
    name: incoming.name || existing.name,
    system: incoming.system || existing.system,
    owner: incoming.owner || existing.owner,
    environment: incoming.environment !== 'unknown' ? incoming.environment : existing.environment,
    kind: incoming.kind !== 'other' ? incoming.kind : existing.kind,
    createdAt: incoming.createdAt || existing.createdAt,
    lastRotatedAt: incoming.lastRotatedAt || existing.lastRotatedAt,
    policyDaysOverride: incoming.policyDaysOverride ?? existing.policyDaysOverride,
    dependents: [...new Set([...existing.dependents, ...incoming.dependents])],
    criticality: CRIT_RANK[incoming.criticality] > CRIT_RANK[existing.criticality] ? incoming.criticality : existing.criticality,
    exception: incoming.exception ?? existing.exception,
    evidenceUrl: incoming.evidenceUrl || existing.evidenceUrl,
    notes: incoming.notes || existing.notes,
    sample: existing.sample && incoming.sample ? true : undefined,
    source: incoming.source, importedAt: incoming.importedAt,
    rotationEnabled: incoming.rotationEnabled ?? existing.rotationEnabled,
  };
}
export interface MergeResult { items: SecretMeta[]; added: number; updated: number; purgedSamples: number; }
/** Upsert incoming records into the inventory. The first real (non-sample)
 * record purges every SAMPLE row. Re-importing the same inventory updates in
 * place instead of duplicating. Matching is name+system+environment, with an
 * unknown environment matching a classified record of the same name+system. */
export function mergeImport(existing: SecretMeta[], incoming: SecretMeta[]): MergeResult {
  const incomingReal = incoming.some(s => !s.sample);
  const purgedSamples = incomingReal ? sampleItems(existing).length : 0;
  const items = incomingReal ? realItems(existing).slice() : existing.slice();
  let added = 0, updated = 0;
  for (const inc of incoming) {
    let idx = items.findIndex(x => dedupeKey(x) === dedupeKey(inc));
    if (idx < 0) idx = items.findIndex(x => nameSystemKey(x) === nameSystemKey(inc) &&
      (x.environment === 'unknown' || inc.environment === 'unknown'));
    if (idx >= 0) { items[idx] = mergeRecord(items[idx], inc); updated++; }
    else { items.unshift(inc); added++; }
  }
  return { items, added, updated, purgedSamples };
}

// ---------- import (hostile-input safe) ----------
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
  for (const n of names) {
    const v = r[n] ?? r[n.replace(/_/g, '')] ??
      r[n.replace(/_([a-z])/g, (_, c) => c.toUpperCase())];
    if (v !== undefined && v !== null && v !== '') return String(v);
  }
  return '';
};
export function parseEnv(raw: string): Env {
  const e = String(raw ?? '').trim().toLowerCase();
  if (e.startsWith('prod') || e === 'production' || e === 'live') return 'prod';
  if (e.startsWith('stag') || e === 'stage' || e === 'preprod' || e === 'uat' || e === 'qa') return 'staging';
  if (e.startsWith('dev') || e === 'development' || e === 'test' || e === 'sandbox' || e === 'local') return 'dev';
  return 'unknown'; // never default to the laxest policy
}
const parseKind = (raw: string): Kind => {
  const k = String(raw ?? '').toLowerCase().replace(/[\s_]+/g, '-');
  return (['api-key', 'api-token', 'password', 'certificate', 'ssh-key', 'database'].includes(k) ? k : 'other') as Kind;
};
const parseCrit = (raw: string): SecretMeta['criticality'] => {
  const c = String(raw ?? '').toLowerCase();
  return (['critical', 'high', 'medium', 'low'].includes(c) ? c : 'medium') as SecretMeta['criticality'];
};
let uidCounter = 0;
const uid = (prefix: string) => `${prefix}-${Date.now()}-${uidCounter++}`;
/** Free text from a cloud export that looks like a value is dropped, not stored. */
const safeText = (v: unknown, notices: string[], field: string): string => {
  const s = String(v ?? '').trim();
  const hit = detectSecretValue(s);
  if (hit) { notices.push(`Dropped ${field}: it looked like a ${hit}. Values are never stored.`); return ''; }
  return s;
};
const tagValue = (tags: any, keys: string[]): string => {
  if (Array.isArray(tags)) {
    for (const t of tags) {
      const k = String(t?.Key ?? t?.key ?? '').toLowerCase();
      if (keys.includes(k)) return String(t?.Value ?? t?.value ?? '');
    }
  } else if (tags && typeof tags === 'object') {
    for (const [k, v] of Object.entries(tags))
      if (keys.includes(k.toLowerCase())) return String(v ?? '');
  }
  return '';
};

export type ImportFormat = 'csv' | 'json' | 'iam-credential-report' | 'aws-secrets-manager' | 'azure-key-vault' | 'rotatewise-backup';
export interface ImportResult {
  items: SecretMeta[]; errors: string[]; notices: string[];
  strippedSecretFields: number; format: ImportFormat;
}
const blankMeta = (source: string): SecretMeta => ({
  id: uid('imp'), name: '', system: '', owner: '', environment: 'unknown', kind: 'other',
  createdAt: '', lastRotatedAt: '', policyDaysOverride: null, dependents: [],
  criticality: 'medium', exception: null, evidenceUrl: '', notes: '',
  source, importedAt: todayLocalIso(), rotationEnabled: null,
});

/** Coerce one generic record (CSV row, JSON object, or a RotateWise backup
 * item — camelCase and snake_case both accepted, dependents array and
 * exception object preserved, so our own backup round-trips). */
function recordToMeta(r: Record<string, any>, source: string, notices: string[]): SecretMeta {
  const depsRaw = r.dependents ?? r.blast_radius ?? r.used_by;
  const dependents = Array.isArray(depsRaw)
    ? depsRaw.map(x => String(x).trim()).filter(Boolean)
    : String(depsRaw ?? '').split(/[;|]/).map(x => x.trim()).filter(Boolean);
  const excRaw = (r.exception && typeof r.exception === 'object') ? r.exception : null;
  const excExpires = excRaw ? cloudDate(excRaw.expiresAt ?? excRaw.expires_at)
    : cloudDate(pick(r, ['exception_expires_at', 'exception_expires']));
  const s: SecretMeta = {
    ...blankMeta(source),
    id: typeof r.id === 'string' && r.id ? r.id : uid('imp'),
    name: pick(r, ['name', 'label', 'secret_name']),
    system: pick(r, ['system', 'service', 'provider']),
    owner: pick(r, ['owner', 'team']),
    environment: parseEnv(pick(r, ['environment', 'env'])),
    kind: parseKind(pick(r, ['kind', 'type'])),
    createdAt: cloudDate(pick(r, ['created_at', 'created', 'createdat'])),
    lastRotatedAt: cloudDate(pick(r, ['last_rotated_at', 'last_rotated', 'rotated_at', 'lastrotatedat'])),
    policyDaysOverride: (() => {
      const v = parseInt(pick(r, ['policy_days_override', 'policy_days', 'policydays']), 10);
      return Number.isFinite(v) && v > 0 ? v : null;
    })(),
    dependents, criticality: parseCrit(pick(r, ['criticality'])),
    exception: excExpires ? {
      reason: excRaw ? String(excRaw.reason ?? '') : pick(r, ['exception_reason']),
      approvedBy: excRaw ? String(excRaw.approvedBy ?? excRaw.approved_by ?? '') : pick(r, ['exception_approved_by', 'approved_by']),
      expiresAt: excExpires,
    } : null,
    evidenceUrl: pick(r, ['evidence_url', 'evidence', 'link']),
    notes: safeText(pick(r, ['notes', 'note']), notices, 'notes'),
    sample: r.sample === true ? true : undefined,
    source: typeof r.source === 'string' && r.source && source === 'backup-restore' ? r.source : source,
    importedAt: cloudDate(r.importedAt ?? r.imported_at) || todayLocalIso(),
    rotationEnabled: typeof r.rotationEnabled === 'boolean' ? r.rotationEnabled
      : typeof r.rotation_enabled === 'boolean' ? r.rotation_enabled : null,
  };
  if (s.evidenceUrl && !safeUrl(s.evidenceUrl)) s.evidenceUrl = '';
  return s;
}

/** AWS IAM credential report CSV (metadata only — the report contains no
 * values). One record per console password and per active access key.
 * Environment is unknown (IAM is global): classify after import. */
function importIamReport(rows: Record<string, string>[], notices: string[]): SecretMeta[] {
  const items: SecretMeta[] = [];
  for (const r of rows) {
    const user = (r.user ?? '').trim();
    if (!user) continue;
    const isRoot = user === '<root_account>';
    const label = isRoot ? 'AWS root account' : `IAM user ${user}`;
    const created = cloudDate(r.user_creation_time);
    const mfaOff = /^false$/i.test(r.mfa_active ?? '');
    const arnNote = r.arn ? `ARN ${r.arn}.` : '';
    if (/^true$/i.test(r.password_enabled ?? '')) {
      const lastChanged = cloudDate(r.password_last_changed);
      const nextRotation = cloudDate(r.password_next_rotation);
      let override: number | null = null;
      if (lastChanged && nextRotation) {
        const d = daysBetween(parseDate(lastChanged)!, parseDate(nextRotation)!);
        if (d > 0 && d <= 3650) override = d;
      }
      items.push({ ...blankMeta('import:iam-credential-report'),
        name: `${label} — console password`, system: 'AWS IAM', owner: '',
        kind: 'password', createdAt: created, lastRotatedAt: lastChanged,
        policyDaysOverride: override,
        criticality: isRoot ? 'critical' : mfaOff ? 'high' : 'medium',
        notes: [arnNote, mfaOff ? 'MFA not active.' : 'MFA active.',
          r.password_last_used && cloudDate(r.password_last_used) ? `Password last used ${cloudDate(r.password_last_used)}.` : '',
          nextRotation ? `AWS password_next_rotation ${nextRotation}.` : ''].filter(Boolean).join(' ') });
    }
    for (const n of [1, 2]) {
      if (!/^true$/i.test(r[`access_key_${n}_active`] ?? '')) continue;
      const lastRotated = cloudDate(r[`access_key_${n}_last_rotated`]);
      const lastUsed = cloudDate(r[`access_key_${n}_last_used_date`]);
      items.push({ ...blankMeta('import:iam-credential-report'),
        name: `${label} — access key ${n}`, system: 'AWS IAM', owner: '',
        kind: 'api-key', createdAt: created, lastRotatedAt: lastRotated,
        criticality: isRoot ? 'critical' : 'high',
        notes: [arnNote, 'IAM reports access_key_last_rotated as creation-or-last-rotation.',
          lastUsed ? `Key last used ${lastUsed}.` : 'Key last-used date not reported.'].filter(Boolean).join(' ') });
    }
  }
  if (items.length) notices.push('IAM credential report: environment is unknown (IAM is global) — classify each record; until then no policy applies and nothing reads as ok.');
  return items;
}

/** AWS Secrets Manager `list-secrets` JSON (metadata only). SecretString /
 * SecretBinary, if someone pasted get-secret-value output, are stripped and
 * counted — never stored. */
function importAwsSecretsManager(list: any[], notices: string[]): SecretMeta[] {
  return list.map((r: any) => {
    const tags = r.Tags ?? r.tags;
    const afterDays = Number(r.RotationRules?.AutomaticallyAfterDays ?? r.rotationRules?.automaticallyAfterDays);
    return { ...blankMeta('import:aws-secrets-manager'),
      name: String(r.Name ?? r.name ?? ''), system: 'AWS Secrets Manager',
      owner: tagValue(tags, ['owner', 'team']),
      environment: parseEnv(tagValue(tags, ['environment', 'env'])),
      kind: 'other' as Kind,
      createdAt: cloudDate(r.CreatedDate ?? r.createdDate),
      lastRotatedAt: cloudDate(r.LastRotatedDate ?? r.lastRotatedDate),
      policyDaysOverride: Number.isFinite(afterDays) && afterDays > 0 ? afterDays : null,
      rotationEnabled: typeof (r.RotationEnabled ?? r.rotationEnabled) === 'boolean'
        ? (r.RotationEnabled ?? r.rotationEnabled) : null,
      notes: [safeText(r.Description ?? r.description, notices, 'description'),
        cloudDate(r.LastChangedDate ?? r.lastChangedDate) ? `Last changed ${cloudDate(r.LastChangedDate ?? r.lastChangedDate)}.` : '',
        r.ARN ? `ARN ${r.ARN}.` : ''].filter(Boolean).join(' ') };
  }).filter(s => s.name);
}

/** Azure Key Vault `az keyvault secret list` JSON (metadata only; the `value`
 * field from `secret show` output is stripped and counted). `updated` is the
 * last-modification time, used as the last-rotated proxy and labelled so. */
function importAzureKeyVault(list: any[], notices: string[]): SecretMeta[] {
  return list.map((r: any) => {
    const attrs = r.attributes ?? {};
    const vault = /https:\/\/([^.]+)\.vault\.azure\.net/i.exec(String(r.id ?? ''))?.[1] ?? '';
    const expires = cloudDate(attrs.expires ?? attrs.exp);
    return { ...blankMeta('import:azure-key-vault'),
      name: String(r.name ?? ''), system: vault ? `Azure Key Vault (${vault})` : 'Azure Key Vault',
      owner: tagValue(r.tags, ['owner', 'team']),
      environment: parseEnv(tagValue(r.tags, ['environment', 'env'])),
      kind: 'other' as Kind,
      createdAt: cloudDate(attrs.created ?? attrs.iat),
      lastRotatedAt: cloudDate(attrs.updated ?? attrs.nbf),
      notes: ['Last-rotated uses Key Vault "updated" (last modification) as a proxy.',
        expires ? `Expires ${expires}.` : '',
        attrs.enabled === false ? 'Currently disabled in Key Vault.' : ''].filter(Boolean).join(' ') };
  }).filter(s => s.name);
}

export function importInventory(text: string): ImportResult {
  const errors: string[] = [], notices: string[] = [];
  const trimmed = text.trim();
  if (!trimmed) return { items: [], errors: ['Nothing to import.'], notices, strippedSecretFields: 0, format: 'csv' };
  let format: ImportFormat = 'csv';
  let items: SecretMeta[] = [];
  let strippedSecretFields = 0;
  let parsedJson: any = null, isJson = false;
  try { parsedJson = JSON.parse(trimmed); isJson = true; } catch { /* CSV path */ }
  if (isJson) {
    const { clean, stripped } = stripSecretFields(parsedJson);
    strippedSecretFields = stripped;
    const secretList = clean?.SecretList ?? clean?.secretList;
    const arr = Array.isArray(clean) ? clean : (clean?.secrets ?? clean?.items ?? null);
    if (Array.isArray(secretList)) {
      format = 'aws-secrets-manager';
      items = importAwsSecretsManager(secretList, notices);
    } else if (Array.isArray(arr) && arr.length && arr.every((r: any) => r && typeof r === 'object' && (r.attributes || /vault\.azure\.net/i.test(String(r.id ?? ''))))) {
      format = 'azure-key-vault';
      items = importAzureKeyVault(arr, notices);
    } else if (Array.isArray(arr)) {
      format = clean?.app === 'rotatewise' ? 'rotatewise-backup' : 'json';
      const source = format === 'rotatewise-backup' ? 'backup-restore' : 'import:json';
      arr.forEach((r: any, i: number) => {
        if (!r || typeof r !== 'object') { errors.push(`Row ${i + 1} skipped: not an object.`); return; }
        const s = recordToMeta(r, source, notices);
        const errs = validateMeta(s);
        if (errs.length) { errors.push(`Row ${i + 1} (${s.name || 'unnamed'}): ${errs.join(' ')}`); return; }
        items.push(s);
      });
    } else {
      errors.push('JSON must be an array of secret metadata, {secrets:[…]}, an AWS Secrets Manager list-secrets result, or an Azure Key Vault secret list.');
    }
  } else {
    const rows = parseCsv(trimmed);
    if (!rows.length) errors.push('Could not parse CSV (header + at least one row) or JSON.');
    else if ('access_key_1_last_rotated' in rows[0] || ('user' in rows[0] && 'password_last_changed' in rows[0])) {
      format = 'iam-credential-report';
      items = importIamReport(rows, notices);
      if (!items.length) errors.push('IAM credential report parsed, but no enabled passwords or active access keys were found.');
    } else {
      format = 'csv';
      rows.forEach((r, i) => {
        const { clean, stripped } = stripSecretFields(r);
        strippedSecretFields += stripped;
        const s = recordToMeta(clean, 'import:csv', notices);
        const errs = validateMeta(s);
        if (errs.length) { errors.push(`Row ${i + 1} (${s.name || 'unnamed'}): ${errs.join(' ')}`); return; }
        items.push(s);
      });
    }
  }
  // Cloud records still pass the same metadata validation (names etc.).
  if (format === 'aws-secrets-manager' || format === 'azure-key-vault' || format === 'iam-credential-report') {
    items = items.filter(s => {
      const errs = validateMeta(s);
      if (errs.length) { errors.push(`${s.name || 'unnamed'}: ${errs.join(' ')}`); return false; }
      return true;
    });
  }
  if (strippedSecretFields > 0)
    notices.push(`Stripped ${strippedSecretFields} secret-value field(s) from the import — values are never stored or exported. Rotate anything whose value was pasted around.`);
  return { items, errors, notices, strippedSecretFields, format };
}

// ---------- export / backup (round-trip safe, metadata fields only) ----------
export const csvCell = (v: string | number) => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // spreadsheet formula guard
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
/** Audit CSV of REAL inventory only — sample rows never appear in exports. */
export function auditCsv(list: SecretMeta[], p: Policies, today: Date): string {
  const head = ['name', 'system', 'owner', 'environment', 'kind', 'created_at', 'last_rotated_at', 'policy_days', 'policy_source', 'due_date', 'status', 'days_left', 'dependents', 'criticality', 'rotation_enabled', 'exception_expires_at', 'exception_approved_by', 'exception_reason', 'provenance', 'imported_at'];
  const lines = realItems(list).map(s => { const a = assess(s, p, today);
    return [s.name, s.system, s.owner, s.environment, s.kind, s.createdAt, s.lastRotatedAt || 'never',
      a.policyDays ?? 'unknown', a.policySource, a.dueDate ?? 'unknown', a.status, a.daysLeft ?? 'unknown',
      s.dependents.join('; '), s.criticality, s.rotationEnabled === null ? 'unknown' : String(s.rotationEnabled),
      s.exception?.expiresAt ?? '', s.exception?.approvedBy ?? '', s.exception?.reason ?? '',
      s.source, s.importedAt].map(csvCell).join(','); });
  return [head.join(','), ...lines].join('\n');
}
const EXPORT_FIELDS: (keyof SecretMeta)[] = ['id', 'name', 'system', 'owner', 'environment', 'kind',
  'createdAt', 'lastRotatedAt', 'policyDaysOverride', 'dependents', 'criticality', 'exception',
  'evidenceUrl', 'notes', 'sample', 'source', 'importedAt', 'rotationEnabled'];
export function exportBackup(items: SecretMeta[], policies: Policies, audit: AuditEvent[]): string {
  const cleanItems = items.map(s => Object.fromEntries(
    EXPORT_FIELDS.filter(f => s[f] !== undefined).map(f => [f, s[f]])));
  return JSON.stringify({ app: 'rotatewise', version: VERSION, exportedAt: new Date().toISOString(),
    items: cleanItems, policies, audit }, null, 2);
}
export interface BackupRestore { items: SecretMeta[]; policies: Policies | null; audit: AuditEvent[]; errors: string[]; strippedSecretFields: number; }
export function parseBackup(text: string): BackupRestore | null {
  let j: any;
  try { j = JSON.parse(text.trim()); } catch { return null; }
  if (!j || typeof j !== 'object' || !Array.isArray(j.items)) return null;
  if (j.app !== 'rotatewise' && !('policies' in j) && !('audit' in j)) return null;
  const r = importInventory(text);
  const policies = j.policies && typeof j.policies === 'object'
    ? { ...DEFAULT_POLICIES, ...Object.fromEntries(Object.entries(j.policies)
        .filter(([k, v]) => k in DEFAULT_POLICIES && Number.isFinite(Number(v)) && Number(v) > 0)
        .map(([k, v]) => [k, Number(v)])) } : null;
  const audit = Array.isArray(j.audit)
    ? j.audit.filter((e: any) => e && typeof e.action === 'string')
        .map((e: any) => ({ at: String(e.at ?? ''), action: String(e.action),
          secretName: String(e.secretName ?? ''), detail: String(e.detail ?? '') }))
    : [];
  return { items: r.items, policies, audit, errors: r.errors, strippedSecretFields: r.strippedSecretFields };
}
/** Normalize a record loaded from local storage (pre-0.2.0 shapes included):
 * unknown environments stay unknown, provenance gets a honest default. */
export function normalizeStored(raw: any): SecretMeta | null {
  if (!raw || typeof raw !== 'object' || !String(raw.name ?? '').trim()) return null;
  const { clean } = stripSecretFields(raw);
  const s = recordToMeta(clean, clean.sample ? 'sample' : 'manual (pre-0.2.0)', []);
  if (typeof clean.source === 'string' && clean.source) s.source = clean.source;
  return s;
}

export function sampleData(today = new Date()): SecretMeta[] {
  const t = localDay(today);
  const d = (offset: number) => iso(addDays(t, offset));
  const base = { policyDaysOverride: null, evidenceUrl: '', notes: '', sample: true,
    source: 'sample', importedAt: d(0), rotationEnabled: null } as const;
  return [
    { ...base, id: 's1', name: 'Payments API key (SAMPLE)', system: 'Stripe-like payments', owner: 'platform-team', environment: 'prod', kind: 'api-key', createdAt: d(-400), lastRotatedAt: d(-140), dependents: ['checkout-api', 'billing-worker', 'refunds-job'], criticality: 'critical', exception: null },
    { ...base, id: 's2', name: 'Legacy reporting DB password (SAMPLE)', system: 'PostgreSQL reporting', owner: 'data-team', environment: 'prod', kind: 'database', createdAt: d(-500), lastRotatedAt: d(-200), dependents: ['nightly-reports'], criticality: 'high', exception: { reason: 'Vendor freeze during migration', approvedBy: 'ciso-office', expiresAt: d(-10) } },
    { ...base, id: 's3', name: 'CI deploy token (SAMPLE)', system: 'GitHub Actions', owner: 'platform-team', environment: 'prod', kind: 'api-token', createdAt: d(-80), lastRotatedAt: d(-80), dependents: ['release-pipeline'], criticality: 'high', exception: null },
    { ...base, id: 's4', name: 'Staging webhook signing secret (SAMPLE)', system: 'Webhooks', owner: '', environment: 'staging', kind: 'other', createdAt: d(-30), lastRotatedAt: d(-30), dependents: [], criticality: 'low', exception: null },
    { ...base, id: 's5', name: 'TLS certificate — api.example.com (SAMPLE)', system: 'Load balancer', owner: 'infra', environment: 'prod', kind: 'certificate', createdAt: d(-60), lastRotatedAt: d(-60), dependents: ['api-gateway'], criticality: 'high', exception: null, policyDaysOverride: 365 },
  ];
}
