// SLAWatch core — internal SLA monitoring. Unknown is never "met".
export type Priority = 'P1' | 'P2' | 'P3' | 'P4' | 'unknown';
export type Status = 'open' | 'in-progress' | 'paused' | 'resolved' | 'closed' | 'cancelled' | 'unknown';
export type ClockState = 'breach' | 'at-risk' | 'met' | 'unknown' | 'excluded';

export interface Ticket {
  id: string; key: string; title: string; priority: Priority; status: Status;
  team: string; assignee: string;
  createdAt: string | null; firstResponseAt: string | null; resolvedAt: string | null;
  pausedMinutes: number; pauseStartedAt: string | null;
  sample?: boolean; source: string; checkedAt: string;
}
export interface Policy { priority: Exclude<Priority, 'unknown'>; responseHours: number; resolutionHours: number; }
export interface Calendar { workdays: number[]; startHour: number; endHour: number; }
export interface State { tickets: Ticket[]; policies: Policy[]; calendar: Calendar; }

export const DEFAULT_POLICIES: Policy[] = [
  { priority: 'P1', responseHours: 1, resolutionHours: 8 },
  { priority: 'P2', responseHours: 4, resolutionHours: 24 },
  { priority: 'P3', responseHours: 8, resolutionHours: 40 },
  { priority: 'P4', responseHours: 24, resolutionHours: 80 },
];
export const DEFAULT_CALENDAR: Calendar = { workdays: [1, 2, 3, 4, 5], startHour: 9, endHour: 17 };

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
export const esc = (s: unknown) => String(s ?? '').replace(/([\\`*_{}[\]()#+\-.!|<>])/g, '\\$1').replace(/\n/g, ' ');
export const csvCell = (s: unknown) => { let v = String(s ?? ''); if (/^[=+\-@\t\r]/.test(v)) v = "'" + v; return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };

const SECRET_NAME = /(secret|token|password|passwd|api[_-]?key|private[_-]?key|credential|auth)/i;
const SECRET_VALUE = /(sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/;
export const redact = (s: string) => SECRET_VALUE.test(s) ? '[redacted]' : s;

export function businessMinutes(a: Date, b: Date, cal: Calendar): number {
  if (b <= a) return 0;
  let mins = 0; const cur = new Date(a); cur.setHours(0, 0, 0, 0);
  while (cur <= b) {
    if (cal.workdays.includes(cur.getDay())) {
      const s = new Date(cur); s.setHours(cal.startHour, 0, 0, 0);
      const e = new Date(cur); e.setHours(cal.endHour, 0, 0, 0);
      const lo = Math.max(a.getTime(), s.getTime()), hi = Math.min(b.getTime(), e.getTime());
      if (hi > lo) mins += (hi - lo) / 60000;
    }
    cur.setDate(cur.getDate() + 1);
  }
  return Math.round(mins);
}

export function parseTs(v: unknown): string | null {
  if (v == null || v === '') return null;
  if (typeof v === 'number') { const d = new Date(v < 1e12 ? v * 1000 : v); return isNaN(d.getTime()) ? null : d.toISOString(); }
  const s = String(v).trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (m) { const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
    if (d.getFullYear() !== +m[1] || d.getMonth() !== +m[2] - 1 || d.getDate() !== +m[3]) return null;
    return d.toISOString(); }
  const d = new Date(s); if (isNaN(d.getTime())) return null;
  const dm = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (dm && !/[+-]\d{2}:?\d{2}$|Z$/.test(s)) {
    const chk = new Date(+dm[1], +dm[2] - 1, +dm[3]);
    if (chk.getMonth() !== +dm[2] - 1 || chk.getDate() !== +dm[3]) return null;
  }
  return d.toISOString();
}

export function mapPriority(v: unknown): Priority {
  const s = String((v as any)?.name ?? v ?? '').trim().toLowerCase();
  if (/^(p?1|1\s*-|highest|critical|urgent)/.test(s)) return 'P1';
  if (/^(p?2|2\s*-|high)/.test(s)) return 'P2';
  if (/^(p?3|3\s*-|medium|moderate|normal)/.test(s)) return 'P3';
  if (/^(p?4|4\s*-|5\s*-|low|lowest|minor)/.test(s)) return 'P4';
  return 'unknown';
}
export function mapStatus(v: unknown): Status {
  const s = String((v as any)?.name ?? v ?? '').trim().toLowerCase();
  if (/cancel|reject|duplicate|won'?t/.test(s)) return 'cancelled';
  if (/on hold|pending|awaiting|paused|blocked/.test(s)) return 'paused';
  if (/resolved|fixed/.test(s)) return 'resolved';
  if (/closed|done|complete/.test(s)) return 'closed';
  if (/progress|assigned|work in/.test(s)) return 'in-progress';
  if (/new|open|to do|triage|unassigned/.test(s)) return 'open';
  return 'unknown';
}

export interface Clock { state: ClockState; elapsedMin: number | null; targetMin: number | null; overMin: number; reason: string; }
export interface Evaluation { overall: ClockState; response: Clock; resolution: Clock; paused: boolean; reasons: string[]; }
export const fmtH = (min: number) => min < 60 ? `${Math.round(min)}m` : `${(min / 60).toFixed(1)}h`;

function clock(created: Date | null, end: Date | null, targetH: number | undefined, pausedMin: number,
  cal: Calendar, opts: { done: boolean; label: string }): Clock {
  if (!created || targetH == null || !(targetH > 0))
    return { state: 'unknown', elapsedMin: null, targetMin: targetH ? targetH * 60 : null, overMin: 0,
      reason: `${opts.label}: ${!created ? 'created time unknown' : 'no policy for priority'} — never counted as met` };
  if (!end)
    return { state: 'unknown', elapsedMin: null, targetMin: targetH * 60, overMin: 0,
      reason: `${opts.label}: timestamp missing — unknown, never met` };
  const elapsed = Math.max(0, businessMinutes(created, end, cal) - Math.max(0, pausedMin));
  const target = targetH * 60;
  if (elapsed > target) return { state: 'breach', elapsedMin: elapsed, targetMin: target, overMin: elapsed - target,
    reason: `${opts.label} breached by ${fmtH(elapsed - target)} (${fmtH(elapsed)} vs ${targetH}h target${pausedMin ? `, ${fmtH(pausedMin)} paused excluded` : ''})` };
  if (!opts.done && elapsed >= target * 0.75) return { state: 'at-risk', elapsedMin: elapsed, targetMin: target, overMin: 0,
    reason: `${opts.label} at risk: ${fmtH(elapsed)} of ${targetH}h used` };
  return { state: 'met', elapsedMin: elapsed, targetMin: target, overMin: 0,
    reason: `${opts.label} ${opts.done ? 'met' : 'on track'} (${fmtH(elapsed)} of ${targetH}h)` };
}

export function evaluate(t: Ticket, policies: Policy[], cal: Calendar, now = new Date()): Evaluation {
  if (t.status === 'cancelled') {
    const ex: Clock = { state: 'excluded', elapsedMin: null, targetMin: null, overMin: 0, reason: 'Cancelled — excluded from SLA' };
    return { overall: 'excluded', response: ex, resolution: ex, paused: false, reasons: [ex.reason] };
  }
  const pol = policies.find(p => p.priority === t.priority);
  const created = t.createdAt ? new Date(t.createdAt) : null;
  const validCreated = created && !isNaN(created.getTime()) && created <= now ? created : null;
  const pausedNow = t.status === 'paused';
  const freeze = pausedNow && t.pauseStartedAt ? new Date(t.pauseStartedAt) : now;
  const done = t.status === 'resolved' || t.status === 'closed';
  const respEnd = t.firstResponseAt ? new Date(t.firstResponseAt) : (done ? null : freeze);
  const resEnd = done ? (t.resolvedAt ? new Date(t.resolvedAt) : null) : freeze;
  const ok = (d: Date | null) => d && !isNaN(d.getTime()) ? d : null;
  const response = clock(validCreated, ok(respEnd), pol?.responseHours, 0, cal, { done: !!t.firstResponseAt, label: 'Response' });
  const resolution = clock(validCreated, ok(resEnd), pol?.resolutionHours, t.pausedMinutes, cal, { done, label: 'Resolution' });
  const rank: Record<ClockState, number> = { breach: 4, unknown: 3, 'at-risk': 2, met: 1, excluded: 0 };
  const overall = rank[response.state] >= rank[resolution.state] ? response.state : resolution.state;
  const reasons = [response.reason, resolution.reason];
  if (pausedNow) reasons.push(`Clock paused${t.pauseStartedAt ? ' since ' + t.pauseStartedAt.slice(0, 16).replace('T', ' ') : ' (pause start unknown)'}`);
  if (created && created > now) reasons.push('Created time is in the future — unknown');
  return { overall, response, resolution, paused: pausedNow, reasons };
}

export interface Summary {
  total: number; breach: number; atRisk: number; met: number; unknown: number; excluded: number; paused: number;
  attainmentPct: number | null; attainmentDenominator: number;
  aging: { bucket: string; count: number }[];
  teams: { team: string; total: number; breach: number; unknown: number; attainmentPct: number | null }[];
  breaches: { ticket: Ticket; reasons: string[] }[];
}
export function summarize(tickets: Ticket[], policies: Policy[], cal: Calendar, now = new Date()): Summary {
  const real = tickets.filter(t => !t.sample);
  const evs = real.map(t => ({ t, ev: evaluate(t, policies, cal, now) }));
  const count = (s: ClockState) => evs.filter(x => x.ev.overall === s).length;
  const finals = evs.filter(x => (x.t.status === 'resolved' || x.t.status === 'closed') && x.ev.overall !== 'unknown');
  const metFinals = finals.filter(x => x.ev.overall === 'met').length;
  const buckets = ['0–1d', '1–3d', '3–7d', '7–14d', '14d+', 'unknown age'];
  const aging = buckets.map(b => ({ bucket: b, count: 0 }));
  for (const { t } of evs) {
    if (['resolved', 'closed', 'cancelled'].includes(t.status)) continue;
    if (!t.createdAt) { aging[5].count++; continue; }
    const d = (now.getTime() - new Date(t.createdAt).getTime()) / 86400000;
    aging[d < 0 ? 5 : d < 1 ? 0 : d < 3 ? 1 : d < 7 ? 2 : d < 14 ? 3 : 4].count++;
  }
  const teamMap = new Map<string, typeof evs>();
  for (const x of evs) { const k = x.t.team || '(no team)'; teamMap.set(k, [...(teamMap.get(k) || []), x]); }
  const teams = [...teamMap.entries()].map(([team, xs]) => {
    const f = xs.filter(x => (x.t.status === 'resolved' || x.t.status === 'closed') && x.ev.overall !== 'unknown');
    return { team, total: xs.length, breach: xs.filter(x => x.ev.overall === 'breach').length,
      unknown: xs.filter(x => x.ev.overall === 'unknown').length,
      attainmentPct: f.length ? Math.round(1000 * f.filter(x => x.ev.overall === 'met').length / f.length) / 10 : null };
  }).sort((a, b) => (b.attainmentPct ?? -1) - (a.attainmentPct ?? -1) || a.breach - b.breach);
  return { total: real.length, breach: count('breach'), atRisk: count('at-risk'), met: count('met'),
    unknown: count('unknown'), excluded: count('excluded'), paused: evs.filter(x => x.ev.paused).length,
    attainmentPct: finals.length ? Math.round(1000 * metFinals / finals.length) / 10 : null,
    attainmentDenominator: finals.length, aging, teams,
    breaches: evs.filter(x => x.ev.overall === 'breach').map(x => ({ ticket: x.t, reasons: x.ev.reasons })) };
}

const ALIASES: Record<string, string[]> = {
  key: ['key', 'number', 'id', 'ticket_id', 'issue_key', 'incident_id'],
  title: ['summary', 'short_description', 'title', 'subject', 'description'],
  priority: ['priority', 'urgency', 'severity'],
  status: ['status', 'state', 'incident_state'],
  team: ['assignment_group', 'team', 'group', 'project', 'queue'],
  assignee: ['assignee', 'assigned_to', 'owner', 'agent'],
  createdAt: ['created', 'opened_at', 'created_at', 'sys_created_on', 'opened'],
  firstResponseAt: ['first_response_at', 'first_response', 'responded_at', 'firstresponse'],
  resolvedAt: ['resolutiondate', 'resolved_at', 'closed_at', 'resolved', 'closed'],
  pausedMinutes: ['paused_minutes', 'pause_minutes', 'on_hold_minutes'],
  pauseStartedAt: ['pause_started_at', 'on_hold_since', 'paused_since'],
};
const norm = (s: string) => s.trim().toLowerCase().replace(/[\s-]+/g, '_');
function pick(row: Record<string, any>, field: string): any {
  const keys = Object.keys(row);
  for (const a of ALIASES[field]) {
    const k = keys.find(x => norm(x) === a);
    if (k && row[k] !== '' && row[k] != null && !SECRET_NAME.test(k)) return row[k];
  }
  return undefined;
}
const nameOf = (v: any): string => v == null ? '' : typeof v === 'object' ? String(v.displayName ?? v.name ?? v.value ?? '') : String(v);
const hash = (s: string) => { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return h; };

export function rowToTicket(row: Record<string, any>, source: string): { ticket?: Ticket; reason?: string } {
  const flat: Record<string, any> = { ...row, ...(row.fields && typeof row.fields === 'object' ? row.fields : {}) };
  if (row.key && !flat.key) flat.key = row.key;
  const title = redact(nameOf(pick(flat, 'title')).trim());
  const key = nameOf(pick(flat, 'key')).trim();
  if (!title && !key) return { reason: 'missing title and key' };
  if (SECRET_VALUE.test(key)) return { reason: 'secret-shaped key refused' };
  const createdAt = parseTs(pick(flat, 'createdAt'));
  const pausedRaw = Number(pick(flat, 'pausedMinutes'));
  return { ticket: {
    id: uid(), key: key || `IMP-${Math.abs(hash(title + (createdAt || '')))}`, title: title || key,
    priority: mapPriority(pick(flat, 'priority')), status: mapStatus(pick(flat, 'status')),
    team: redact(nameOf(pick(flat, 'team')).trim()), assignee: redact(nameOf(pick(flat, 'assignee')).trim()),
    createdAt, firstResponseAt: parseTs(pick(flat, 'firstResponseAt')), resolvedAt: parseTs(pick(flat, 'resolvedAt')),
    pausedMinutes: isFinite(pausedRaw) && pausedRaw > 0 ? Math.round(pausedRaw) : 0,
    pauseStartedAt: parseTs(pick(flat, 'pauseStartedAt')),
    source, checkedAt: new Date().toISOString(),
  } };
}

export function parseCsv(text: string): Record<string, string>[] {
  const clean = text.replace(/^﻿/, '');
  const first = clean.split(/\r?\n/)[0] || '';
  const delim = ['\t', ';', ','].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const rows: string[][] = []; let row: string[] = [], cell = '', q = false;
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i];
    if (q) { if (c === '"') { if (clean[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"' && cell === '') q = true;
    else if (c === delim) { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [head, ...body] = rows.filter(r => r.some(c => c.trim()));
  if (!head) return [];
  return body.map(r => Object.fromEntries(head.map((h, i) => [h.trim(), (r[i] ?? '').trim()])));
}

export interface ImportResult { tickets: Ticket[]; skipped: { row: number; reason: string }[]; }
export function parseImport(text: string, source = 'import'): ImportResult {
  const t = text.trim(); let rows: any[] = [];
  if (t.startsWith('{') || t.startsWith('[')) {
    try { const j = JSON.parse(t);
      rows = Array.isArray(j) ? j : (j.issues || j.result || j.tickets || j.records || j.data || [j]);
    } catch { rows = t.split(/\r?\n/).filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }); }
  } else rows = parseCsv(t);
  const tickets: Ticket[] = [], skipped: ImportResult['skipped'] = [];
  rows.forEach((r, i) => {
    if (!r || typeof r !== 'object') { skipped.push({ row: i + 1, reason: 'not an object' }); return; }
    if ((r as any).sample === true || String((r as any).sample).toLowerCase() === 'true') { skipped.push({ row: i + 1, reason: 'sample row refused' }); return; }
    const { ticket, reason } = rowToTicket(r, source);
    if (ticket) tickets.push(ticket); else skipped.push({ row: i + 1, reason: reason || 'invalid' });
  });
  return { tickets, skipped };
}

export function mergeTickets(existing: Ticket[], incoming: Ticket[]): { tickets: Ticket[]; added: number; updated: number } {
  const out = existing.filter(t => !t.sample).map(t => ({ ...t }));
  let added = 0, updated = 0;
  for (const inc of incoming) {
    const idx = out.findIndex(t => t.key.toLowerCase() === inc.key.toLowerCase());
    if (idx >= 0) { out[idx] = { ...inc, id: out[idx].id }; updated++; }
    else { out.push(inc); added++; }
  }
  return { tickets: out, added, updated };
}

export function sampleState(now = new Date()): State {
  const at = (daysAgo: number, h = 10) => { const d = new Date(now); d.setDate(d.getDate() - daysAgo); d.setHours(h, 0, 0, 0); return d.toISOString(); };
  const mk = (p: Partial<Ticket>): Ticket => ({ id: uid(), key: 'SAMPLE-?', title: '', priority: 'P3', status: 'open',
    team: 'IT Helpdesk', assignee: '', createdAt: at(1), firstResponseAt: null, resolvedAt: null,
    pausedMinutes: 0, pauseStartedAt: null, sample: true, source: 'SAMPLE', checkedAt: now.toISOString(), ...p });
  return { policies: DEFAULT_POLICIES.map(p => ({ ...p })), calendar: { ...DEFAULT_CALENDAR }, tickets: [
    mk({ key: 'SAMPLE-1', title: 'VPN down for finance team', priority: 'P1', status: 'in-progress', createdAt: at(2, 9), assignee: 'Asha' }),
    mk({ key: 'SAMPLE-2', title: 'Laptop replacement request', priority: 'P3', status: 'resolved', createdAt: at(6, 9), firstResponseAt: at(6, 11), resolvedAt: at(4, 12), assignee: 'Ravi' }),
    mk({ key: 'SAMPLE-3', title: 'Waiting on vendor licence key', priority: 'P2', status: 'paused', createdAt: at(5, 9), firstResponseAt: at(5, 10), pausedMinutes: 600, pauseStartedAt: at(1, 10), team: 'Procurement IT' }),
    mk({ key: 'SAMPLE-4', title: 'Imported ticket with no timestamps', priority: 'unknown', status: 'open', createdAt: null }),
    mk({ key: 'SAMPLE-5', title: 'Duplicate request (cancelled)', priority: 'P4', status: 'cancelled', createdAt: at(9, 9) }),
  ] };
}

export function exportBackup(s: State): string {
  return JSON.stringify({ app: 'slawatch', version: 1, exportedAt: new Date().toISOString(),
    tickets: s.tickets.filter(t => !t.sample), policies: s.policies, calendar: s.calendar }, null, 2);
}
export function restoreBackup(text: string): State {
  const j = JSON.parse(text);
  if (!j || !Array.isArray(j.tickets)) throw new Error('Not an SLAWatch backup');
  const tickets: Ticket[] = [];
  for (const r of j.tickets) {
    if (!r || r.sample) continue;
    const { ticket } = rowToTicket({ key: r.key, title: r.title, priority: r.priority, status: r.status, team: r.team,
      assignee: r.assignee, created: r.createdAt, first_response_at: r.firstResponseAt, resolved_at: r.resolvedAt,
      paused_minutes: r.pausedMinutes, pause_started_at: r.pauseStartedAt }, 'backup');
    if (ticket) tickets.push({ ...ticket, id: typeof r.id === 'string' ? r.id : ticket.id, source: 'backup' });
  }
  const policies = Array.isArray(j.policies)
    ? j.policies.filter((p: any) => ['P1','P2','P3','P4'].includes(p.priority) && p.responseHours > 0 && p.resolutionHours > 0) : [];
  const cal = j.calendar && Array.isArray(j.calendar.workdays) && j.calendar.endHour > j.calendar.startHour ? j.calendar : DEFAULT_CALENDAR;
  return { tickets, policies: policies.length ? policies : DEFAULT_POLICIES.map(p => ({ ...p })), calendar: cal };
}

export function reportMarkdown(s: State, now = new Date()): string {
  const sum = summarize(s.tickets, s.policies, s.calendar, now);
  const lines = [`# SLAWatch report — ${now.toISOString().slice(0, 10)}`, '',
    `Attainment: **${sum.attainmentPct == null ? 'unknown (no resolved tickets with known clocks)' : sum.attainmentPct + '%'}** over ${sum.attainmentDenominator} resolved ticket(s) with known clocks. Unknown and cancelled tickets are excluded from the denominator and counted separately — never as met.`,
    '', `Breach ${sum.breach} · At risk ${sum.atRisk} · Met/on track ${sum.met} · Unknown ${sum.unknown} · Paused ${sum.paused} · Cancelled (excluded) ${sum.excluded}`, '',
    '## Team leaderboard', '', '| Team | Tickets | Breaches | Unknown | Attainment |', '|---|---|---|---|---|',
    ...sum.teams.map(t => `| ${esc(t.team)} | ${t.total} | ${t.breach} | ${t.unknown} | ${t.attainmentPct == null ? 'unknown' : t.attainmentPct + '%'} |`),
    '', '## Aging (open)', '', ...sum.aging.map(a => `- ${a.bucket}: ${a.count}`),
    '', '## Breaches and reasons', ''];
  if (!sum.breaches.length) lines.push('No breaches in real (non-sample) data.');
  for (const b of sum.breaches) lines.push(`- **${esc(b.ticket.key)}** ${esc(b.ticket.title)} (${b.ticket.priority}, ${esc(b.ticket.team || 'no team')}): ${b.reasons.map(esc).join('; ')}`);
  lines.push('', '_Sample data excluded. Business-hours calendar Mon–Fri 09:00–17:00 local unless changed; paused time excluded from resolution clock._');
  return lines.join('\n');
}
