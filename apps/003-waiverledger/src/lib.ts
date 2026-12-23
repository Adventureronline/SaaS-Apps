// WaiverLedger core logic — pure, tested, no network.
// It documents security-exception decisions; it never decides risk
// acceptance and gives no compliance advice. Lint flags are prompts
// for a human reviewer, not verdicts.

export type Status = 'draft' | 'pending' | 'approved' | 'expired' | 'closed' | 'rejected';

export interface HistoryEntry { at: string; actor: string; note: string }

export interface Waiver {
  id: string;              // register id, e.g. "EXC-2026-014" (user-facing)
  title: string;
  policyRef: string;       // policy / control reference, e.g. "CIS 5.4 · MFA for admins"
  assetScope: string;      // asset / scope the exception covers
  reason: string;
  riskOwner: string;
  requester: string;
  approver: string;
  grantedDate: string;     // ISO yyyy-mm-dd or ''
  expiryDate: string;      // ISO yyyy-mm-dd or '' (flagged by lint)
  compensatingControls: string;
  status: Status;
  renewalOf: string;       // id of the waiver this renews, '' if original
  evidenceLinks: string;   // one URL per line
  notes: string;
  inherentLikelihood: number; // 1..5
  inherentImpact: number;     // 1..5
  residualLikelihood: number; // 1..5, after compensating controls
  residualImpact: number;     // 1..5
  history: HistoryEntry[];
  outcome: string;       // '' | revoked | withdrawn | remediated | superseded (when closed)
  needsReapproval: boolean; // material edit after approval
  sample?: boolean;
  createdAt: string;
  updatedAt: string;
}

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
export const todayISO = (now = new Date()) => now.toISOString().slice(0, 10);
export const nowStamp = () => new Date().toISOString();

export function daysUntil(toISO: string, fromISO = todayISO()): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(toISO)) return null;
  const a = Date.parse(fromISO + 'T00:00:00Z');
  const b = Date.parse(toISO + 'T00:00:00Z');
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  // Reject impossible dates like 2026-02-31 that Date.parse rolls over.
  if (new Date(b).toISOString().slice(0, 10) !== toISO) return null;
  return Math.round((b - a) / 86400000);
}

export const isOpen = (w: Pick<Waiver, 'status'>) =>
  w.status === 'draft' || w.status === 'pending' || w.status === 'approved' || w.status === 'expired';

/** Effective status: an approved waiver past expiry reads as expired even
 *  if nobody updated the register — that gap is exactly what lint catches. */
export function effectiveStatus(w: Waiver, fromISO = todayISO()): Status {
  if (w.status === 'approved') {
    const d = daysUntil(w.expiryDate, fromISO);
    if (d !== null && d < 0) return 'expired';
  }
  return w.status;
}

export type Band = 'overdue' | 'critical' | 'soon' | 'watch' | 'calm' | 'nodate' | 'closed';
export function bandFor(w: Waiver, fromISO = todayISO()): Band {
  const st = effectiveStatus(w, fromISO);
  if (st === 'closed' || st === 'rejected') return 'closed';
  const d = daysUntil(w.expiryDate, fromISO);
  if (d === null) return 'nodate';
  if (d < 0) return 'overdue';
  if (d <= 30) return 'critical';
  if (d <= 90) return 'soon';
  if (d <= 365) return 'watch';
  return 'calm';
}
export const BAND_LABEL: Record<Band, string> = {
  overdue: 'Expired, still open', critical: '≤30 days', soon: '≤90 days',
  watch: '≤1 year', calm: 'Calm', nodate: 'No expiry set', closed: 'Closed / rejected',
};

export function expiryText(w: Pick<Waiver, 'expiryDate'>, fromISO = todayISO()): string {
  const d = daysUntil(w.expiryDate, fromISO);
  if (d === null) return 'no expiry date';
  if (d === 0) return 'expires today';
  if (d === 1) return 'expires tomorrow';
  if (d > 1) return `${d} days to expiry`;
  if (d === -1) return 'expired yesterday';
  return `expired ${-d} days ago`;
}

