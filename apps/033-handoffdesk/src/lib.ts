// HandoffDesk core — on-call shift handoff that drops nothing. v0.2.0
// Advance standards: SAMPLE labelled + auto-purged on first real data and
// never counted in metrics/exports; unknown severity/status/owner/due stays
// unknown (never guessed, never scored as fine, never listed as due);
// urgency is NOT severity; links http/https only, credential URLs rejected.
export type Kind = 'incident' | 'alert' | 'watch' | 'silence' | 'change' | 'followup';
export type Severity = 'sev1' | 'sev2' | 'sev3' | 'sev4' | 'unknown';
export type Status = 'open' | 'acknowledged' | 'monitoring' | 'resolved' | 'unknown';
export interface Item {
  id: string; kind: Kind; title: string; severity: Severity; status: Status;
  startedAt: string | null; owner: string; nextAction: string;
  dueAt: string | null; expiresAt: string | null; service: string;
  link: string; notes: string; sample: boolean; source: string; updatedAt: string | null;
  impact?: string; mitigation?: string; escalation?: string; runbook?: string;
  nextUpdateAt?: string | null; scheduledAt?: string | null; snoozedUntil?: string | null;
  resolvedAt?: string | null; carriedCount?: number; firstCarriedAt?: string | null;
  presentFields?: string[];
}
export interface Rotation { id: string; person: string; startsAt: string; endsAt: string; sample: boolean; source: string; role?: 'primary' | 'secondary' }
export interface Handoff {
  id: string; from: string; to: string; createdAt: string; acceptedAt: string | null;
  note: string; itemIds: string[]; sample: boolean;
  status?: 'pending' | 'accepted' | 'declined'; decidedAt?: string | null;
  overrideReason?: string; snapshot?: Item[]; criticalGaps?: number;
}
export interface Narrative { summary: string; customerImpact: string; risks: string; asks: string }
export interface State { items: Item[]; rotation: Rotation[]; handoffs: Handoff[]; narrative?: Narrative }
export interface Flag { itemId: string; level: 'critical' | 'warning' | 'info'; reason: string }
export const KINDS: Kind[] = ['incident', 'alert', 'watch', 'silence', 'change', 'followup'];
const H = 3600_000, D = 24 * H;
export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
export const isOpen = (i: Item) => i.status !== 'resolved';
export const emptyNarrative = (): Narrative => ({ summary: '', customerImpact: '', risks: '', asks: '' });

