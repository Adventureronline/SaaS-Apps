// HandoffDesk core — on-call shift handoff that drops nothing.
// Advance standards: SAMPLE labelled + auto-purged on first real data and
// never counted in metrics; unknown severity/status/owner stays unknown
// (never guessed, never scored as fine); links http/https only.
export type Kind = 'incident' | 'alert' | 'watch' | 'silence' | 'change' | 'followup';
export type Severity = 'sev1' | 'sev2' | 'sev3' | 'sev4' | 'unknown';
export type Status = 'open' | 'acknowledged' | 'monitoring' | 'resolved' | 'unknown';
export interface Item {
  id: string; kind: Kind; title: string; severity: Severity; status: Status;
  startedAt: string | null; owner: string; nextAction: string;
  dueAt: string | null; expiresAt: string | null; service: string;
  link: string; notes: string; sample: boolean; source: string; updatedAt: string | null;
}
export interface Rotation { id: string; person: string; startsAt: string; endsAt: string; sample: boolean; source: string }
export interface Handoff { id: string; from: string; to: string; createdAt: string; acceptedAt: string | null; note: string; itemIds: string[]; sample: boolean }
export interface State { items: Item[]; rotation: Rotation[]; handoffs: Handoff[] }
export interface Flag { itemId: string; level: 'critical' | 'warning' | 'info'; reason: string }
export const KINDS: Kind[] = ['incident', 'alert', 'watch', 'silence', 'change', 'followup'];
const H = 3600_000, D = 24 * H;
export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
export const isOpen = (i: Item) => i.status !== 'resolved';
export const parseDate = (v: unknown): string | null => {
  if (typeof v !== 'string' || !v.trim()) return null;
  const t = Date.parse(v.trim()); if (Number.isNaN(t)) return null;
  // reject impossible dates like 2027-02-31 that Date.parse rolls over
  const m = v.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) { const d = new Date(t); if (d.getUTCFullYear() !== +m[1] || d.getUTCMonth() + 1 !== +m[2] || d.getUTCDate() !== +m[3]) return null; }
  return new Date(t).toISOString();
};
export const safeUrl = (v: unknown): string => {
  if (typeof v !== 'string') return '';
  try { const u = new URL(v.trim()); return (u.protocol === 'http:' || u.protocol === 'https:') && !u.username && !u.password ? u.toString() : ''; }
  catch { return ''; }
};
export const escMd = (s: string) => s.replace(/([\\`*_{}[\]()#+\-.!|<>])/g, '\\$1').replace(/\n+/g, ' ');
const SECRET_RE = /(sk-[A-Za-z0-9_-]{8,}|sk_live_[A-Za-z0-9]{8,}|ghp_[A-Za-z0-9]{8,}|AKIA[0-9A-Z]{12,}|Bearer\s+[A-Za-z0-9._-]{8,})/g;
export const redact = (s: string) => s.replace(SECRET_RE, '[redacted]');
const normSev = (v: unknown): Severity => {
  const s = String(v ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (['sev1', 'p1', 'critical', '1', 'urgent', 'high'].includes(s)) return s === 'high' ? 'sev2' : 'sev1';
  if (['sev2', 'p2', '2', 'major'].includes(s)) return 'sev2';
  if (['sev3', 'p3', '3', 'minor', 'medium'].includes(s)) return 'sev3';
  if (['sev4', 'p4', '4', 'low', 'info'].includes(s)) return 'sev4';
  return 'unknown';
};
const normStatus = (v: unknown): Status => {
  const s = String(v ?? '').toLowerCase().replace(/[^a-z]/g, '');
  if (['open', 'triggered', 'firing', 'active', 'new'].includes(s)) return 'open';
  if (['acknowledged', 'ack', 'acked', 'investigating'].includes(s)) return 'acknowledged';
  if (['monitoring', 'watching', 'mitigated'].includes(s)) return 'monitoring';
  if (['resolved', 'closed', 'done', 'fixed', 'ok'].includes(s)) return 'resolved';
  return 'unknown';
};
const normKind = (v: unknown): Kind => {
  const s = String(v ?? '').toLowerCase();
  if (/silence|mute|snooze/.test(s)) return 'silence';
  if (/deploy|change|release/.test(s)) return 'change';
  if (/follow|todo|task|action/.test(s)) return 'followup';
  if (/watch|monitor/.test(s)) return 'watch';
  if (/alert/.test(s)) return 'alert';
  return 'incident';
};
const ALIAS: Record<string, string[]> = {
  id: ['id', 'incident_id', 'incidentid', 'key', 'number', 'alert_id'],
  kind: ['kind', 'type', 'category', 'record_type'],
  title: ['title', 'name', 'summary', 'incident', 'alert', 'message', 'description'],
  severity: ['severity', 'urgency', 'priority', 'sev', 'impact'],
  status: ['status', 'state', 'phase'],
  startedAt: ['startedat', 'started_at', 'created_at', 'createdat', 'start', 'opened_at', 'timestamp', 'time'],
  owner: ['owner', 'assignee', 'assigned_to', 'assignedto', 'oncall', 'responder'],
  nextAction: ['nextaction', 'next_action', 'next_step', 'nextstep', 'action'],
  dueAt: ['dueat', 'due_at', 'due', 'deadline', 'follow_up_at'],
  expiresAt: ['expiresat', 'expires_at', 'expiry', 'silence_until', 'mute_until', 'ends_at'],
  service: ['service', 'service_name', 'component', 'system', 'team'],
  link: ['link', 'url', 'html_url', 'incident_url', 'permalink'],
  notes: ['notes', 'note', 'details', 'context'],
};
const pick = (row: Record<string, unknown>, field: string): unknown => {
  const keys = Object.keys(row);
  for (const a of ALIAS[field]) { const k = keys.find(x => x.toLowerCase().replace(/[^a-z0-9_]/g, '') === a.replace(/[^a-z0-9_]/g, '')); if (k !== undefined) return row[k]; }
  return undefined;
};
export function rowToItem(row: Record<string, unknown>, source: string): Item | null {
  const title = String(pick(row, 'title') ?? '').trim();
  if (!title) return null;
  return {
    id: String(pick(row, 'id') ?? '').trim() || uid(),
    kind: normKind(pick(row, 'kind')), title: redact(title).slice(0, 300),
    severity: normSev(pick(row, 'severity')), status: normStatus(pick(row, 'status')),
    startedAt: parseDate(pick(row, 'startedAt')), owner: String(pick(row, 'owner') ?? '').trim().slice(0, 120),
    nextAction: redact(String(pick(row, 'nextAction') ?? '').trim()).slice(0, 500),
    dueAt: parseDate(pick(row, 'dueAt')), expiresAt: parseDate(pick(row, 'expiresAt')),
    service: String(pick(row, 'service') ?? '').trim().slice(0, 120),
    link: safeUrl(pick(row, 'link')), notes: redact(String(pick(row, 'notes') ?? '').trim()).slice(0, 1000),
    sample: false, source, updatedAt: new Date().toISOString(),
  };
}
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = []; let cur = [''], inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) { if (c === '"') { if (text[i + 1] === '"') { cur[cur.length - 1] += '"'; i++; } else inQ = false; } else cur[cur.length - 1] += c; }
    else if (c === '"') inQ = true;
    else if (c === ',') cur.push('');
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; rows.push(cur); cur = ['']; }
    else cur[cur.length - 1] += c;
  }
  if (cur.length > 1 || cur[0]) rows.push(cur);
  const clean = rows.filter(r => r.some(c => c.trim()));
  if (clean.length < 2) return [];
  const head = clean[0].map(h => h.trim());
  return clean.slice(1).map(r => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));
}
export interface ImportResult { items: Item[]; skipped: number; source: string }
export function parseImport(text: string): ImportResult {
  const t = text.trim(); if (!t) return { items: [], skipped: 0, source: 'import' };
  let rows: Record<string, unknown>[] = []; let source = 'CSV import';
  if (t.startsWith('{') || t.startsWith('[')) {
    const data = JSON.parse(t); source = 'JSON import';
    const arr = Array.isArray(data) ? data : (data.items ?? data.incidents ?? data.alerts ?? data.data ?? []);
    if (!Array.isArray(arr)) throw new Error('JSON must be an array or contain items/incidents/alerts');
    rows = arr.filter((r: unknown) => r && typeof r === 'object');
    if (rows.length !== arr.length) { /* counted below via skipped */ }
    const items: Item[] = []; let skipped = arr.length - rows.length;
    for (const r of rows) { const it = rowToItem(r, source); if (it) items.push(it); else skipped++; }
    return { items, skipped, source };
  }
  rows = parseCsv(t);
  const items: Item[] = []; let skipped = 0;
  for (const r of rows) { const it = rowToItem(r, source); if (it) items.push(it); else skipped++; }
  return { items, skipped, source };
}
export const dedupeKey = (i: Item) => i.id && !i.id.startsWith('sample') ? `id:${i.id}` : `${i.title.toLowerCase()}|${i.startedAt ?? ''}`;
export function mergeItems(existing: Item[], incoming: Item[]): { items: Item[]; added: number; updated: number } {
  const real = existing.filter(i => !i.sample);
  const map = new Map(real.map(i => [dedupeKey(i), i])); let added = 0, updated = 0;
  for (const inc of incoming) {
    const k = dedupeKey(inc);
    if (map.has(k)) { map.set(k, { ...map.get(k)!, ...inc, id: map.get(k)!.id }); updated++; }
    else { map.set(k, inc); added++; }
  }
  return { items: [...map.values()], added, updated };
}
export function completeness(items: Item[], now = Date.now()): Flag[] {
  const flags: Flag[] = [];
  for (const i of items.filter(x => !x.sample && isOpen(x))) {
    const hot = i.severity === 'sev1' || i.severity === 'sev2';
    if (hot && !i.nextAction) flags.push({ itemId: i.id, level: 'critical', reason: `${i.severity.toUpperCase()} open with no next action` });
    if (hot && !i.owner) flags.push({ itemId: i.id, level: 'critical', reason: `${i.severity.toUpperCase()} open with no owner` });
    if (i.severity === 'unknown') flags.push({ itemId: i.id, level: 'warning', reason: 'Severity unknown — cannot rank for handoff' });
    if (i.status === 'unknown') flags.push({ itemId: i.id, level: 'warning', reason: 'Status unknown — confirm before handoff' });
    if (i.startedAt && now - Date.parse(i.startedAt) > 7 * D) flags.push({ itemId: i.id, level: 'warning', reason: 'Stale: open more than 7 days' });
    if (i.startedAt && Date.parse(i.startedAt) > now) flags.push({ itemId: i.id, level: 'warning', reason: 'Start time is in the future — check clock/timezone' });
    if (i.kind === 'silence' && i.expiresAt) {
      const left = Date.parse(i.expiresAt) - now;
      if (left < 0) flags.push({ itemId: i.id, level: 'critical', reason: 'Silence already expired — alerts are live again' });
      else if (left < 24 * H) flags.push({ itemId: i.id, level: 'warning', reason: `Silence expires in ${Math.max(1, Math.round(left / H))}h` });
    }
    if (i.kind === 'silence' && !i.expiresAt) flags.push({ itemId: i.id, level: 'warning', reason: 'Silence with unknown expiry' });
    if (i.dueAt) {
      const left = Date.parse(i.dueAt) - now;
      if (left < 0) flags.push({ itemId: i.id, level: 'critical', reason: 'Follow-up overdue' });
      else if (left < 24 * H) flags.push({ itemId: i.id, level: 'info', reason: 'Follow-up due within 24h' });
    }
  }
  const rank = { critical: 0, warning: 1, info: 2 };
  return flags.sort((a, b) => rank[a.level] - rank[b.level]);
}
export interface Draft { unresolved: Item[]; expiringSilences: Item[]; followUpsDue: Item[]; riskyChanges: Item[]; watch: Item[] }
export function draft(items: Item[], now = Date.now()): Draft {
  const real = items.filter(i => !i.sample && isOpen(i));
  const sevRank = (s: Severity) => ({ sev1: 0, sev2: 1, unknown: 2, sev3: 3, sev4: 4 }[s]);
  return {
    unresolved: real.filter(i => i.kind === 'incident' || i.kind === 'alert').sort((a, b) => sevRank(a.severity) - sevRank(b.severity)),
    expiringSilences: real.filter(i => i.kind === 'silence' && (!i.expiresAt || Date.parse(i.expiresAt) - now < 24 * H)),
    followUpsDue: real.filter(i => i.kind === 'followup' && (!i.dueAt || Date.parse(i.dueAt) - now < 24 * H)),
    riskyChanges: real.filter(i => i.kind === 'change' && (i.severity === 'sev1' || i.severity === 'sev2' || i.severity === 'unknown' || (i.startedAt && now - Date.parse(i.startedAt) < 48 * H))),
    watch: real.filter(i => i.kind === 'watch'),
  };
}
export function metrics(items: Item[], now = Date.now()) {
  const real = items.filter(i => !i.sample);
  if (!real.length) return null; // no real data = unknown, never zeros-as-findings
  const open = real.filter(isOpen);
  return {
    total: real.length, open: open.length,
    sev1Open: open.filter(i => i.severity === 'sev1').length,
    unknownSeverity: open.filter(i => i.severity === 'unknown').length,
    flags: completeness(real, now).length,
    criticalFlags: completeness(real, now).filter(f => f.level === 'critical').length,
  };
}
export function rotationStatus(rotation: Rotation[], now = Date.now()) {
  const real = rotation.filter(r => !r.sample).sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  const current = real.find(r => Date.parse(r.startsAt) <= now && now < Date.parse(r.endsAt)) ?? null;
  const next = real.find(r => Date.parse(r.startsAt) > now) ?? null;
  return { current, next, countdownMs: current ? Date.parse(current.endsAt) - now : next ? Date.parse(next.startsAt) - now : null };
}
const icsEsc = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
const icsDate = (iso: string) => iso.replace(/[-:]/g, '').replace(/\.\d{3}/, '');
export function rotationIcs(rotation: Rotation[]): string {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//HandoffDesk//EN'];
  for (const r of rotation) {
    lines.push('BEGIN:VEVENT', `UID:${r.id}@handoffdesk`, `DTSTAMP:${icsDate(new Date().toISOString())}`,
      `DTSTART:${icsDate(r.startsAt)}`, `DTEND:${icsDate(r.endsAt)}`,
      `SUMMARY:${icsEsc(`On-call: ${r.person}${r.sample ? ' [SAMPLE]' : ''}`)}`, 'BEGIN:VALARM', 'TRIGGER:-PT30M', 'ACTION:DISPLAY', 'END:VALARM', 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n') + '\r\n';
}
export function handoffMarkdown(state: State, from: string, to: string, now = Date.now()): string {
  const d = draft(state.items, now); const flags = completeness(state.items, now);
  const samplePresent = state.items.some(i => i.sample);
  const line = (i: Item) => `- [${i.severity.toUpperCase()}] ${escMd(i.title)}${i.service ? ` (${escMd(i.service)})` : ''} — owner: ${escMd(i.owner || 'UNKNOWN')}; next: ${escMd(i.nextAction || 'NOT SET')}${i.link ? ` — ${i.link}` : ''}${i.sample ? ' [SAMPLE]' : ''}`;
  const sec = (name: string, arr: Item[]) => `## ${name} (${arr.length})\n${arr.length ? arr.map(line).join('\n') : '- none'}`;
  return [
    `# On-call handoff${samplePresent && !state.items.some(i => !i.sample) ? ' [SAMPLE DATA]' : ''}`,
    `From: ${escMd(from || 'unknown')} → To: ${escMd(to || 'unknown')} · ${new Date(now).toISOString()}`,
    sec('Unresolved incidents/alerts', d.unresolved),
    sec('Silences expiring <24h / unknown expiry', d.expiringSilences),
    sec('Follow-ups due', d.followUpsDue),
    sec('Risky changes', d.riskyChanges),
    sec('Watch items', d.watch),
    `## Completeness flags (${flags.length})\n${flags.length ? flags.map(f => `- ${f.level.toUpperCase()}: ${escMd(f.reason)}`).join('\n') : '- none — handoff looks complete'}`,
  ].join('\n\n') + '\n';
}
export function exportBackup(state: State): string {
  return JSON.stringify({ app: 'handoffdesk-backup', version: 1, exportedAt: new Date().toISOString(), state }, null, 2);
}
export function importBackup(text: string): State {
  const data = JSON.parse(text);
  const s = data?.state ?? data;
  if (!s || !Array.isArray(s.items)) throw new Error('Not a HandoffDesk backup');
  const items = s.items.map((r: Record<string, unknown>) => {
    const it = rowToItem({ ...r, title: r.title }, String(r.source ?? 'backup'));
    if (!it) return null;
    return { ...it, id: String(r.id || it.id), kind: KINDS.includes(r.kind as Kind) ? r.kind as Kind : it.kind, sample: !!r.sample, source: String(r.source ?? 'backup') };
  }).filter(Boolean) as Item[];
  const rotation = (Array.isArray(s.rotation) ? s.rotation : []).filter((r: Rotation) => r?.person && parseDate(r.startsAt) && parseDate(r.endsAt))
    .map((r: Rotation) => ({ id: String(r.id || uid()), person: String(r.person).slice(0, 120), startsAt: parseDate(r.startsAt)!, endsAt: parseDate(r.endsAt)!, sample: !!r.sample, source: String(r.source ?? 'backup') }));
  const handoffs = (Array.isArray(s.handoffs) ? s.handoffs : []).map((h: Handoff) => ({
    id: String(h.id || uid()), from: String(h.from ?? ''), to: String(h.to ?? ''),
    createdAt: parseDate(h.createdAt) ?? new Date().toISOString(), acceptedAt: parseDate(h.acceptedAt),
    note: redact(String(h.note ?? '')), itemIds: Array.isArray(h.itemIds) ? h.itemIds.map(String) : [], sample: !!h.sample,
  }));
  return { items, rotation, handoffs };
}
export function sampleState(now = Date.now()): State {
  const iso = (ms: number) => new Date(now + ms).toISOString();
  const mk = (p: Partial<Item>): Item => ({ id: uid(), kind: 'incident', title: '', severity: 'unknown', status: 'open', startedAt: iso(-2 * H), owner: '', nextAction: '', dueAt: null, expiresAt: null, service: '', link: '', notes: '', sample: true, source: 'SAMPLE', updatedAt: iso(0), ...p });
  return {
    items: [
      mk({ title: 'SAMPLE — API latency p95 above SLO', severity: 'sev2', owner: 'Sample Sam', nextAction: 'Check DB connection pool after deploy', service: 'api', link: 'https://example.com/incident/1' }),
      mk({ title: 'SAMPLE — Disk filling on worker-3', severity: 'sev3', status: 'monitoring', owner: 'Sample Sam', nextAction: 'Re-check in 4h, rotate logs', service: 'workers' }),
      mk({ kind: 'silence', title: 'SAMPLE — Muted noisy cron alert', severity: 'sev4', expiresAt: iso(5 * H), owner: 'Sample Sam', nextAction: 'Decide: fix cron or extend mute' }),
      mk({ kind: 'change', title: 'SAMPLE — Deployed checkout v2.4', severity: 'sev2', startedAt: iso(-3 * H), owner: 'Sample Sam', nextAction: 'Watch error rate until morning' }),
      mk({ kind: 'followup', title: 'SAMPLE — Send postmortem draft to team', severity: 'sev3', dueAt: iso(10 * H), owner: 'Sample Sam', nextAction: 'Attach timeline' }),
      mk({ kind: 'watch', title: 'SAMPLE — Cert renews this week', severity: 'sev3', owner: 'Sample Sam', nextAction: 'Confirm auto-renew ran' }),
    ],
    rotation: [
      { id: uid(), person: 'Sample Sam', startsAt: iso(-4 * H), endsAt: iso(8 * H), sample: true, source: 'SAMPLE' },
      { id: uid(), person: 'Sample Priya', startsAt: iso(8 * H), endsAt: iso(20 * H), sample: true, source: 'SAMPLE' },
    ],
    handoffs: [],
  };
}
export const emptyState = (): State => ({ items: [], rotation: [], handoffs: [] });
export const hasSample = (s: State) => s.items.some(i => i.sample) || s.rotation.some(r => r.sample);
export const purgeSample = (s: State): State => ({
  items: s.items.filter(i => !i.sample), rotation: s.rotation.filter(r => !r.sample), handoffs: s.handoffs.filter(h => !h.sample),
});