// ---------- risk scoring ----------

export const clamp15 = (n: number) => Math.min(5, Math.max(1, Math.round(Number(n) || 1)));
export const riskScore = (likelihood: number, impact: number) => clamp15(likelihood) * clamp15(impact);

export type RiskLevel = 'low' | 'medium' | 'high' | 'critical';
export function riskLevel(score: number): RiskLevel {
  if (score >= 20) return 'critical';
  if (score >= 12) return 'high';
  if (score >= 6) return 'medium';
  return 'low';
}
export const inherentScore = (w: Waiver) => riskScore(w.inherentLikelihood, w.inherentImpact);
export const residualScore = (w: Waiver) => riskScore(w.residualLikelihood, w.residualImpact);

// ---------- renewal chains ----------

/** How many renewals deep this record sits (0 = original). Cycle-safe. */
export function renewalChainLength(w: Waiver, all: Waiver[]): number {
  const byId = new Map(all.map(x => [x.id, x]));
  let depth = 0; let cur: Waiver | undefined = w; const seen = new Set<string>();
  while (cur && cur.renewalOf && byId.has(cur.renewalOf) && !seen.has(cur.id)) {
    seen.add(cur.id); depth++; cur = byId.get(cur.renewalOf);
    if (depth > 50) break;
  }
  return depth;
}

// ---------- governance lint ----------

export type LintCode =
  | 'expired-open' | 'expiring-soon' | 'missing-approver' | 'four-eyes'
  | 'missing-compensating' | 'missing-expiry' | 'repeat-renewal' | 'residual-high'
  | 'missing-owner' | 'expiry-before-granted'
  | 'effectively-permanent' | 'authority-check' | 'self-approval-owner'
  | 'future-grant' | 'renewal-gap' | 'unproven-controls' | 'implausible-scoring'
  | 'unbounded-scope' | 'duplicate-overlap' | 'stale-basis' | 'reapproval-needed';

export interface LintFlag { code: LintCode; severity: 1 | 2 | 3; label: string; detail: string }
// severity: 3 = act now, 2 = fix before review, 1 = tidy

const norm = (s: string) => s.trim().toLowerCase();