// ---- dates: ISO offsets near midnight, epoch s/ms, Slack ts -------------
const daysInMonth = (y: number, m: number) => [31, (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
export const parseDate = (v: unknown): string | null => {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number' || (typeof v === 'string' && /^\d{10}(\.\d{1,6})?$/.test(v.trim()) || typeof v === 'string' && /^\d{13}$/.test(v.trim()))) {
    const n = typeof v === 'number' ? v : Number(v);
    if (!Number.isFinite(n) || n <= 0) return null;
    const ms = n > 1e12 ? n : n * 1000; // epoch ms vs epoch s / Slack ts
    if (ms < Date.UTC(2000, 0, 1) || ms > Date.UTC(2100, 0, 1)) return null;
    return new Date(ms).toISOString();
  }
  if (typeof v !== 'string') return null;
  let s = v.trim(); if (!s) return null;
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?\s*(Z|[+-]\d{2}:?\d{2})?)?$/i);
  if (m) {
    const [y, mo, d] = [+m[1], +m[2], +m[3]];
    if (mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo)) return null; // 2027-02-31 rejected
    const hh = +(m[4] ?? 0), mi = +(m[5] ?? 0), ss = +(m[6] ?? 0);
    if (hh > 23 || mi > 59 || ss > 59) return null;
    // Validate calendar parts directly, NOT via UTC parts: 2027-01-01T00:30+05:30
    // is Dec 31 in UTC but a perfectly valid local date.
    let offsetMin = 0; const off = m[8];
    if (off && off.toUpperCase() !== 'Z') {
      const om = off.match(/^([+-])(\d{2}):?(\d{2})$/); if (!om) return null;
      offsetMin = (om[1] === '-' ? -1 : 1) * (+om[2] * 60 + +om[3]);
      if (Math.abs(offsetMin) > 14 * 60) return null;
    }
    const frac = m[7] ? Math.round(Number('0.' + m[7]) * 1000) : 0;
    return new Date(Date.UTC(y, mo - 1, d, hh, mi, ss, frac) - offsetMin * 60000).toISOString();
  }
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};
export const safeUrl = (v: unknown): string => {
  if (typeof v !== 'string') return '';
  try { const u = new URL(v.trim()); return (u.protocol === 'http:' || u.protocol === 'https:') && !u.username && !u.password ? u.toString() : ''; }
  catch { return ''; }
};
export const escMd = (s: string) => s.replace(/([\\`*_{}[\]()#+\-.!|<>])/g, '\\$1').replace(/\n+/g, ' ');
const SECRET_RE = /(sk-[A-Za-z0-9_-]{8,}|sk_live_[A-Za-z0-9]{8,}|ghp_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}|AKIA[0-9A-Z]{12,}|xox[baprs]-[A-Za-z0-9-]{8,}|Bearer\s+[A-Za-z0-9._-]{8,})/g;
export const redact = (s: string) => s.replace(SECRET_RE, '[redacted]');
export const contentHash = (s: string): string => {
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) { h1 = Math.imul(h1 ^ s.charCodeAt(i), 0x01000193) >>> 0; h2 = Math.imul(h2 ^ s.charCodeAt(s.length - 1 - i), 0x85ebca6b) >>> 0; }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
};
export const contentKey = (i: Pick<Item, 'title' | 'kind' | 'startedAt' | 'service'>) =>
  `${i.title.trim().toLowerCase().replace(/\s+/g, ' ')}|${i.kind}|${i.startedAt ?? ''}|${i.service.trim().toLowerCase()}`;

// ---- value extraction (nested PagerDuty / Opsgenie / incident.io) -------
export const valStr = (v: unknown): string => {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return v.map(valStr).filter(Boolean).join(', ');
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    for (const k of ['name', 'summary', 'title', 'label', 'value', 'email', 'display_name', 'username', 'id'])
      if (o[k] !== undefined && valStr(o[k])) return valStr(o[k]);
    return '';
  }
  return '';
};
const normSev = (v: unknown): Severity => {
  const s = valStr(v).toLowerCase().replace(/[^a-z0-9]/g, '');
  if (['sev1', 'p1', 'critical', '1', 'sev0', 'p0'].includes(s)) return 'sev1';
  if (['sev2', 'p2', '2', 'major', 'high'].includes(s)) return 'sev2';
  if (['sev3', 'p3', '3', 'minor', 'medium', 'moderate'].includes(s)) return 'sev3';
  if (['sev4', 'p4', 'p5', '4', '5', 'low', 'info', 'none'].includes(s)) return 'sev4';
  return 'unknown';
};
const TERMINAL = ['resolved', 'closed', 'done', 'fixed', 'ok', 'cancelled', 'canceled', 'declined', 'merged', 'retracted', 'suppressed', 'completed', 'complete', 'falsepositive', 'duplicate', 'postmortem', 'archived'];
const normStatus = (v: unknown): Status => {
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    // Prefer the specific name (Investigating) over the coarse category (live);
    // fall back to category for custom names, terminal category always wins.
    const byName = normStatus(o.name);
    const byCat = normStatus(o.category);
    if (byCat === 'resolved') return 'resolved';
    return byName !== 'unknown' ? byName : byCat;
  }
  const s = valStr(v).toLowerCase().replace(/[^a-z]/g, '');
  if (TERMINAL.includes(s)) return 'resolved';
  if (['open', 'triggered', 'firing', 'active', 'new', 'live', 'detected', 'unacknowledged'].includes(s)) return 'open';
  if (['acknowledged', 'ack', 'acked', 'investigating', 'identified', 'inprogress', 'working', 'snoozed'].includes(s)) return 'acknowledged';
  if (['monitoring', 'watching', 'mitigated'].includes(s)) return 'monitoring';
  return 'unknown';
};
const normKind = (v: unknown, fallback: Kind = 'incident'): Kind => {
  const s = valStr(v).toLowerCase();
  if (/silence|mute|snooze/.test(s)) return 'silence';
  if (/deploy|change|release|maintenance/.test(s)) return 'change';
  if (/follow|todo|task|action/.test(s)) return 'followup';
  if (/watch|monitor/.test(s)) return 'watch';
  if (/alert/.test(s)) return 'alert';
  if (/incident/.test(s)) return 'incident';
  return fallback;
};
const ALIAS: Record<string, string[]> = {
  id: ['id', 'incident_id', 'incidentid', 'incident_key', 'key', 'number', 'alert_id', 'alias', 'reference'],
  kind: ['kind', 'type', 'category', 'record_type'],
  title: ['title', 'name', 'summary', 'incident', 'alert', 'message', 'description'],
  severity: ['severity', 'priority', 'sev'],
  status: ['status', 'state', 'phase'],
  startedAt: ['startedat', 'started_at', 'created_at', 'createdat', 'start', 'opened_at', 'timestamp', 'time', 'ts', 'detected_at'],
  owner: ['owner', 'assignee', 'assigned_to', 'assignedto', 'oncall', 'responder', 'incident_lead', 'lead'],
  nextAction: ['nextaction', 'next_action', 'next_step', 'nextstep', 'action'],
  dueAt: ['dueat', 'due_at', 'due', 'deadline', 'follow_up_at'],
  expiresAt: ['expiresat', 'expires_at', 'expiry', 'silence_until', 'mute_until', 'ends_at'],
  snoozedUntil: ['snoozeduntil', 'snoozed_until', 'snooze_until'],
  scheduledAt: ['scheduledat', 'scheduled_at', 'scheduled_for', 'starts_at', 'window_start'],
  nextUpdateAt: ['nextupdateat', 'next_update_at', 'next_update'],
  resolvedAt: ['resolvedat', 'resolved_at', 'closed_at', 'ended_at'],
  updatedAt: ['updatedat', 'updated_at', 'last_status_change_at', 'modified_at', 'last_updated_at'],
  service: ['service', 'service_name', 'component', 'system', 'team'],
  link: ['link', 'url', 'html_url', 'incident_url', 'permalink'],
  notes: ['notes', 'note', 'details', 'context'],
  impact: ['impact', 'customer_impact'],
  mitigation: ['mitigation', 'workaround'],
  escalation: ['escalation', 'escalate_to', 'escalation_policy'],
  runbook: ['runbook', 'runbook_url', 'playbook'],
};
const normKey = (k: string) => k.toLowerCase().replace(/[^a-z0-9]/g, '');
const isBlank = (v: unknown) => v === null || v === undefined || (typeof v === 'string' && !v.trim()) || (Array.isArray(v) && !v.length) || (typeof v === 'object' && !Array.isArray(v) && !valStr(v));
// Blank alias never shadows a populated one; spaced headers ("Assigned To") match.
const pick = (row: Record<string, unknown>, field: string): unknown => {
  const byNorm = new Map(Object.keys(row).map(k => [normKey(k), k]));
  for (const a of ALIAS[field] ?? [field]) {
    const k = byNorm.get(normKey(a));
    if (k !== undefined && !isBlank(row[k])) return row[k];
  }
  return undefined;
};
const hasField = (row: Record<string, unknown>, field: string) => pick(row, field) !== undefined;

export function rowToItem(rawRow: Record<string, unknown>, source: string): Item | null {
  const row: Record<string, unknown> = { ...rawRow };
  // Nested shapes -> flat fields (never "[object Object]")
  const assignments = row.assignments as Record<string, unknown>[] | undefined;
  if (Array.isArray(assignments) && assignments[0]) row.owner = row.owner ?? assignments[0].assignee ?? assignments[0];
  const responders = row.responders as unknown[] | undefined;
  if (Array.isArray(responders) && responders.length) row.owner = row.owner ?? responders.map(valStr).filter(Boolean).join(', ');
  if (row.incident_lead) row.owner = row.owner ?? row.incident_lead;
  const title = redact(valStr(pick(row, 'title'))).slice(0, 300);
  if (!title) return null;
  const isOpsgenie = responders !== undefined || row.snoozedUntil !== undefined || row.alias !== undefined;
  const kind = normKind(pick(row, 'kind'), isOpsgenie ? 'alert' : 'incident');
  let status = normStatus(pick(row, 'status'));
  if (status !== 'resolved' && (row.acknowledged === true || row.is_acknowledged === true)) status = 'acknowledged';
  const snoozedUntil = parseDate(pick(row, 'snoozedUntil'));
  if (status === 'unknown' && snoozedUntil) status = 'acknowledged';
  const startedAt = parseDate(pick(row, 'startedAt'));
  const service = valStr(pick(row, 'service')).slice(0, 120);
  const rawId = valStr(pick(row, 'id')).trim();
  const present: string[] = [];
  const mark = (f: string, cond: boolean) => { if (cond) present.push(f); };
  mark('title', true); mark('kind', hasField(row, 'kind') || isOpsgenie);
  mark('severity', hasField(row, 'severity')); mark('status', hasField(row, 'status') || row.acknowledged !== undefined);
  for (const f of ['startedAt', 'owner', 'nextAction', 'dueAt', 'expiresAt', 'snoozedUntil', 'scheduledAt', 'nextUpdateAt', 'resolvedAt', 'service', 'link', 'notes', 'impact', 'mitigation', 'escalation', 'runbook'])
    mark(f, hasField(row, f));
  return {
    id: rawId || `hash:${contentHash(contentKey({ title, kind, startedAt, service }))}`,
    kind, title,
    // urgency deliberately NOT consulted: urgency != severity
    severity: normSev(pick(row, 'severity')), status,
    startedAt, owner: redact(valStr(pick(row, 'owner'))).slice(0, 120),
    nextAction: redact(valStr(pick(row, 'nextAction'))).slice(0, 500),
    dueAt: parseDate(pick(row, 'dueAt')),
    expiresAt: parseDate(pick(row, 'expiresAt')) ?? (kind === 'silence' ? snoozedUntil : null),
    snoozedUntil, scheduledAt: parseDate(pick(row, 'scheduledAt')),
    nextUpdateAt: parseDate(pick(row, 'nextUpdateAt')),
    resolvedAt: parseDate(pick(row, 'resolvedAt')) ?? (status === 'resolved' ? parseDate(pick(row, 'updatedAt')) : null),
    service, link: safeUrl(valStr(pick(row, 'link'))),
    notes: redact(valStr(pick(row, 'notes'))).slice(0, 1000),
    impact: redact(valStr(pick(row, 'impact'))).slice(0, 500),
    mitigation: redact(valStr(pick(row, 'mitigation'))).slice(0, 500),
    escalation: redact(valStr(pick(row, 'escalation'))).slice(0, 200),
    runbook: safeUrl(valStr(pick(row, 'runbook'))) || redact(valStr(pick(row, 'runbook'))).slice(0, 300),
    sample: false, source, updatedAt: parseDate(pick(row, 'updatedAt')),
    carriedCount: 0, firstCarriedAt: null, presentFields: present,
  };
}

// ---- import parsing: CSV/TSV, JSON envelopes, NDJSON, BOM ----------------
export function parseCsv(text: string, delimiter = ','): Record<string, string>[] {
  const rows: string[][] = []; let cur = [''], inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) { if (c === '"') { if (text[i + 1] === '"') { cur[cur.length - 1] += '"'; i++; } else inQ = false; } else cur[cur.length - 1] += c; }
    else if (c === '"') inQ = true;
    else if (c === delimiter) cur.push('');
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; rows.push(cur); cur = ['']; }
    else cur[cur.length - 1] += c;
  }
  if (cur.length > 1 || cur[0]) rows.push(cur);
  const clean = rows.filter(r => r.some(c => c.trim()));
  if (clean.length < 2) return [];
  const head = clean[0].map(h => h.trim());
  return clean.slice(1).map(r => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));
}
const unwrapRows = (data: unknown): unknown[] | null => {
  if (Array.isArray(data)) return data;
  if (data && typeof data === 'object') {
    const o = data as Record<string, unknown>;
    for (const k of ['items', 'incidents', 'alerts', 'results', 'data'])
      if (Array.isArray(o[k])) return o[k] as unknown[];
    for (const k of ['incident', 'alert', 'item', 'data', 'result'])
      if (o[k] && typeof o[k] === 'object' && !Array.isArray(o[k])) return [o[k]];
    if (o.title || o.name || o.summary || o.message) return [o];
  }
  return null;
};
export interface ImportResult { items: Item[]; skipped: number; source: string }
export function parseImport(text: string): ImportResult {
  const t = text.replace(/^\uFEFF/, '').trim();
  if (!t) return { items: [], skipped: 0, source: 'import' };
  let rows: unknown[] = []; let source = 'CSV import';
  const lines = t.split(/\r?\n/).filter(l => l.trim());
  const isNdjson = lines.length > 1 && lines.every(l => l.trim().startsWith('{'));
  if (isNdjson) {
    source = 'NDJSON import';
    let bad = 0;
    for (const l of lines) { try { rows.push(JSON.parse(l)); } catch { bad++; } }
    const items: Item[] = []; let skipped = bad;
    for (const r of rows) { const it = r && typeof r === 'object' ? rowToItem(r as Record<string, unknown>, source) : null; if (it) items.push(it); else skipped++; }
    return { items, skipped, source };
  }
  if (t.startsWith('{') || t.startsWith('[')) {
    const arr = unwrapRows(JSON.parse(t)); source = 'JSON import';
    if (!arr) throw new Error('JSON must be an array, an envelope {items/incidents/alerts/data}, or a single {incident:{…}}');
    rows = arr;
  } else {
    const firstLine = lines[0] ?? '';
    const delim = firstLine.includes('\t') ? '\t' : firstLine.split(';').length > firstLine.split(',').length ? ';' : ',';
    source = delim === '\t' ? 'TSV import' : 'CSV import';
    rows = parseCsv(t, delim);
  }
  const items: Item[] = []; let skipped = 0;
  for (const r of rows) {
    const it = r && typeof r === 'object' ? rowToItem(r as Record<string, unknown>, source) : null;
    if (it) items.push(it); else skipped++;
  }
  return { items, skipped, source };
}

// ---- merge: dedupe, partial preserve, updated_at honoured ----------------
export interface MergeChange { id: string; title: string; action: 'added' | 'updated' | 'unchanged' | 'stale'; fields: string[] }
export interface MergeResult { items: Item[]; added: number; updated: number; unchanged: number; stale: number; changes: MergeChange[] }
const MERGE_FIELDS = ['title', 'kind', 'severity', 'status', 'startedAt', 'owner', 'nextAction', 'dueAt', 'expiresAt', 'snoozedUntil', 'scheduledAt', 'nextUpdateAt', 'resolvedAt', 'service', 'link', 'notes', 'impact', 'mitigation', 'escalation', 'runbook'] as const;
export const dedupeKey = (i: Item) => `id:${i.id}`;
export function mergeItems(existing: Item[], incoming: Item[], now = Date.now()): MergeResult {
  const real = existing.filter(i => !i.sample);
  const byId = new Map(real.map(i => [i.id, i]));
  const byContent = new Map(real.map(i => [contentKey(i), i]));
  let added = 0, updated = 0, unchanged = 0, stale = 0;
  const changes: MergeChange[] = [];
  for (const inc of incoming) {
    const local = byId.get(inc.id) ?? byContent.get(contentKey(inc));
    if (!local) {
      const item = { ...inc, updatedAt: inc.updatedAt ?? new Date(now).toISOString() };
      byId.set(item.id, item); byContent.set(contentKey(item), item);
      added++; changes.push({ id: item.id, title: item.title, action: 'added', fields: [] });
      continue;
    }
    const incT = inc.updatedAt ? Date.parse(inc.updatedAt) : null;
    const locT = local.updatedAt ? Date.parse(local.updatedAt) : null;
    // Older export never overwrites / reopens
    if (incT !== null && locT !== null && incT < locT) { stale++; changes.push({ id: local.id, title: local.title, action: 'stale', fields: [] }); continue; }
    if (local.status === 'resolved' && inc.status !== 'resolved' && !(incT !== null && locT !== null && incT > locT)) {
      stale++; changes.push({ id: local.id, title: local.title, action: 'stale', fields: ['status (kept resolved)'] }); continue;
    }
    const present = inc.presentFields ?? [...MERGE_FIELDS];
    const next: Item = { ...local }; const changed: string[] = [];
    for (const f of MERGE_FIELDS) {
      if (!present.includes(f)) continue;
      const v = inc[f];
      if (v === '' || v === null || v === undefined) continue; // blank never wipes local
      if ((f === 'severity' || f === 'status') && v === 'unknown' && local[f] !== 'unknown') continue;
      if (next[f] !== v) { (next as unknown as Record<string, unknown>)[f] = v; changed.push(f); }
    }
    if (!changed.length) { unchanged++; changes.push({ id: local.id, title: local.title, action: 'unchanged', fields: [] }); continue; }
    next.updatedAt = inc.updatedAt ?? new Date(now).toISOString();
    next.source = inc.source;
    if (next.status === 'resolved' && !next.resolvedAt) next.resolvedAt = next.updatedAt;
    if (next.status !== 'resolved') next.resolvedAt = null;
    byId.set(local.id, next); byContent.set(contentKey(next), next);
    updated++; changes.push({ id: local.id, title: next.title, action: 'updated', fields: changed });
  }
  return { items: [...byId.values()], added, updated, unchanged, stale, changes };
}
export function previewImport(state: State, text: string, now = Date.now()) {
  const r = parseImport(text);
  const merged = mergeItems(state.items, r.items, now);
  return { ...r, merged };
}

// ---- completeness + draft -------------------------------------------------
export function completeness(items: Item[], now = Date.now()): Flag[] {
  const flags: Flag[] = [];
  for (const i of items.filter(x => !x.sample && isOpen(x))) {
    const hot = i.severity === 'sev1' || i.severity === 'sev2';
    const low = i.severity === 'sev3' || i.severity === 'sev4';
    if (hot && !i.nextAction) flags.push({ itemId: i.id, level: 'critical', reason: `${i.severity.toUpperCase()} open with no next action` });
    if (hot && !i.owner) flags.push({ itemId: i.id, level: 'critical', reason: `${i.severity.toUpperCase()} open with no owner` });
    if (low && !i.nextAction) flags.push({ itemId: i.id, level: 'warning', reason: `${i.severity.toUpperCase()} open with no next action` });
    if (low && !i.owner) flags.push({ itemId: i.id, level: 'warning', reason: `${i.severity.toUpperCase()} open with no owner` });
    if (hot && (i.kind === 'incident' || i.kind === 'alert')) {
      if (!i.impact) flags.push({ itemId: i.id, level: 'warning', reason: `${i.severity.toUpperCase()} with no customer impact recorded` });
      if (!i.mitigation) flags.push({ itemId: i.id, level: 'warning', reason: `${i.severity.toUpperCase()} with no mitigation/workaround recorded` });
      if (!i.escalation) flags.push({ itemId: i.id, level: 'warning', reason: `${i.severity.toUpperCase()} with no escalation path` });
      if (!i.runbook) flags.push({ itemId: i.id, level: 'info', reason: `${i.severity.toUpperCase()} with no runbook linked` });
      if (!i.nextUpdateAt) flags.push({ itemId: i.id, level: 'warning', reason: `${i.severity.toUpperCase()} with no next-update time promised` });
      else if (Date.parse(i.nextUpdateAt) < now) flags.push({ itemId: i.id, level: 'critical', reason: 'Promised next update is overdue' });
    }
    if (i.severity === 'unknown') flags.push({ itemId: i.id, level: 'warning', reason: 'Severity unknown — cannot rank for handoff (urgency is not severity)' });
    if (i.status === 'unknown') flags.push({ itemId: i.id, level: 'warning', reason: 'Status unknown — confirm before handoff' });
    if (i.startedAt && now - Date.parse(i.startedAt) > 7 * D) flags.push({ itemId: i.id, level: 'warning', reason: 'Stale: open more than 7 days' });
    if (i.startedAt && Date.parse(i.startedAt) > now && i.kind !== 'change') flags.push({ itemId: i.id, level: 'warning', reason: 'Start time is in the future — check clock/timezone' });
    if ((i.carriedCount ?? 0) >= 2) flags.push({ itemId: i.id, level: 'warning', reason: `Carried across ${i.carriedCount} handoffs without closing` });
    const silenceUntil = i.kind === 'silence' ? i.expiresAt : i.snoozedUntil;
    if (i.kind === 'silence' || i.snoozedUntil) {
      const label = i.kind === 'silence' ? 'Silence' : 'Snooze';
      if (!silenceUntil) flags.push({ itemId: i.id, level: 'warning', reason: `${label} with unknown expiry — unknown, not "still muted"` });
      else {
        const left = Date.parse(silenceUntil) - now;
        if (left < 0) flags.push({ itemId: i.id, level: 'critical', reason: `${label} already expired — alerts are live again` });
        else if (left < 24 * H) flags.push({ itemId: i.id, level: 'warning', reason: `${label} expires in ${Math.max(1, Math.round(left / H))}h` });
      }
    }
    if (i.kind === 'followup' && !i.dueAt) flags.push({ itemId: i.id, level: 'info', reason: 'Follow-up with unknown due date — not counted as due' });
    if (i.dueAt) {
      const left = Date.parse(i.dueAt) - now;
      if (left < 0) flags.push({ itemId: i.id, level: 'critical', reason: 'Follow-up overdue' });
      else if (left < 24 * H) flags.push({ itemId: i.id, level: 'info', reason: 'Follow-up due within 24h' });
    }
    if (i.kind === 'change' && i.scheduledAt) {
      const until = Date.parse(i.scheduledAt) - now;
      if (until >= 0 && until < 24 * H) flags.push({ itemId: i.id, level: 'info', reason: `Scheduled change starts in ${Math.max(1, Math.round(until / H))}h (in handoff window)` });
      if (until >= 0 && until < 24 * H && !i.owner) flags.push({ itemId: i.id, level: 'warning', reason: 'Scheduled change in window with no owner' });
    }
  }
  const rank = { critical: 0, warning: 1, info: 2 };
  return flags.sort((a, b) => rank[a.level] - rank[b.level]);
}
export interface Draft {
  unresolved: Item[]; expiringSilences: Item[]; expiredSilences: Item[]; unknownExpirySilences: Item[];
  followUpsDue: Item[]; followUpsUnknownDue: Item[]; riskyChanges: Item[]; scheduledChanges: Item[];
  watch: Item[]; resolvedDuringShift: Item[];
}
export function draft(items: Item[], now = Date.now(), since: number | null = null): Draft {
  const real = items.filter(i => !i.sample);
  const open = real.filter(isOpen);
  const sevRank = (s: Severity) => ({ sev1: 0, sev2: 1, unknown: 2, sev3: 3, sev4: 4 }[s]);
  const silenceUntil = (i: Item) => i.kind === 'silence' ? i.expiresAt : i.snoozedUntil;
  const silences = open.filter(i => i.kind === 'silence' || i.snoozedUntil);
  const sinceMs = since ?? now - 24 * H;
  return {
    unresolved: open.filter(i => i.kind === 'incident' || i.kind === 'alert').sort((a, b) => sevRank(a.severity) - sevRank(b.severity)),
    expiringSilences: silences.filter(i => { const u = silenceUntil(i); return u && Date.parse(u) - now >= 0 && Date.parse(u) - now < 24 * H; }),
    expiredSilences: silences.filter(i => { const u = silenceUntil(i); return u && Date.parse(u) < now; }),
    unknownExpirySilences: silences.filter(i => !silenceUntil(i)),
    followUpsDue: open.filter(i => i.kind === 'followup' && i.dueAt && Date.parse(i.dueAt) - now < 24 * H),
    followUpsUnknownDue: open.filter(i => i.kind === 'followup' && !i.dueAt),
    riskyChanges: open.filter(i => i.kind === 'change' && (i.severity === 'sev1' || i.severity === 'sev2' || i.severity === 'unknown' || (i.startedAt && now - Date.parse(i.startedAt) < 48 * H && Date.parse(i.startedAt) <= now))),
    scheduledChanges: open.filter(i => i.kind === 'change' && i.scheduledAt && Date.parse(i.scheduledAt) - now >= 0 && Date.parse(i.scheduledAt) - now < 24 * H),
    watch: open.filter(i => i.kind === 'watch'),
    resolvedDuringShift: real.filter(i => i.status === 'resolved' && ((i.resolvedAt && Date.parse(i.resolvedAt) >= sinceMs) || (!i.resolvedAt && i.updatedAt && Date.parse(i.updatedAt) >= sinceMs))),
  };
}
export function metrics(items: Item[], now = Date.now()) {
  const real = items.filter(i => !i.sample);
  if (!real.length) return null;
  const open = real.filter(isOpen);
  const flags = completeness(real, now);
  return {
    total: real.length, open: open.length,
    sev1Open: open.filter(i => i.severity === 'sev1').length,
    unknownSeverity: open.filter(i => i.severity === 'unknown').length,
    carried: open.filter(i => (i.carriedCount ?? 0) > 0).length,
    flags: flags.length, criticalFlags: flags.filter(f => f.level === 'critical').length,
  };
}
export const ageLabel = (i: Item, now = Date.now()): string => {
  if (!i.startedAt) return 'age unknown';
  const ms = now - Date.parse(i.startedAt);
  if (ms < 0) return 'starts in future';
  const h = Math.floor(ms / H);
  return h < 48 ? `${h}h old` : `${Math.floor(h / 24)}d old`;
};
export function filterItems(items: Item[], q: string, kind: string, status: string, severity: string): Item[] {
  const needle = q.trim().toLowerCase();
  return items.filter(i =>
    (!kind || i.kind === kind) && (!status || (status === 'open-all' ? isOpen(i) : i.status === status)) &&
    (!severity || i.severity === severity) &&
    (!needle || [i.title, i.owner, i.service, i.notes, i.nextAction].join(' ').toLowerCase().includes(needle)));
}
export type QuickAction = 'ack' | 'resolve' | 'reopen' | 'snooze4h' | 'snooze24h';
export function applyQuickAction(i: Item, action: QuickAction, now = Date.now(), assignTo?: string): Item {
  const iso = new Date(now).toISOString();
  const base = { ...i, sample: false, updatedAt: iso, ...(assignTo?.trim() ? { owner: assignTo.trim() } : {}) };
  switch (action) {
    case 'ack': return { ...base, status: 'acknowledged' };
    case 'resolve': return { ...base, status: 'resolved', resolvedAt: iso, snoozedUntil: null };
    case 'reopen': return { ...base, status: 'open', resolvedAt: null };
    case 'snooze4h': return { ...base, status: 'acknowledged', snoozedUntil: new Date(now + 4 * H).toISOString() };
    case 'snooze24h': return { ...base, status: 'acknowledged', snoozedUntil: new Date(now + 24 * H).toISOString() };
  }
}

// ---- sign-off: immutable snapshot, pending/accepted/declined -------------
export function createHandoff(state: State, from: string, to: string, note = '', overrideReason = '', now = Date.now()): Handoff {
  const f = from.trim(), t = to.trim();
  if (!f || !t) throw new Error('Sign-off needs both names.');
  if (f.toLowerCase() === t.toLowerCase()) throw new Error('From and To must be different people.');
  const real = state.items.filter(i => !i.sample);
  if (!real.length) throw new Error('No real items yet — clear the SAMPLE shift and add/import real data before sign-off.');
  const critical = completeness(real, now).filter(x => x.level === 'critical').length;
  if (critical > 0 && !overrideReason.trim())
    throw new Error(`${critical} critical gap(s) open — fix them or record an override reason to hand off anyway.`);
  const open = real.filter(isOpen);
  return {
    id: uid(), from: f, to: t, createdAt: new Date(now).toISOString(), acceptedAt: null,
    note: redact(note.trim()).slice(0, 1000), itemIds: open.map(i => i.id), sample: false,
    status: 'pending', decidedAt: null, overrideReason: redact(overrideReason.trim()).slice(0, 500),
    snapshot: JSON.parse(JSON.stringify(open)) as Item[], criticalGaps: critical,
  };
}
export function decideHandoff(state: State, id: string, decision: 'accepted' | 'declined', now = Date.now()): State {
  const h = state.handoffs.find(x => x.id === id);
  if (!h) throw new Error('Handoff not found.');
  if ((h.status ?? (h.acceptedAt ? 'accepted' : 'pending')) !== 'pending') throw new Error('Handoff already decided — snapshots are immutable.');
  const iso = new Date(now).toISOString();
  const handoffs = state.handoffs.map(x => x.id === id
    ? { ...x, status: decision, decidedAt: iso, acceptedAt: decision === 'accepted' ? iso : null } : x);
  let items = state.items;
  if (decision === 'accepted') {
    const carried = new Set(h.itemIds);
    items = items.map(i => carried.has(i.id) && isOpen(i) && !i.sample
      ? { ...i, carriedCount: (i.carriedCount ?? 0) + 1, firstCarriedAt: i.firstCarriedAt ?? iso, owner: i.owner || h.to }
      : i);
  }
  return { ...state, handoffs, items };
}

// ---- rotation: warnings, .ics export (folded, no sample) + import --------
export function rotationStatus(rotation: Rotation[], now = Date.now()) {
  const real = rotation.filter(r => !r.sample).sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  const primary = real.filter(r => (r.role ?? 'primary') === 'primary');
  const current = primary.find(r => Date.parse(r.startsAt) <= now && now < Date.parse(r.endsAt)) ?? null;
  const secondary = real.find(r => r.role === 'secondary' && Date.parse(r.startsAt) <= now && now < Date.parse(r.endsAt)) ?? null;
  const next = primary.find(r => Date.parse(r.startsAt) > now) ?? null;
  return { current, secondary, next, countdownMs: current ? Date.parse(current.endsAt) - now : next ? Date.parse(next.startsAt) - now : null };
}
export function rotationWarnings(rotation: Rotation[], now = Date.now()): string[] {
  const real = rotation.filter(r => !r.sample);
  const warnings: string[] = [];
  for (const r of real) if (Date.parse(r.endsAt) <= Date.parse(r.startsAt)) warnings.push(`Invalid shift for ${r.person}: ends before it starts`);
  const primary = real.filter(r => (r.role ?? 'primary') === 'primary').sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  for (let i = 1; i < primary.length; i++) {
    const prevEnd = Date.parse(primary[i - 1].endsAt), start = Date.parse(primary[i].startsAt);
    if (start < prevEnd) warnings.push(`Primary overlap: ${primary[i - 1].person} and ${primary[i].person} both on call`);
    else if (start > prevEnd && prevEnd > now - 24 * H) warnings.push(`Coverage gap of ${Math.round((start - prevEnd) / H)}h between ${primary[i - 1].person} and ${primary[i].person}`);
  }
  const st = rotationStatus(real, now);
  if (st.current && !st.secondary) warnings.push('No secondary on call right now — single point of failure');
  if (!primary.length && real.length) warnings.push('No primary shifts scheduled');
  return warnings;
}
const icsEsc = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const icsDate = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
export const foldIcsLine = (line: string): string => {
  const enc = new TextEncoder(); const out: string[] = []; let cur = '';
  for (const ch of line) {
    if (enc.encode(cur + ch).length > 73 && cur) { out.push(cur); cur = ' ' + ch; } else cur += ch;
  }
  out.push(cur); return out.join('\r\n');
};
export function rotationIcs(rotation: Rotation[]): string {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//HandoffDesk//EN'];
  for (const r of rotation.filter(x => !x.sample)) { // sample shifts never exported
    lines.push('BEGIN:VEVENT', `UID:${r.id}@handoffdesk`, `DTSTAMP:${icsDate(new Date().toISOString())}`,
      `DTSTART:${icsDate(r.startsAt)}`, `DTEND:${icsDate(r.endsAt)}`,
      `SUMMARY:${icsEsc(`On-call${r.role === 'secondary' ? ' (secondary)' : ''}: ${r.person}`)}`,
      'BEGIN:VALARM', 'TRIGGER:-PT30M', 'ACTION:DISPLAY', 'END:VALARM', 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(foldIcsLine).join('\r\n') + '\r\n';
}
const parseIcsDate = (v: string): string | null => {
  const s = v.trim();
  let m = s.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z|[+-]\d{4})?$/);
  if (m) return parseDate(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}${m[7] ?? 'Z'}`);
  m = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (m) return parseDate(`${m[1]}-${m[2]}-${m[3]}`);
  return parseDate(s);
};
export function parseIcsRotation(text: string, maxEvents = 500): { rotation: Rotation[]; skipped: number } {
  if (text.length > 2_000_000) throw new Error('.ics too large (2 MB limit)');
  const unfolded = text.replace(/^\uFEFF/, '').replace(/\r?\n[ \t]/g, '');
  const blocks = unfolded.split(/BEGIN:VEVENT/i).slice(1);
  const rotation: Rotation[] = []; let skipped = 0;
  for (const block of blocks) {
    if (rotation.length >= maxEvents) { skipped++; continue; }
    const get = (name: string) => {
      const m = block.match(new RegExp(`^${name}(?:;[^:\\r\\n]*)?:([^\\r\\n]+)`, 'mi'));
      return m ? m[1].trim() : '';
    };
    const summary = get('SUMMARY').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\n/g, ' ');
    if (/\[SAMPLE\]/i.test(summary)) { skipped++; continue; }
    const person = summary.replace(/^on-?call(\s*\(secondary\))?\s*:\s*/i, '').trim().slice(0, 120);
    const start = parseIcsDate(get('DTSTART'));
    const end = parseIcsDate(get('DTEND')) ?? (start ? new Date(Date.parse(start) + 12 * H).toISOString() : null);
    if (!person || !start || !end || Date.parse(end) <= Date.parse(start)) { skipped++; continue; }
    const role = /secondary/i.test(summary) ? 'secondary' as const : 'primary' as const;
    const uidBase = get('UID') || `ics-${contentHash(person + start)}`;
    const dur = Date.parse(end) - Date.parse(start);
    const rrule = get('RRULE');
    const starts: number[] = [Date.parse(start)];
    if (rrule) {
      const parts = Object.fromEntries(rrule.split(';').map(p => p.split('=').map(x => x.trim().toUpperCase())));
      const freqMs = parts.FREQ === 'DAILY' ? D : parts.FREQ === 'WEEKLY' ? 7 * D : 0;
      if (freqMs) {
        const interval = Math.min(12, Math.max(1, parseInt(parts.INTERVAL || '1', 10) || 1));
        const count = Math.min(104, parseInt(parts.COUNT || '104', 10) || 104); // bounded
        const until = parts.UNTIL ? parseIcsDate(parts.UNTIL) : null;
        const horizon = Date.parse(start) + 366 * D;
        for (let n = 1; n < count; n++) {
          const t = Date.parse(start) + n * interval * freqMs;
          if (t > horizon || (until && t > Date.parse(until))) break;
          starts.push(t);
        }
      }
    }
    for (const t of starts) {
      if (rotation.length >= maxEvents) break;
      rotation.push({
        id: `ics:${uidBase}:${t}`, person, role,
        startsAt: new Date(t).toISOString(), endsAt: new Date(t + dur).toISOString(),
        sample: false, source: '.ics import',
      });
    }
  }
  return { rotation, skipped };
}
export function mergeRotation(existing: Rotation[], incoming: Rotation[]): { rotation: Rotation[]; added: number } {
  const real = existing.filter(r => !r.sample);
  const seen = new Set(real.map(r => `${r.person.toLowerCase()}|${r.startsAt}|${r.endsAt}|${r.role ?? 'primary'}`));
  const out = [...real]; let added = 0;
  for (const r of incoming) {
    const k = `${r.person.toLowerCase()}|${r.startsAt}|${r.endsAt}|${r.role ?? 'primary'}`;
    if (!seen.has(k)) { seen.add(k); out.push(r); added++; }
  }
  return { rotation: out.sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt)), added };
}