export function lintWaiver(w: Waiver, all: Waiver[], fromISO = todayISO()): LintFlag[] {
  const flags: LintFlag[] = [];
  const st = effectiveStatus(w, fromISO);
  const open = isOpen(w);
  const d = daysUntil(w.expiryDate, fromISO);

  if (open && d !== null && d < 0 && (w.status === 'approved' || w.status === 'expired'))
    flags.push({ code: 'expired-open', severity: 3, label: 'Expired but still open',
      detail: `Expiry ${w.expiryDate} passed ${-d} day(s) ago and the record was never closed or renewed.` });
  if (open && d !== null && d >= 0 && d <= 30 && w.status === 'approved')
    flags.push({ code: 'expiring-soon', severity: 2, label: 'Expiring within 30 days',
      detail: `Expires ${w.expiryDate} (${d} day(s)). Renewal or closure decision needed.` });
  if ((w.status === 'approved' || w.status === 'pending') && !w.approver.trim())
    flags.push({ code: 'missing-approver', severity: 3, label: 'Missing approver',
      detail: 'No approver recorded — an exception without a named approver is not an approved decision.' });
  if (w.approver.trim() && w.requester.trim() && norm(w.approver) === norm(w.requester))
    flags.push({ code: 'four-eyes', severity: 3, label: 'Approver = requester',
      detail: 'Four-eyes violation: the same person requested and approved this exception.' });
  if (open && !w.compensatingControls.trim())
    flags.push({ code: 'missing-compensating', severity: 2, label: 'No compensating controls',
      detail: 'Nothing recorded that reduces the risk while the control is waived.' });
  if (open && d === null)
    flags.push({ code: 'missing-expiry', severity: 3, label: 'No expiry date',
      detail: 'Open-ended exceptions become permanent. Set a review/expiry date.' });
  const chain = renewalChainLength(w, all);
  if (open && chain >= 2)
    flags.push({ code: 'repeat-renewal', severity: 2, label: `Renewed ${chain} times`,
      detail: 'Repeated renewals suggest the underlying control gap is permanent — fix the control or accept formally at a higher level.' });
  if (open && residualScore(w) >= 12)
    flags.push({ code: 'residual-high', severity: 3, label: `Residual risk ${residualScore(w)} (${riskLevel(residualScore(w))})`,
      detail: 'Risk stays high even after compensating controls. Escalate the decision; do not quietly renew.' });
  if (open && !w.riskOwner.trim())
    flags.push({ code: 'missing-owner', severity: 1, label: 'Missing risk owner',
      detail: 'Nobody named as owning this risk.' });
  const g = daysUntil(w.grantedDate, fromISO);
  if (g !== null && d !== null && d < g)
    flags.push({ code: 'expiry-before-granted', severity: 2, label: 'Expiry before granted date',
      detail: `Granted ${w.grantedDate} but expires ${w.expiryDate} — check the dates.` });
  // --- Claude security-review rules (feasible v1 subset) ---
  const granted = daysUntil(w.grantedDate, fromISO);
  const termDays = (g !== null && d !== null) ? d - g : null;
  const maxTerm = residualScore(w) >= 12 ? 90 : residualScore(w) >= 6 ? 180 : 365;
  if (open && termDays !== null && termDays > maxTerm)
    flags.push({ code: 'effectively-permanent', severity: 2, label: 'Term beyond risk-tier maximum',
      detail: `Granted term is ${termDays} days; configured maximum for this residual risk is ${maxTerm} days. Shorten or escalate.` });
  if (open && chain >= 1) {
    const byId = new Map(all.map(x => [x.id, x])); let root = w; const seen = new Set<string>();
    while (root.renewalOf && byId.has(root.renewalOf) && !seen.has(root.id)) { seen.add(root.id); root = byId.get(root.renewalOf)!; }
    const rootAge = daysUntil(fromISO, root.grantedDate || root.createdAt.slice(0,10));
    if (rootAge !== null && rootAge > 365)
      flags.push({ code: 'effectively-permanent', severity: 2, label: 'Exception older than 12 months across renewals',
        detail: `Original grant ${root.grantedDate || root.createdAt.slice(0,10)}; cumulative age ${rootAge} days. This is effectively permanent — fix the control or re-justify from scratch.` });
    const parent = byId.get(w.renewalOf);
    if (parent && w.grantedDate && parent.expiryDate && w.grantedDate > parent.expiryDate)
      flags.push({ code: 'renewal-gap', severity: 2, label: 'Renewal granted after lapse',
        detail: `Previous waiver expired ${parent.expiryDate}; this renewal was granted ${w.grantedDate}. The gap period was uncovered — record it, do not backdate.` });
  }
  if (open && granted !== null && granted > 0)
    flags.push({ code: 'future-grant', severity: 2, label: 'Future-dated grant',
      detail: `Granted date ${w.grantedDate} is in the future; this exception is not yet active.` });
  if (w.approver.trim() && w.riskOwner.trim() && norm(w.approver) === norm(w.riskOwner))
    flags.push({ code: 'self-approval-owner', severity: 3, label: 'Approver = risk owner',
      detail: 'Hidden self-approval: the risk owner approved their own exception.' });
  if (w.status === 'approved' && residualScore(w) >= 12 && w.approver.trim()
      && !/(ciso|chief|director|vp|vice president|head of|senior manager|principal)/i.test(w.approver))
    flags.push({ code: 'authority-check', severity: 2, label: 'Check approval authority',
      detail: 'High/critical residual risk: confirm the approver role is senior enough under your authority matrix (title heuristic only).' });
  if (open && w.compensatingControls.trim() && (w.compensatingControls.trim().length < 25
      || /^(tbd|n\/?a|none|monitoring|awareness|training|firewall)\.?$/i.test(w.compensatingControls.trim())))
    flags.push({ code: 'unproven-controls', severity: 2, label: 'Compensating controls look unproven',
      detail: 'Controls text is vague or very short, with no owner/evidence. Name the control, its owner, and how it is verified.' });
  if (open && w.compensatingControls.trim() && !w.evidenceLinks.trim())
    flags.push({ code: 'unproven-controls', severity: 1, label: 'No evidence linked for controls',
      detail: 'Compensating controls claimed but no evidence link recorded.' });
  if (residualScore(w) > inherentScore(w))
    flags.push({ code: 'implausible-scoring', severity: 2, label: 'Residual risk exceeds inherent',
      detail: `Residual ${residualScore(w)} > inherent ${inherentScore(w)} — controls cannot increase risk; re-score.` });
  if (open && residualScore(w) < inherentScore(w) && !w.compensatingControls.trim())
    flags.push({ code: 'implausible-scoring', severity: 2, label: 'Risk drops with no controls',
      detail: 'Residual score is lower than inherent but no compensating controls are recorded to justify the drop.' });
  if (open && /\b(all systems|entire (estate|network|company)|everything|all assets|company-wide|organisation-wide|organization-wide)\b/i.test(w.assetScope))
    flags.push({ code: 'unbounded-scope', severity: 2, label: 'Unbounded scope',
      detail: 'Scope reads as everything. Bound it to named assets/systems so the exception can be reviewed.' });
  if (open && w.policyRef.trim() && w.assetScope.trim()) {
    const dup = all.find(x => x.id !== w.id && isOpen(x)
      && norm(x.policyRef) === norm(w.policyRef) && norm(x.assetScope) === norm(w.assetScope));
    if (dup) flags.push({ code: 'duplicate-overlap', severity: 1, label: 'Possible duplicate / overlap',
      detail: `${dup.id} covers the same policy and scope. Merge or differentiate.` });
  }
  if (w.status === 'approved' && granted !== null && granted < -180 && d !== null && d > 90)
    flags.push({ code: 'stale-basis', severity: 1, label: 'Stale basis',
      detail: 'Approved over 180 days ago with long term remaining — confirm the original justification still holds.' });
  if (w.needsReapproval && w.status === 'approved')
    flags.push({ code: 'reapproval-needed', severity: 3, label: 'Material edit after approval',
      detail: 'Record was materially edited after approval. It needs a fresh approval decision; the old approval does not cover the new text.' });
  return flags.sort((a, b) => b.severity - a.severity);
}

export interface AgendaItem { waiver: Waiver; flags: LintFlag[]; topSeverity: number }
export function reviewAgenda(all: Waiver[], fromISO = todayISO()): AgendaItem[] {
  return all
    .map(waiver => { const flags = lintWaiver(waiver, all, fromISO);
      return { waiver, flags, topSeverity: flags.length ? flags[0].severity : 0 }; })
    .filter(x => x.flags.length > 0)
    .sort((a, b) => b.topSeverity - a.topSeverity
      || (daysUntil(a.waiver.expiryDate, fromISO) ?? 9999) - (daysUntil(b.waiver.expiryDate, fromISO) ?? 9999)
      || residualScore(b.waiver) - residualScore(a.waiver));
}

// ---------- import: CSV + Markdown pipe tables ----------

export interface ImportRow {
  id: string; title: string; policyRef: string; assetScope: string; reason: string;
  riskOwner: string; requester: string; approver: string; grantedDate: string;
  expiryDate: string; compensatingControls: string; status: Status; notes: string;
}
const blankRow = (): ImportRow => ({ id: '', title: '', policyRef: '', assetScope: '', reason: '',
  riskOwner: '', requester: '', approver: '', grantedDate: '', expiryDate: '',
  compensatingControls: '', status: 'pending', notes: '' });