// ---- Statuspage public fetch ----------------------------------------------
export function validateStatuspageUrl(input: string): string {
  let u: URL;
  try { u = new URL(input.trim()); } catch { throw new Error('Not a valid URL'); }
  if (u.protocol !== 'https:') throw new Error('Statuspage URL must be https');
  if (u.username || u.password) throw new Error('Credential URLs are rejected');
  const host = u.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal') ||
    /^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host) || host.includes(':'))
    throw new Error('Private/local addresses are rejected');
  return `https://${host}/api/v2/summary.json`;
}
export interface StatuspageResult { ok: boolean; items: Item[]; checkedAt: string; error?: string; pageName?: string }
export async function fetchStatuspage(input: string, fetchFn: typeof fetch = fetch, now = Date.now()): Promise<StatuspageResult> {
  const checkedAt = new Date(now).toISOString();
  let url: string;
  try { url = validateStatuspageUrl(input); } catch (e) { return { ok: false, items: [], checkedAt, error: (e as Error).message }; }
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10000);
    const res = await fetchFn(url, { signal: ctrl.signal, headers: { accept: 'application/json' } });
    clearTimeout(timer);
    if (!res.ok) return { ok: false, items: [], checkedAt, error: `HTTP ${res.status} — status unknown, nothing imported` };
    const data = await res.json() as Record<string, unknown>;
    const host = new URL(url).hostname;
    const source = `Statuspage ${host} checked ${checkedAt}`;
    const items: Item[] = [];
    const pageName = valStr((data.page as Record<string, unknown>)?.name) || host;
    for (const c of (Array.isArray(data.components) ? data.components : []) as Record<string, unknown>[]) {
      if (c.status === 'operational') continue;
      const it = rowToItem({ id: `statuspage:component:${c.id}`, title: `${valStr(c.name)}: ${valStr(c.status).replace(/_/g, ' ')}`, kind: 'watch', severity: c.status === 'major_outage' ? 'sev2' : 'sev3', status: 'monitoring', service: pageName }, source);
      if (it) items.push(it);
    }
    for (const inc of (Array.isArray(data.incidents) ? data.incidents : []) as Record<string, unknown>[]) {
      const it = rowToItem({
        id: `statuspage:incident:${inc.id}`, title: inc.name, kind: 'incident',
        severity: inc.impact, status: inc.status, created_at: inc.created_at, updated_at: inc.updated_at,
        resolved_at: inc.resolved_at, link: inc.shortlink, service: pageName,
        notes: valStr(((inc.incident_updates as Record<string, unknown>[])?.[0])?.body),
      }, source);
      if (it) items.push(it);
    }
    for (const mnt of (Array.isArray(data.scheduled_maintenances) ? data.scheduled_maintenances : []) as Record<string, unknown>[]) {
      const it = rowToItem({
        id: `statuspage:maintenance:${mnt.id}`, title: mnt.name, kind: 'change', severity: mnt.impact,
        status: mnt.status, scheduled_for: mnt.scheduled_for, created_at: mnt.created_at, updated_at: mnt.updated_at,
        link: mnt.shortlink, service: pageName,
      }, source);
      if (it) items.push(it);
    }
    return { ok: true, items, checkedAt, pageName };
  } catch (e) {
    return { ok: false, items: [], checkedAt, error: `Fetch failed (${(e as Error).message}) — status unknown, nothing imported` };
  }
}