const HEADER_ALIASES: Record<string, keyof ImportRow> = {
  id: 'id', 'exception id': 'id', ref: 'id', reference: 'id', 'waiver id': 'id',
  title: 'title', name: 'title', exception: 'title', summary: 'title',
  policy: 'policyRef', control: 'policyRef', 'policy/control': 'policyRef', 'policy ref': 'policyRef',
  'control ref': 'policyRef', 'policy reference': 'policyRef', 'control reference': 'policyRef',
  asset: 'assetScope', scope: 'assetScope', 'asset/scope': 'assetScope', system: 'assetScope',
  reason: 'reason', justification: 'reason', rationale: 'reason',
  owner: 'riskOwner', 'risk owner': 'riskOwner',
  requester: 'requester', requestedby: 'requester', 'requested by': 'requester',
  approver: 'approver', approvedby: 'approver', 'approved by': 'approver',
  granted: 'grantedDate', 'granted date': 'grantedDate', 'start date': 'grantedDate', 'approval date': 'grantedDate',
  expires: 'expiryDate', expiry: 'expiryDate', 'expiry date': 'expiryDate', 'expiration date': 'expiryDate',
  'review date': 'expiryDate', 'valid until': 'expiryDate',
  'compensating controls': 'compensatingControls', compensating: 'compensatingControls',
  mitigation: 'compensatingControls', mitigations: 'compensatingControls',
  status: 'status', notes: 'notes', note: 'notes', comments: 'notes',
};

export function normalizeDate(raw: string): string {
  const s = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return daysUntil(s, '2000-01-01') !== null ? s : '';
  const m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/); // dd/mm/yyyy or mm/dd/yyyy — assume dd/mm if first > 12, else keep ambiguous as dd/mm (documented)
  if (m) {
    const [, a, b, y] = m;
    const dd = Number(a) > 12 ? a : a; const mm = b;
    const iso = `${y}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}`;
    return daysUntil(iso, '2000-01-01') !== null ? iso : '';
  }
  const t = Date.parse(s);
  return Number.isNaN(t) ? '' : new Date(t).toISOString().slice(0, 10);
}

function rowFromCells(headers: string[], cells: string[]): ImportRow | null {
  const row = blankRow(); let mapped = 0;
  headers.forEach((h, i) => {
    const key = HEADER_ALIASES[h.trim().toLowerCase()];
    if (!key) return;
    const val = (cells[i] ?? '').trim();
    if (key === 'status') {
      const st = val.toLowerCase();
      if (['draft', 'pending', 'approved', 'expired', 'closed', 'rejected'].includes(st)) row.status = st as Status;
    } else if (key === 'grantedDate' || key === 'expiryDate') row[key] = normalizeDate(val);
    else (row as unknown as Record<string, string>)[key] = val;
    mapped++;
  });
  if (!mapped || (!row.title && !row.policyRef && !row.id)) return null;
  if (!row.title) row.title = row.policyRef || row.id || 'Imported exception';
  return row;
}

/** Minimal RFC4180-ish CSV parser: quoted cells, escaped quotes, CRLF. */
export function parseCsvCells(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = ''; rows.push(row); row = [];
    } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(c => c.trim() !== ''));
}

export function parseCsvImport(text: string): ImportRow[] {
  const cells = parseCsvCells(text);
  if (cells.length < 2) return [];
  const headers = cells[0];
  return cells.slice(1).map(c => rowFromCells(headers, c)).filter((r): r is ImportRow => r !== null);
}

/** Markdown pipe table: | id | policy | ... | with a |---|---| separator row. */
export function parseMarkdownTable(text: string): ImportRow[] {
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(l => l.startsWith('|'));
  if (lines.length < 2) return [];
  const split = (l: string) => l.replace(/^\||\|$/g, '').split('|').map(c => c.trim().replace(/\\\|/g, '|'));
  const headers = split(lines[0]);
  const body = lines.slice(1).filter(l => !/^\|?[\s:|-]+\|?$/.test(l) || /[a-zA-Z]/.test(l.replace(/[-|: ]/g, '')));
  return body.map(l => rowFromCells(headers, split(l))).filter((r): r is ImportRow => r !== null);
}

export function detectAndParseImport(text: string): { kind: 'csv' | 'markdown'; rows: ImportRow[] } {
  const firstDataLine = text.split(/\r?\n/).find(l => l.trim()) ?? '';
  if (firstDataLine.trim().startsWith('|')) return { kind: 'markdown', rows: parseMarkdownTable(text) };
  return { kind: 'csv', rows: parseCsvImport(text) };
}

// ---------- export ----------

const CSV_COLS = ['id', 'title', 'policyRef', 'assetScope', 'reason', 'riskOwner', 'requester',
  'approver', 'grantedDate', 'expiryDate', 'compensatingControls', 'status', 'renewalOf',
  'inherentLikelihood', 'inherentImpact', 'residualLikelihood', 'residualImpact', 'notes'] as const;
const csvCell = (v: string) => {
  const safe = /^[=+\-@\t\r]/.test(v) ? "'" + v : v; // neutralize spreadsheet formula injection
  return /[",\n]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
};
const CSV_HEADER: Record<string, string> = { policyRef: 'policy', assetScope: 'asset', riskOwner: 'risk owner',
  grantedDate: 'granted', expiryDate: 'expires', compensatingControls: 'compensating controls',
  renewalOf: 'renewal of', inherentLikelihood: 'inherent likelihood', inherentImpact: 'inherent impact',
  residualLikelihood: 'residual likelihood', residualImpact: 'residual impact' };

export function toCsv(items: Waiver[]): string {
  const lines = [CSV_COLS.map(c => CSV_HEADER[c] ?? c).join(',')];
  for (const w of items) lines.push(CSV_COLS.map(c => csvCell(String(w[c] ?? ''))).join(','));
  return lines.join('\n') + '\n';
}

// ---------- record factory / actions ----------

export function newWaiver(partial: Partial<Waiver> = {}): Waiver {
  const now = nowStamp();
  return {
    id: partial.id ?? '', title: '', policyRef: '', assetScope: '', reason: '',
    riskOwner: '', requester: '', approver: '', grantedDate: '', expiryDate: '',
    compensatingControls: '', status: 'draft', renewalOf: '', evidenceLinks: '', notes: '',
    inherentLikelihood: 3, inherentImpact: 3, residualLikelihood: 2, residualImpact: 3,
    history: [], outcome: '', needsReapproval: false, createdAt: now, updatedAt: now, ...partial,
  };
}

export function nextRegisterId(all: Waiver[], year = new Date().getFullYear()): string {
  const prefix = `EXC-${year}-`;
  const max = all.reduce((m, w) => {
    const hit = w.id.match(new RegExp(`^EXC-${year}-(\\d+)$`));
    return hit ? Math.max(m, Number(hit[1])) : m;
  }, 0);
  return prefix + String(max + 1).padStart(3, '0');
}

function withHistory(w: Waiver, actor: string, note: string): Waiver {
  return { ...w, updatedAt: nowStamp(),
    history: [...w.history, { at: nowStamp(), actor: actor || '—', note }] };
}

export function approveWaiver(w: Waiver, actor: string, date = todayISO()): Waiver {
  return withHistory({ ...w, status: 'approved', needsReapproval: false, approver: w.approver || actor,
    grantedDate: w.grantedDate || date }, actor, `Approved on ${date}. Policy ref at approval: ${w.policyRef || '(none recorded)'}. Recorded approval only — identity not verified by this app.`);
}
export function rejectWaiver(w: Waiver, actor: string, date = todayISO()): Waiver {
  return withHistory({ ...w, status: 'rejected' }, actor, `Rejected on ${date}.`);
}
export function closeWaiver(w: Waiver, actor: string, date = todayISO(), note = 'Closed.', outcome = ''): Waiver {
  return withHistory({ ...w, status: 'closed', outcome }, actor, `${note} (${date})`);
}

/** Renewal: returns [supersededOld, freshNew]. New record links back via
 *  renewalOf, starts pending (needs a fresh approval decision), keeps the
 *  risk picture and compensating controls for re-examination. */
export function renewWaiver(old: Waiver, all: Waiver[], actor: string,
  newExpiry: string, date = todayISO()): [Waiver, Waiver] {
  const fresh = newWaiver({
    id: nextRegisterId(all), title: old.title, policyRef: old.policyRef,
    assetScope: old.assetScope, reason: old.reason, riskOwner: old.riskOwner,
    requester: old.requester, approver: '', grantedDate: '', expiryDate: newExpiry,
    compensatingControls: old.compensatingControls, status: 'pending',
    renewalOf: old.id, evidenceLinks: old.evidenceLinks, notes: old.notes,
    inherentLikelihood: old.inherentLikelihood, inherentImpact: old.inherentImpact,
    residualLikelihood: old.residualLikelihood, residualImpact: old.residualImpact,
    history: [{ at: nowStamp(), actor: actor || '—',
      note: `Renewal of ${old.id} created on ${date}; awaiting fresh approval.` }],
  });
  const superseded = withHistory({ ...old, status: 'closed', outcome: 'superseded' }, actor,
    `Superseded by renewal ${fresh.id} on ${date}.`);
  return [superseded, fresh];
}

export function sampleWaivers(fromISO = todayISO()): Waiver[] {
  const shift = (days: number) => {
    const t = Date.parse(fromISO + 'T00:00:00Z') + days * 86400000;
    return new Date(t).toISOString().slice(0, 10);
  };
  const mk = (p: Partial<Waiver>) => newWaiver({ sample: true,
    history: [{ at: nowStamp(), actor: 'Sample', note: 'Sample record — clear in Vault.' }], ...p });
  return [
    mk({ id: 'EXC-SAMPLE-1', title: 'Sample: Legacy VPN without MFA for vendor access',
      policyRef: 'POL-AC-04 · MFA for remote access', assetScope: 'Vendor VPN gateway (legacy)',
      reason: 'Vendor appliance cannot do modern MFA until contract renewal.',
      riskOwner: 'Network Lead', requester: 'A. Requester', approver: 'CISO Office',
      grantedDate: shift(-200), expiryDate: shift(-12), status: 'approved',
      compensatingControls: 'Source-IP allowlist, jump host with session recording, weekly log review.',
      inherentLikelihood: 4, inherentImpact: 4, residualLikelihood: 2, residualImpact: 4 }),
    mk({ id: 'EXC-SAMPLE-2', title: 'Sample: Unpatched database pending vendor fix',
      policyRef: 'POL-VM-02 · Critical patches within 30 days', assetScope: 'Billing DB cluster',
      reason: 'Vendor patch breaks replication; fix promised next release.',
      riskOwner: 'DBA Lead', requester: 'B. Engineer', approver: 'B. Engineer',
      grantedDate: shift(-60), expiryDate: shift(18), status: 'approved',
      compensatingControls: '', inherentLikelihood: 3, inherentImpact: 5,
      residualLikelihood: 3, residualImpact: 5 }),
    mk({ id: 'EXC-SAMPLE-3', title: 'Sample: Shared admin account on lab rigs',
      policyRef: 'POL-AC-01 · Unique admin accounts', assetScope: 'Hardware test lab (isolated VLAN)',
      reason: 'Test rigs ship with a fixed admin account; lab is network-isolated.',
      riskOwner: 'Lab Manager', requester: 'C. Technician', approver: 'IT Security Manager',
      grantedDate: shift(-30), expiryDate: shift(240), status: 'approved',
      compensatingControls: 'Isolated VLAN, no internet route, monthly access review.',
      inherentLikelihood: 2, inherentImpact: 3, residualLikelihood: 1, residualImpact: 3 }),
  ];
}