// ---- markdown draft ---------------------------------------------------------
export function diffSinceHandoff(state: State): { handoff: Handoff; added: Item[]; resolved: Item[]; changed: { item: Item; fields: string[] }[]; missing: Item[] } | null {
  const last = state.handoffs.find(h => (h.status ?? (h.acceptedAt ? 'accepted' : 'pending')) === 'accepted' && h.snapshot);
  if (!last?.snapshot) return null;
  const snap = new Map(last.snapshot.map(i => [i.id, i]));
  const cur = new Map(state.items.filter(i => !i.sample).map(i => [i.id, i]));
  const added = [...cur.values()].filter(i => !snap.has(i.id) && isOpen(i));
  const resolved = [...snap.values()].filter(i => cur.get(i.id)?.status === 'resolved');
  const missing = [...snap.values()].filter(i => !cur.has(i.id));
  const changed: { item: Item; fields: string[] }[] = [];
  for (const [id, before] of snap) {
    const nowItem = cur.get(id); if (!nowItem || nowItem.status === 'resolved') continue;
    const fields = (['title', 'status', 'severity', 'owner', 'nextAction'] as const).filter(f => before[f] !== nowItem[f]);
    if (fields.length) changed.push({ item: nowItem, fields: [...fields] });
  }
  return { handoff: last, added, resolved, changed, missing };
}
export function handoffMarkdown(state: State, from: string, to: string, now = Date.now()): string {
  const diff = diffSinceHandoff(state);
  const since = diff ? Date.parse(diff.handoff.createdAt) : null;
  const d = draft(state.items, now, since);
  const flags = completeness(state.items, now);
  const sampleOnly = state.items.some(i => i.sample) && !state.items.some(i => !i.sample);
  const line = (i: Item) => {
    const bits = [
      `[${i.severity.toUpperCase()}] ${escMd(i.title)}${i.service ? ` (${escMd(i.service)})` : ''}`,
      `status: ${i.status}`, ageLabel(i, now),
      (i.carriedCount ?? 0) > 0 ? `carried ×${i.carriedCount}` : '',
      `owner: ${escMd(i.owner || 'UNKNOWN')}`, `next: ${escMd(i.nextAction || 'NOT SET')}`,
      i.impact ? `impact: ${escMd(i.impact)}` : '', i.mitigation ? `mitigation: ${escMd(i.mitigation)}` : '',
      i.dueAt ? `due: ${i.dueAt}` : (i.kind === 'followup' ? 'due: unknown' : ''),
      i.scheduledAt ? `scheduled: ${i.scheduledAt}` : '',
      i.snoozedUntil ? `snoozed until: ${i.snoozedUntil}` : '',
      i.expiresAt && i.kind === 'silence' ? `silence until: ${i.expiresAt}` : '',
      i.nextUpdateAt ? `next update: ${i.nextUpdateAt}` : '',
      i.escalation ? `escalation: ${escMd(i.escalation)}` : '',
      i.notes ? `notes: ${escMd(i.notes)}` : '',
      safeUrl(i.runbook) ? `runbook: ${safeUrl(i.runbook)}` : '',
      safeUrl(i.link) ? safeUrl(i.link) : '', i.sample ? '[SAMPLE]' : '',
    ].filter(Boolean);
    return `- ${bits.join(' · ')}`;
  };
  const sec = (name: string, arr: Item[]) => `## ${name} (${arr.length})\n${arr.length ? arr.map(line).join('\n') : '- none'}`;
  const n = state.narrative ?? emptyNarrative();
  const narrative = [n.summary, n.customerImpact, n.risks, n.asks].some(x => x.trim())
    ? `## Shift narrative\n${n.summary ? `- Summary: ${escMd(n.summary)}\n` : ''}${n.customerImpact ? `- Customer impact: ${escMd(n.customerImpact)}\n` : ''}${n.risks ? `- Risks: ${escMd(n.risks)}\n` : ''}${n.asks ? `- Asks of next shift: ${escMd(n.asks)}\n` : ''}`.trimEnd()
    : '## Shift narrative\n- (not written — unknown, not "nothing happened")';
  const diffSec = diff
    ? `## Changes since last accepted handoff (${diff.handoff.createdAt})\n- New open: ${diff.added.length}${diff.added.length ? ' — ' + diff.added.map(i => escMd(i.title)).join('; ') : ''}\n- Resolved: ${diff.resolved.length}${diff.resolved.length ? ' — ' + diff.resolved.map(i => escMd(i.title)).join('; ') : ''}\n- Changed: ${diff.changed.length}${diff.changed.length ? ' — ' + diff.changed.map(c => `${escMd(c.item.title)} (${c.fields.join(', ')})`).join('; ') : ''}\n- Missing/deleted (unknown): ${diff.missing.length}`
    : '## Changes since last accepted handoff\n- No accepted handoff yet — diff unknown';
  return [
    `# On-call handoff${sampleOnly ? ' [SAMPLE DATA]' : ''}`,
    `From: ${escMd(from || 'unknown')} → To: ${escMd(to || 'unknown')} · ${new Date(now).toISOString()}`,
    narrative, diffSec,
    sec('Unresolved incidents/alerts', d.unresolved),
    sec('Silences/snoozes expiring <24h', d.expiringSilences),
    sec('Silences/snoozes already expired (alerts live)', d.expiredSilences),
    sec('Silences with unknown expiry', d.unknownExpirySilences),
    sec('Follow-ups due', d.followUpsDue),
    sec('Follow-ups with unknown due date (not counted as due)', d.followUpsUnknownDue),
    sec('Scheduled changes in next 24h', d.scheduledChanges),
    sec('Risky changes', d.riskyChanges),
    sec('Watch items', d.watch),
    sec('Resolved during shift', d.resolvedDuringShift),
    `## Completeness flags (${flags.length})\n${flags.length ? flags.map(f => `- ${f.level.toUpperCase()}: ${escMd(f.reason)}`).join('\n') : '- none — handoff looks complete'}`,
  ].join('\n\n') + '\n';
}

// ---- backup / normalize -----------------------------------------------------
export function normalizeItem(r: Record<string, unknown>): Item | null {
  const it = rowToItem({ ...r, title: r.title }, String(r.source ?? 'backup'));
  if (!it) return null;
  return {
    ...it, id: String(r.id || it.id),
    kind: KINDS.includes(r.kind as Kind) ? r.kind as Kind : it.kind,
    severity: (['sev1', 'sev2', 'sev3', 'sev4', 'unknown'].includes(String(r.severity)) ? r.severity : it.severity) as Severity,
    status: (['open', 'acknowledged', 'monitoring', 'resolved', 'unknown'].includes(String(r.status)) ? r.status : it.status) as Status,
    sample: !!r.sample, source: String(r.source ?? 'backup'),
    startedAt: parseDate(r.startedAt) ?? it.startedAt, updatedAt: parseDate(r.updatedAt),
    carriedCount: Math.max(0, Number(r.carriedCount) || 0), firstCarriedAt: parseDate(r.firstCarriedAt),
    presentFields: undefined,
  };
}
export function normalizeState(s: unknown): State {
  const o = (s ?? {}) as Record<string, unknown>;
  const items = (Array.isArray(o.items) ? o.items : []).map(r => normalizeItem(r as Record<string, unknown>)).filter(Boolean) as Item[];
  const rotation = (Array.isArray(o.rotation) ? o.rotation : [])
    .filter((r: Rotation) => r?.person && parseDate(r.startsAt) && parseDate(r.endsAt))
    .map((r: Rotation) => ({
      id: String(r.id || uid()), person: redact(String(r.person)).slice(0, 120),
      startsAt: parseDate(r.startsAt)!, endsAt: parseDate(r.endsAt)!, sample: !!r.sample,
      source: String(r.source ?? 'backup'), role: r.role === 'secondary' ? 'secondary' as const : 'primary' as const,
    }));
  const handoffs = (Array.isArray(o.handoffs) ? o.handoffs : []).map((h: Handoff) => ({
    id: String(h.id || uid()), from: redact(String(h.from ?? '')), to: redact(String(h.to ?? '')),
    createdAt: parseDate(h.createdAt) ?? new Date().toISOString(), acceptedAt: parseDate(h.acceptedAt),
    decidedAt: parseDate(h.decidedAt), note: redact(String(h.note ?? '')),
    overrideReason: redact(String(h.overrideReason ?? '')),
    status: (['pending', 'accepted', 'declined'].includes(String(h.status)) ? h.status : h.acceptedAt ? 'accepted' : 'pending') as Handoff['status'],
    itemIds: Array.isArray(h.itemIds) ? h.itemIds.map(String) : [], sample: !!h.sample,
    criticalGaps: Number(h.criticalGaps) || 0,
    snapshot: Array.isArray(h.snapshot) ? h.snapshot.map(r => normalizeItem(r as unknown as Record<string, unknown>)).filter(Boolean) as Item[] : undefined,
  }));
  const n = (o.narrative ?? {}) as Record<string, unknown>;
  const narrative: Narrative = {
    summary: redact(String(n.summary ?? '')).slice(0, 2000), customerImpact: redact(String(n.customerImpact ?? '')).slice(0, 2000),
    risks: redact(String(n.risks ?? '')).slice(0, 2000), asks: redact(String(n.asks ?? '')).slice(0, 2000),
  };
  const state: State = { items, rotation, handoffs, narrative };
  // Mixed sample+real never persists: sample leaks out on load/restore
  return hasSample(state) && items.some(i => !i.sample) ? purgeSample(state) : state;
}
export function exportBackup(state: State): string {
  const clean = state.items.some(i => !i.sample) ? purgeSample(state) : state;
  return JSON.stringify({ app: 'handoffdesk-backup', version: 2, exportedAt: new Date().toISOString(), state: clean }, null, 2);
}
export function importBackup(text: string): State {
  const data = JSON.parse(text.replace(/^\uFEFF/, ''));
  const s = data?.state ?? data;
  if (!s || !Array.isArray(s.items)) throw new Error('Not a HandoffDesk backup');
  return normalizeState(s);
}
export function sampleState(now = Date.now()): State {
  const iso = (ms: number) => new Date(now + ms).toISOString();
  const mk = (p: Partial<Item>): Item => ({
    id: uid(), kind: 'incident', title: '', severity: 'unknown', status: 'open', startedAt: iso(-2 * H),
    owner: '', nextAction: '', dueAt: null, expiresAt: null, service: '', link: '', notes: '',
    sample: true, source: 'SAMPLE', updatedAt: iso(0), impact: '', mitigation: '', escalation: '', runbook: '',
    nextUpdateAt: null, scheduledAt: null, snoozedUntil: null, resolvedAt: null, carriedCount: 0, firstCarriedAt: null, ...p,
  });
  return {
    items: [
      mk({ title: 'SAMPLE — API latency p95 above SLO', severity: 'sev2', owner: 'Sample Sam', nextAction: 'Check DB connection pool after deploy', service: 'api', link: 'https://example.com/incident/1', impact: 'Checkout slow for some users', mitigation: 'Pool size raised', escalation: 'Sample Priya', nextUpdateAt: iso(2 * H) }),
      mk({ title: 'SAMPLE — Disk filling on worker-3', severity: 'sev3', status: 'monitoring', owner: 'Sample Sam', nextAction: 'Re-check in 4h, rotate logs', service: 'workers' }),
      mk({ kind: 'silence', title: 'SAMPLE — Muted noisy cron alert', severity: 'sev4', expiresAt: iso(5 * H), owner: 'Sample Sam', nextAction: 'Decide: fix cron or extend mute' }),
      mk({ kind: 'change', title: 'SAMPLE — Deployed checkout v2.4', severity: 'sev2', startedAt: iso(-3 * H), owner: 'Sample Sam', nextAction: 'Watch error rate until morning' }),
      mk({ kind: 'change', title: 'SAMPLE — Scheduled DB migration', severity: 'sev2', startedAt: iso(6 * H), scheduledAt: iso(6 * H), owner: 'Sample Sam', nextAction: 'Confirm rollback snapshot' }),
      mk({ kind: 'followup', title: 'SAMPLE — Send postmortem draft to team', severity: 'sev3', dueAt: iso(10 * H), owner: 'Sample Sam', nextAction: 'Attach timeline' }),
      mk({ kind: 'watch', title: 'SAMPLE — Cert renews this week', severity: 'sev3', owner: 'Sample Sam', nextAction: 'Confirm auto-renew ran' }),
    ],
    rotation: [
      { id: uid(), person: 'Sample Sam', startsAt: iso(-4 * H), endsAt: iso(8 * H), sample: true, source: 'SAMPLE', role: 'primary' },
      { id: uid(), person: 'Sample Priya', startsAt: iso(8 * H), endsAt: iso(20 * H), sample: true, source: 'SAMPLE', role: 'primary' },
    ],
    handoffs: [], narrative: emptyNarrative(),
  };
}
export const emptyState = (): State => ({ items: [], rotation: [], handoffs: [], narrative: emptyNarrative() });
export const hasSample = (s: State) => s.items.some(i => i.sample) || s.rotation.some(r => r.sample);
export const purgeSample = (s: State): State => ({
  items: s.items.filter(i => !i.sample), rotation: s.rotation.filter(r => !r.sample),
  handoffs: s.handoffs.filter(h => !h.sample), narrative: s.narrative ?? emptyNarrative(),
});
// datetime-local helpers preserving the exact instant (incl. seconds)
export const toLocalInput = (iso: string | null | undefined): string => {
  if (!iso) return '';
  const d = new Date(iso); const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};
export const fromLocalInput = (v: string): string | null => v ? new Date(v).toISOString() : null;
