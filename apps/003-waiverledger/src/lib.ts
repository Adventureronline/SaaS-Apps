// WaiverDesk (formerly WaiverLedger) core logic — pure and tested. Network
// access happens only through injected fetchers on explicit user action
// (evidence-link liveness, CISA KEV check); nothing here auto-approves.
// It documents security-exception decisions; it never decides risk
// acceptance and gives no compliance advice. Lint flags are prompts
// for a human reviewer, not verdicts. Unknown is never pass/fail/0.

export type Status = 'draft' | 'pending' | 'approved' | 'expired' | 'closed' | 'rejected';

export const KEV_FEED_URL =
  'https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json';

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
  cveIds: string;          // CVE ids this waiver relates to, space/comma separated
  evidenceLinks: string;   // one http(s) URL per line (other schemes stripped)
  notes: string;
  // 1..5, or null = unknown / not assessed. Missing inputs are NEVER
  // clamped to the lowest (or any) score.
  inherentLikelihood: number | null;
  inherentImpact: number | null;
  residualLikelihood: number | null; // after compensating controls
  residualImpact: number | null;
  history: HistoryEntry[];
  outcome: string;       // '' | revoked | withdrawn | remediated | superseded (when closed)
  needsReapproval: boolean; // material edit after approval
  /** false = risk not assessed; scores read unknown even if a legacy
   *  record still carries placeholder numbers. */
  riskScored?: boolean;
  /** Set when a CISA KEV check matched this waiver's CVE(s). Flagged for
   *  re-approval; never auto-approved/closed, never auto-cleared. */
  kevCveIds?: string[];
  kevCheckedAt?: string;   // ISO timestamp of the KEV check that flagged it
  kevSource?: string;      // feed URL the match came from
  sample?: boolean;
  createdAt: string;
  updatedAt: string;
}

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
/** Local calendar date (not UTC): "expires today" must match the user's day. */
export const todayISO = (now = new Date()) =>
  `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
export const nowStamp = () => new Date().toISOString();

export function daysUntil(toISO: string, fromISO = todayISO()): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(toISO)) return null;
  const a = Date.parse(fromISO + 'T00:00:00Z');
  const b = Date.parse(toISO + 'T00:00:00Z');
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  // Reject impossible dates like 2026-02-31 that Date.parse rolls over.
  if (new Date(b).toISOString().slice(0, 10) !== toISO) return null;
  if (new Date(a).toISOString().slice(0, 10) !== fromISO) return null;
  return Math.round((b - a) / 86400000);
}

export const isOpen = (w: Pick<Waiver, 'status'>) =>
  w.status === 'draft' || w.status === 'pending' || w.status === 'approved' || w.status === 'expired';

/** Effective status: any open waiver (draft/pending/approved) past its
 *  expiry reads as expired even if nobody updated the register — that gap
 *  is exactly what lint catches. Closed/rejected history is unchanged. */
export function effectiveStatus(w: Waiver, fromISO = todayISO()): Status {
  if (w.status === 'approved' || w.status === 'pending' || w.status === 'draft') {
    const d = daysUntil(w.expiryDate, fromISO);
    if (d !== null && d < 0) return 'expired';
  }
  return w.status;
}

/** Status counts by *effective* status (pending/draft past expiry count as
 *  expired). Samples are excluded by default so demo data never inflates
 *  real totals; pass includeSamples only for a labelled sample view. */
export function statusCounts(items: Waiver[], fromISO = todayISO(),
  includeSamples = false): Record<Status, number> {
  const counts: Record<Status, number> = { draft: 0, pending: 0, approved: 0,
    expired: 0, closed: 0, rejected: 0 };
  for (const w of items) {
    if (w.sample && !includeSamples) continue;
    counts[effectiveStatus(w, fromISO)]++;
  }
  return counts;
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
/** A valid risk input is an integer 1..5; anything else is unknown. */
export const validRiskInput = (n: unknown): number | null =>
  typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 5 ? n : null;
/** Score, or null (unknown) when either input is missing/invalid. Missing
 *  inputs are never clamped to 1 (lowest) or defaulted to a middle value. */
export function riskScore(likelihood: number | null, impact: number | null): number | null {
  const l = validRiskInput(likelihood); const i = validRiskInput(impact);
  return l === null || i === null ? null : l * i;
}

export type RiskLevel = 'low' | 'medium' | 'high' | 'critical' | 'unknown';
export function riskLevel(score: number | null): RiskLevel {
  if (score === null || !Number.isFinite(score)) return 'unknown';
  if (score >= 20) return 'critical';
  if (score >= 12) return 'high';
  if (score >= 6) return 'medium';
  return 'low';
}
export const riskKnown = (w: Waiver) => w.riskScored !== false
  && [w.inherentLikelihood, w.inherentImpact, w.residualLikelihood, w.residualImpact]
    .every(v => validRiskInput(v) !== null);
export const inherentScore = (w: Waiver): number | null =>
  w.riskScored === false ? null : riskScore(w.inherentLikelihood, w.inherentImpact);
export const residualScore = (w: Waiver): number | null =>
  w.riskScored === false ? null : riskScore(w.residualLikelihood, w.residualImpact);
export const riskText = (score: number | null) =>
  score === null ? 'unknown (not scored)' : `${score} (${riskLevel(score)})`;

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
  | 'unbounded-scope' | 'duplicate-overlap' | 'stale-basis' | 'reapproval-needed'
  | 'incomplete-record' | 'unscored-risk' | 'kev-listed';

export interface LintFlag { code: LintCode; severity: 1 | 2 | 3; label: string; detail: string }
// severity: 3 = act now, 2 = fix before review, 1 = tidy

const norm = (s: string) => s.trim().toLowerCase();

export function lintWaiver(w: Waiver, all: Waiver[], fromISO = todayISO()): LintFlag[] {
  const flags: LintFlag[] = [];
  // Closed/rejected records are history: linting them forever would bury the
  // live agenda under decisions already taken.
  if (w.status === 'closed' || w.status === 'rejected') return flags;
  const open = isOpen(w);
  const d = daysUntil(w.expiryDate, fromISO);

  if (open && d !== null && d < 0)
    flags.push({ code: 'expired-open', severity: w.status === 'draft' ? 2 : 3,
      label: 'Expired but still open',
      detail: `Expiry ${w.expiryDate} passed ${-d} day(s) ago and the record was never closed or renewed. The exception is not in force.` });
  if (open && d !== null && d >= 0 && d <= 30 && (w.status === 'approved' || w.status === 'pending'))
    flags.push({ code: 'expiring-soon', severity: 2, label: 'Expiring within 30 days',
      detail: `Expires ${w.expiryDate} (${d} day(s)). Renewal or closure decision needed.` });
  const missingBits = [
    !w.title.trim() && 'title', !w.policyRef.trim() && 'policy/control ref',
    !w.assetScope.trim() && 'asset/scope', !w.reason.trim() && 'reason',
  ].filter(Boolean) as string[];
  if (open && missingBits.length)
    flags.push({ code: 'incomplete-record', severity: 1, label: 'Incomplete record',
      detail: `Missing ${missingBits.join(', ')} — a reviewer cannot tell what was waived or why.` });
  if (open && !riskKnown(w))
    flags.push({ code: 'unscored-risk', severity: 2, label: 'Risk unknown — not scored yet',
      detail: 'One or more risk inputs are missing, so risk reads unknown (not low, not zero). Score inherent and residual likelihood/impact.' });
  if (open && w.kevCveIds?.length)
    flags.push({ code: 'kev-listed', severity: 3, label: `CVE in CISA KEV: ${w.kevCveIds.join(', ')}`,
      detail: `This waiver's CVE entered the CISA Known Exploited Vulnerabilities catalog (source: ${w.kevSource || KEV_FEED_URL}; checked ${w.kevCheckedAt || 'unknown time'}). Reopened for re-approval — the original approval does not cover known-exploited risk. Nothing was auto-approved or auto-closed.` });
  if ((w.status === 'approved' || w.status === 'pending' || w.status === 'expired') && !w.approver.trim())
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
  const res = residualScore(w); const inh = inherentScore(w);
  if (open && res !== null && res >= 12)
    flags.push({ code: 'residual-high', severity: 3, label: `Residual risk ${res} (${riskLevel(res)})`,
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
  const maxTerm = res === null ? null : res >= 12 ? 90 : res >= 6 ? 180 : 365;
  if (open && termDays !== null && maxTerm !== null && termDays > maxTerm)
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
  if (w.status === 'approved' && res !== null && res >= 12 && w.approver.trim()
      && !/\b(ciso|chief|director|vp|vice president|head of|senior manager|principal)\b/i.test(w.approver))
    flags.push({ code: 'authority-check', severity: 2, label: 'Check approval authority',
      detail: 'High/critical residual risk: confirm the approver role is senior enough under your authority matrix (title heuristic only).' });
  if (open && w.compensatingControls.trim() && (w.compensatingControls.trim().length < 25
      || /^(tbd|n\/?a|none|monitoring|awareness|training|firewall)\.?$/i.test(w.compensatingControls.trim())))
    flags.push({ code: 'unproven-controls', severity: 2, label: 'Compensating controls look unproven',
      detail: 'Controls text is vague or very short, with no owner/evidence. Name the control, its owner, and how it is verified.' });
  if (open && w.compensatingControls.trim() && !w.evidenceLinks.trim())
    flags.push({ code: 'unproven-controls', severity: 1, label: 'No evidence linked for controls',
      detail: 'Compensating controls claimed but no evidence link recorded.' });
  if (res !== null && inh !== null && res > inh)
    flags.push({ code: 'implausible-scoring', severity: 2, label: 'Residual risk exceeds inherent',
      detail: `Residual ${res} > inherent ${inh} — controls cannot increase risk; re-score.` });
  if (open && res !== null && inh !== null && res < inh && !w.compensatingControls.trim())
    flags.push({ code: 'implausible-scoring', severity: 2, label: 'Risk drops with no controls',
      detail: 'Residual score is lower than inherent but no compensating controls are recorded to justify the drop.' });
  if (open && /\b(all systems|entire (estate|network|company)|everything|all assets|company-wide|organisation-wide|organization-wide)\b/i.test(w.assetScope))
    flags.push({ code: 'unbounded-scope', severity: 2, label: 'Unbounded scope',
      detail: 'Scope reads as everything. Bound it to named assets/systems so the exception can be reviewed.' });
  if (open && w.policyRef.trim() && w.assetScope.trim()) {
    // A pending renewal legitimately overlaps its still-in-force original.
    const dup = all.find(x => x.id !== w.id && isOpen(x)
      && x.renewalOf !== w.id && w.renewalOf !== x.id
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
      || (residualScore(b.waiver) ?? -1) - (residualScore(a.waiver) ?? -1));
}

// ---------- import: CSV + Markdown pipe tables ----------

export interface ImportRow {
  id: string; title: string; policyRef: string; assetScope: string; reason: string;
  riskOwner: string; requester: string; approver: string; grantedDate: string;
  expiryDate: string; compensatingControls: string; status: Status; notes: string;
  evidenceLinks: string; outcome: string; renewalOf: string; cveIds: string;
  inherentLikelihood: number | null; inherentImpact: number | null;
  residualLikelihood: number | null; residualImpact: number | null;
}
const blankRow = (): ImportRow => ({ id: '', title: '', policyRef: '', assetScope: '', reason: '',
  riskOwner: '', requester: '', approver: '', grantedDate: '', expiryDate: '',
  compensatingControls: '', status: 'pending', notes: '', evidenceLinks: '',
  outcome: '', renewalOf: '', cveIds: '', inherentLikelihood: null, inherentImpact: null,
  residualLikelihood: null, residualImpact: null });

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
  evidence: 'evidenceLinks', 'evidence links': 'evidenceLinks',
  outcome: 'outcome', 'renewal of': 'renewalOf', renewalof: 'renewalOf',
  cve: 'cveIds', cves: 'cveIds', 'cve id': 'cveIds', 'cve ids': 'cveIds',
  'inherent likelihood': 'inherentLikelihood', 'inherent impact': 'inherentImpact',
  'residual likelihood': 'residualLikelihood', 'residual impact': 'residualImpact',
};
const RISK_KEYS = ['inherentLikelihood', 'inherentImpact', 'residualLikelihood', 'residualImpact'] as const;
const normHeader = (h: string) => h.replace(/^\uFEFF/, '').trim().toLowerCase()
  .replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');

const MONTHS: Record<string, string> = { jan: '01', feb: '02', mar: '03', apr: '04',
  may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };

export function normalizeDate(raw: string): string {
  const s = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return daysUntil(s, '2000-01-01') !== null ? s : '';
  const m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (m) {
    // Unambiguous when one part exceeds 12; truly ambiguous dates are read
    // day-first (dd/mm/yyyy), as documented in the README.
    const [, a, b, y] = m;
    const [dd, mm] = Number(b) > 12 && Number(a) <= 12 ? [b, a] : [a, b];
    const iso = `${y}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}`;
    return daysUntil(iso, '2000-01-01') !== null ? iso : '';
  }
  // "1 Dec 2026" / "Dec 1, 2026" — parsed by hand so no timezone shift.
  const named = s.match(/^(\d{1,2})\s+([A-Za-z]{3,9})\.?\s+(\d{4})$/) ??
    s.match(/^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})$/);
  if (named) {
    const [, x, y2, yr] = named;
    const [dd, mon] = /^\d+$/.test(x) ? [x, y2] : [y2, x];
    const mm = MONTHS[mon.slice(0, 3).toLowerCase()];
    if (!mm) return '';
    const iso = `${yr}-${mm}-${dd.padStart(2, '0')}`;
    return daysUntil(iso, '2000-01-01') !== null ? iso : '';
  }
  return '';
}

function rowFromCells(headers: string[], cells: string[]): ImportRow | null {
  const row = blankRow(); let mapped = 0;
  headers.forEach((h, i) => {
    const key = HEADER_ALIASES[normHeader(h)];
    if (!key) return;
    const val = (cells[i] ?? '').trim();
    if (key === 'status') {
      const st = val.toLowerCase();
      if (['draft', 'pending', 'approved', 'expired', 'closed', 'rejected'].includes(st)) row.status = st as Status;
    } else if (key === 'grantedDate' || key === 'expiryDate') row[key] = normalizeDate(val);
    else if ((RISK_KEYS as readonly string[]).includes(key)) {
      const n = Number(val);
      row[key as typeof RISK_KEYS[number]] =
        val && Number.isInteger(n) && n >= 1 && n <= 5 ? n : null; // invalid = unknown
    } else if (key === 'evidenceLinks') row.evidenceLinks = sanitizeEvidenceLinks(val);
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
    } else if (ch === '"' && cell === '') quoted = true; // quote only opens a quoted cell at its start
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
  text = text.replace(/^\uFEFF/, '');
  const firstDataLine = text.split(/\r?\n/).find(l => l.trim()) ?? '';
  if (firstDataLine.trim().startsWith('|')) return { kind: 'markdown', rows: parseMarkdownTable(text) };
  return { kind: 'csv', rows: parseCsvImport(text) };
}

// ---------- export ----------

const CSV_COLS = ['id', 'title', 'policyRef', 'assetScope', 'reason', 'riskOwner', 'requester',
  'approver', 'grantedDate', 'expiryDate', 'compensatingControls', 'status', 'renewalOf',
  'cveIds', 'inherentLikelihood', 'inherentImpact', 'residualLikelihood', 'residualImpact',
  'evidenceLinks', 'outcome', 'notes', 'sample'] as const;
const csvCell = (v: string) => {
  const redacted = redactSecrets(v);
  const safe = /^\s*[=+\-@\t\r|%]/.test(redacted) ? "'" + redacted : redacted; // neutralize spreadsheet formula injection
  return /[",\n]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
};
const CSV_HEADER: Record<string, string> = { policyRef: 'policy', assetScope: 'asset', riskOwner: 'risk owner',
  grantedDate: 'granted', expiryDate: 'expires', compensatingControls: 'compensating controls',
  renewalOf: 'renewal of', inherentLikelihood: 'inherent likelihood', inherentImpact: 'inherent impact',
  residualLikelihood: 'residual likelihood', residualImpact: 'residual impact',
  evidenceLinks: 'evidence', cveIds: 'cve ids', sample: 'sample' };

/** CSV export: secrets redacted, non-http(s) evidence stripped, unknown
 *  risk exported blank (never 0/lowest), samples labelled in their own
 *  column so they can never pass as real rows unlabelled. */
export function toCsv(items: Waiver[]): string {
  const lines = [CSV_COLS.map(c => CSV_HEADER[c] ?? c).join(',')];
  for (const w of items) lines.push(CSV_COLS.map(c => {
    if (c === 'sample') return csvCell(w.sample ? 'SAMPLE' : '');
    if (c === 'evidenceLinks') return csvCell(sanitizeEvidenceLinks(w.evidenceLinks));
    const v = w[c];
    return csvCell(v === null || v === undefined ? '' : String(v));
  }).join(','));
  return lines.join('\n') + '\n';
}

// ---------- record factory / actions ----------

export function newWaiver(partial: Partial<Waiver> = {}): Waiver {
  const now = nowStamp();
  const w: Waiver = {
    id: partial.id ?? '', title: '', policyRef: '', assetScope: '', reason: '',
    riskOwner: '', requester: '', approver: '', grantedDate: '', expiryDate: '',
    compensatingControls: '', status: 'draft', renewalOf: '', cveIds: '',
    evidenceLinks: '', notes: '',
    inherentLikelihood: null, inherentImpact: null,
    residualLikelihood: null, residualImpact: null,
    history: [], outcome: '', needsReapproval: false, createdAt: now, updatedAt: now, ...partial,
  };
  w.evidenceLinks = sanitizeEvidenceLinks(w.evidenceLinks);
  if (w.riskScored === undefined)
    w.riskScored = [w.inherentLikelihood, w.inherentImpact,
      w.residualLikelihood, w.residualImpact].every(v => validRiskInput(v) !== null);
  return w;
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
  const d = daysUntil(w.expiryDate, date);
  const lateNote = d !== null && d < 0
    ? ' WARNING: expiry date is already past, so this record reads EXPIRED immediately.' : '';
  return withHistory({ ...w, status: 'approved', needsReapproval: false, approver: w.approver || actor,
    grantedDate: w.grantedDate || date }, actor, `Approved on ${date}. Policy ref at approval: ${w.policyRef || '(none recorded)'}. Recorded approval only — identity not verified by this app.${lateNote}`);
}

/** Approve a record; if it is a renewal, its original is superseded only
 *  now — until this moment the original stayed in force. */
export function approveAndSupersede(w: Waiver, all: Waiver[], actor: string,
  date = todayISO()): Waiver[] {
  const approved = approveWaiver(w, actor, date);
  return all.map(x => {
    if (x.id === w.id) return approved;
    if (w.renewalOf && x.id === w.renewalOf && isOpen(x))
      return withHistory({ ...x, status: 'closed', outcome: 'superseded' }, actor,
        `Superseded by approved renewal ${w.id} on ${date}.`);
    return x;
  });
}
export function rejectWaiver(w: Waiver, actor: string, date = todayISO()): Waiver {
  return withHistory({ ...w, status: 'rejected' }, actor, `Rejected on ${date}.`);
}
export function closeWaiver(w: Waiver, actor: string, date = todayISO(), note = 'Closed.', outcome = ''): Waiver {
  return withHistory({ ...w, status: 'closed', outcome }, actor, `${note} (${date})`);
}

/** Renewal: returns [oldStillInForce, freshNew]. New record links back via
 *  renewalOf, starts pending (needs a fresh approval decision), keeps the
 *  risk picture and compensating controls for re-examination. The original
 *  is NOT closed yet: a pending (or rejected) renewal must never silently
 *  end coverage — it is superseded only when the renewal is approved
 *  (see approveAndSupersede). */
export function renewWaiver(old: Waiver, all: Waiver[], actor: string,
  newExpiry: string, date = todayISO()): [Waiver, Waiver] {
  const fresh = newWaiver({
    id: nextRegisterId(all), title: old.title, policyRef: old.policyRef,
    assetScope: old.assetScope, reason: old.reason, riskOwner: old.riskOwner,
    requester: old.requester, approver: '', grantedDate: '', expiryDate: newExpiry,
    compensatingControls: old.compensatingControls, status: 'pending',
    renewalOf: old.id, cveIds: old.cveIds, evidenceLinks: old.evidenceLinks, notes: old.notes,
    inherentLikelihood: old.inherentLikelihood, inherentImpact: old.inherentImpact,
    residualLikelihood: old.residualLikelihood, residualImpact: old.residualImpact,
    riskScored: old.riskScored, kevCveIds: old.kevCveIds,
    kevCheckedAt: old.kevCheckedAt, kevSource: old.kevSource,
    history: [{ at: nowStamp(), actor: actor || '—',
      note: `Renewal of ${old.id} created on ${date}; awaiting fresh approval.` }],
  });
  const stillInForce = withHistory(old, actor,
    `Renewal ${fresh.id} created on ${date} and awaiting fresh approval. This record stays in force until that approval; a pending renewal does not extend this expiry.`);
  return [stillInForce, fresh];
}

/** Coerce untrusted data (local storage, restored backup) into a Waiver.
 *  Old-schema or hand-edited records must never crash the register. */
export function sanitizeWaiver(raw: unknown): Waiver | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const str = (k: string) => typeof r[k] === 'string' ? r[k] as string : '';
  if (!str('id').trim()) return null;
  const statuses: Status[] = ['draft', 'pending', 'approved', 'expired', 'closed', 'rejected'];
  const history = Array.isArray(r.history) ? r.history
    .filter((h): h is HistoryEntry => !!h && typeof h === 'object'
      && typeof (h as HistoryEntry).at === 'string'
      && typeof (h as HistoryEntry).note === 'string')
    .map(h => ({ at: h.at, actor: typeof h.actor === 'string' ? h.actor : '—', note: h.note })) : [];
  return newWaiver({
    id: str('id').trim(), title: str('title'), policyRef: str('policyRef'),
    assetScope: str('assetScope'), reason: str('reason'), riskOwner: str('riskOwner'),
    requester: str('requester'), approver: str('approver'),
    grantedDate: normalizeDate(str('grantedDate')), expiryDate: normalizeDate(str('expiryDate')),
    compensatingControls: str('compensatingControls'),
    status: statuses.includes(r.status as Status) ? r.status as Status : 'draft',
    renewalOf: str('renewalOf'), cveIds: str('cveIds'),
    evidenceLinks: sanitizeEvidenceLinks(str('evidenceLinks')), notes: str('notes'),
    // Missing/invalid risk inputs stay unknown (null) — never defaulted.
    inherentLikelihood: validRiskInput(r.inherentLikelihood),
    inherentImpact: validRiskInput(r.inherentImpact),
    residualLikelihood: validRiskInput(r.residualLikelihood),
    residualImpact: validRiskInput(r.residualImpact),
    history, outcome: str('outcome'), needsReapproval: r.needsReapproval === true,
    riskScored: typeof r.riskScored === 'boolean' ? r.riskScored : undefined,
    kevCveIds: Array.isArray(r.kevCveIds)
      ? [...new Set(r.kevCveIds.filter((x): x is string =>
          typeof x === 'string' && /^CVE-\d{4}-\d{4,}$/i.test(x.trim()))
          .map(x => x.trim().toUpperCase()))]
      : undefined,
    kevCheckedAt: str('kevCheckedAt') || undefined,
    kevSource: str('kevSource') || undefined,
    sample: r.sample === true,
    createdAt: str('createdAt') || nowStamp(), updatedAt: str('updatedAt') || nowStamp(),
  });
}

/** Drop later records whose id duplicates an earlier one (ids are keys). */
export function dedupeWaivers(list: Waiver[]): { items: Waiver[]; dropped: number } {
  const seen = new Set<string>(); const items: Waiver[] = [];
  for (const w of list) { if (!seen.has(w.id)) { seen.add(w.id); items.push(w); } }
  return { items, dropped: list.length - items.length };
}

/** Fictional, clearly-labelled SAMPLE register. All dates are relative to
 *  today so the demo never goes stale: one expired, one self-approved and
 *  expiring, one healthy, one pending without approver, one high-residual
 *  authority check, a twice-renewed chain, one incomplete draft, one
 *  remediated closure. People, policies and evidence links are invented. */
export function sampleWaivers(fromISO = todayISO()): Waiver[] {
  const shift = (days: number) => {
    const t = Date.parse(fromISO + 'T00:00:00Z') + days * 86400000;
    return new Date(t).toISOString().slice(0, 10);
  };
  const stamp = (days: number) => `${shift(days)}T09:00:00.000Z`;
  const mk = (createdDays: number, p: Partial<Waiver>) => newWaiver({ sample: true,
    notes: 'SAMPLE — fictional record for exploring WaiverDesk. Clear samples in Vault before real use.',
    createdAt: stamp(createdDays), updatedAt: stamp(createdDays),
    history: [{ at: stamp(createdDays), actor: 'Sample',
      note: 'Sample record loaded. Fictional people, policy and dates relative to today.' }], ...p });
  const ev = 'https://example.invalid/sample-evidence';
  return [
    mk(-170, { id: 'EXC-SAMPLE-1', title: 'Sample: Legacy VPN without MFA for vendor access',
      policyRef: 'POL-AC-04 · MFA for remote access', assetScope: 'Vendor VPN gateway (legacy appliance)',
      reason: 'Vendor appliance cannot do modern MFA until the support contract renews; replacement is budgeted but not yet delivered.',
      riskOwner: 'Network Lead', requester: 'A. Requester', approver: 'CISO Office',
      grantedDate: shift(-170), expiryDate: shift(-12), status: 'approved',
      compensatingControls: 'Source-IP allowlist, jump host with session recording, weekly log review by Network Lead.',
      evidenceLinks: ev, inherentLikelihood: 4, inherentImpact: 4, residualLikelihood: 2, residualImpact: 4 }),
    mk(-60, { id: 'EXC-SAMPLE-2', title: 'Sample: Unpatched database pending vendor fix',
      policyRef: 'POL-VM-02 · Critical patches within 30 days', assetScope: 'Billing DB cluster (2 nodes)',
      reason: 'Vendor patch breaks replication; corrected fix promised in next release, currently in vendor QA.',
      riskOwner: 'DBA Lead', requester: 'B. Engineer', approver: 'B. Engineer',
      grantedDate: shift(-60), expiryDate: shift(18), status: 'approved',
      compensatingControls: '', inherentLikelihood: 3, inherentImpact: 5,
      residualLikelihood: 3, residualImpact: 5 }),
    mk(-30, { id: 'EXC-SAMPLE-3', title: 'Sample: Shared admin account on lab rigs',
      policyRef: 'POL-AC-01 · Unique admin accounts', assetScope: 'Hardware test lab (isolated VLAN, 14 rigs)',
      reason: 'Test rigs ship with a fixed admin account that cannot be changed; lab has no route to production or the internet.',
      riskOwner: 'Lab Manager', requester: 'C. Technician', approver: 'IT Security Manager',
      grantedDate: shift(-30), expiryDate: shift(150), status: 'approved',
      compensatingControls: 'Isolated VLAN with no internet route, badge-only lab access, monthly access review by Lab Manager.',
      evidenceLinks: ev, inherentLikelihood: 2, inherentImpact: 3, residualLikelihood: 1, residualImpact: 3 }),
    mk(-9, { id: 'EXC-SAMPLE-4', title: 'Sample: EDR agent excluded on build runners',
      policyRef: 'POL-EP-03 · EDR on all endpoints', assetScope: 'CI build runners (pool of 6, ephemeral)',
      reason: 'EDR on-access scanning doubles build times and times out release pipelines; vendor tuning case is open.',
      riskOwner: 'Platform Lead', requester: 'D. DevOps', approver: '',
      grantedDate: '', expiryDate: shift(75), status: 'pending',
      compensatingControls: 'Ephemeral runners rebuilt from signed images daily, egress allowlist, build-log retention 90 days.',
      evidenceLinks: ev, inherentLikelihood: 3, inherentImpact: 4, residualLikelihood: 2, residualImpact: 4 }),
    mk(-45, { id: 'EXC-SAMPLE-5', title: 'Sample: Public S3 bucket for legacy report downloads',
      policyRef: 'POL-DP-06 · No public storage of customer data', assetScope: 'Legacy reports bucket (read-only exports)',
      reason: 'Two enterprise customers still pull reports over unauthenticated links; signed-URL migration is scheduled with them.',
      riskOwner: 'Data Platform Lead', requester: 'E. Analyst', approver: 'Team Lead',
      grantedDate: shift(-45), expiryDate: shift(45), status: 'approved',
      compensatingControls: 'Bucket policy denies listing, object names are unguessable tokens, access logs alert on bulk download.',
      evidenceLinks: ev, inherentLikelihood: 4, inherentImpact: 5, residualLikelihood: 3, residualImpact: 5 }),
    mk(-420, { id: 'EXC-SAMPLE-6', title: 'Sample: TLS 1.0 kept for payment terminal estate',
      policyRef: 'POL-NW-05 · TLS 1.2 minimum', assetScope: 'Payment terminals (38 stores)',
      reason: 'Oldest terminals cannot negotiate TLS 1.2; hardware refresh programme runs store by store.',
      riskOwner: 'Retail IT Lead', requester: 'F. Support', approver: 'CISO Office',
      grantedDate: shift(-420), expiryDate: shift(-225), status: 'closed', outcome: 'superseded',
      compensatingControls: 'Terminals on isolated payment VLAN, traffic only to processor endpoints, quarterly config scan.',
      evidenceLinks: ev, inherentLikelihood: 3, inherentImpact: 4, residualLikelihood: 2, residualImpact: 4 }),
    mk(-230, { id: 'EXC-SAMPLE-7', title: 'Sample: TLS 1.0 kept for payment terminal estate',
      policyRef: 'POL-NW-05 · TLS 1.2 minimum', assetScope: 'Payment terminals (remaining 21 stores)',
      reason: 'Refresh programme slipped one quarter; 21 stores still on legacy terminals.',
      riskOwner: 'Retail IT Lead', requester: 'F. Support', approver: 'CISO Office',
      grantedDate: shift(-230), expiryDate: shift(-45), status: 'closed', outcome: 'superseded',
      renewalOf: 'EXC-SAMPLE-6',
      compensatingControls: 'Terminals on isolated payment VLAN, traffic only to processor endpoints, quarterly config scan.',
      evidenceLinks: ev, inherentLikelihood: 3, inherentImpact: 4, residualLikelihood: 2, residualImpact: 4 }),
    mk(-50, { id: 'EXC-SAMPLE-8', title: 'Sample: TLS 1.0 kept for payment terminal estate',
      policyRef: 'POL-NW-05 · TLS 1.2 minimum', assetScope: 'Payment terminals (remaining 9 stores)',
      reason: 'Final 9 stores await landlord access for terminal swap; dates booked with each store.',
      riskOwner: 'Retail IT Lead', requester: 'F. Support', approver: 'CISO Office',
      grantedDate: shift(-50), expiryDate: shift(40), status: 'approved',
      renewalOf: 'EXC-SAMPLE-7',
      compensatingControls: 'Terminals on isolated payment VLAN, traffic only to processor endpoints, monthly store-by-store refresh report.',
      evidenceLinks: ev, inherentLikelihood: 3, inherentImpact: 4, residualLikelihood: 2, residualImpact: 4 }),
    mk(-3, { id: 'EXC-SAMPLE-9', title: 'Sample: Draft — password policy exception for service accounts',
      policyRef: '', assetScope: '', reason: '',
      riskOwner: '', requester: 'G. Sysadmin', approver: '',
      grantedDate: '', expiryDate: '', status: 'draft',
      compensatingControls: '', inherentLikelihood: 3, inherentImpact: 3,
      residualLikelihood: 3, residualImpact: 3 }),
    mk(-140, { id: 'EXC-SAMPLE-10', title: 'Sample: Unsupported OS on warehouse scanners',
      policyRef: 'POL-EP-01 · Supported operating systems', assetScope: 'Warehouse handheld scanners (60 units)',
      reason: 'Scanner OS reached end of support before replacement hardware arrived.',
      riskOwner: 'Warehouse IT Lead', requester: 'H. Ops', approver: 'IT Security Manager',
      grantedDate: shift(-140), expiryDate: shift(-20), status: 'closed', outcome: 'remediated',
      compensatingControls: 'Scanners on WPA3 warehouse SSID only, no internet route, MDM-enforced app allowlist.',
      evidenceLinks: ev, inherentLikelihood: 2, inherentImpact: 3, residualLikelihood: 1, residualImpact: 3 }),
  ];
}

// ---------- secret redaction (exports / digest / dossier) ----------

/** Redact obvious secrets from exported text. A register export is shared
 *  with auditors/escalation lists; a pasted password or token must not ride
 *  along. Backup JSON is the user's own restore file and is NOT redacted
 *  (it must round-trip), so keep backups private. */
export function redactSecrets(text: string): string {
  if (!text) return text;
  return text
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g,
      '[REDACTED PRIVATE KEY]')
    .replace(/\b(password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|auth|credential)s?\b(\s*[:=]\s*)("[^"]*"|'[^']*'|\S+)/gi,
      '$1$2[REDACTED]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED]')
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, '[REDACTED AWS KEY]')
    .replace(/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, '[REDACTED GITHUB TOKEN]')
    .replace(/\bsk-[A-Za-z0-9_-]{16,}\b/g, '[REDACTED API KEY]')
    .replace(/([?&](?:token|key|secret|password|auth|signature|sig)=)[^&\s"']+/gi, '$1[REDACTED]');
}

// ---------- evidence links: sanitize + liveness ----------

/** Keep only well-formed http/https URLs, one per line. javascript:, data:,
 *  file:, ftp: and malformed lines are stripped, never stored/exported. */
export function sanitizeEvidenceLinks(text: string): string {
  if (!text) return '';
  const kept: string[] = [];
  for (const line of text.split(/[\n,;]+/)) {
    const url = line.trim();
    if (!url) continue;
    try {
      const u = new URL(url);
      if (u.protocol === 'http:' || u.protocol === 'https:') kept.push(url);
    } catch { /* malformed or dangerous scheme: stripped */ }
  }
  return [...new Set(kept)].join('\n');
}
export const evidenceLinkList = (w: Pick<Waiver, 'evidenceLinks'>): string[] =>
  sanitizeEvidenceLinks(w.evidenceLinks).split('\n').filter(Boolean);

export type EvidenceLiveness = 'live' | 'unreachable' | 'unknown' | 'rejected';
export interface EvidenceCheck {
  url: string; status: EvidenceLiveness; httpStatus: number | null;
  checkedAt: string; detail: string;
  /** Liveness is evidence hygiene only — it never approves a waiver. */
  autoApproved: false;
}
type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

/** User-initiated liveness check for ONE evidence link. HEAD first, GET
 *  fallback when the server refuses HEAD (405/501). Network/CORS/timeout
 *  failure reads unknown/unreachable — never a pass, never an approval. */
export async function checkEvidenceLink(rawUrl: string,
  fetcher: Fetcher = fetch, now: () => string = nowStamp,
  timeoutMs = 8000): Promise<EvidenceCheck> {
  const checkedAt = now();
  const base = { url: rawUrl, httpStatus: null, checkedAt, autoApproved: false as const };
  let url: URL;
  try { url = new URL(rawUrl.trim()); } catch {
    return { ...base, status: 'rejected', detail: 'Not a valid URL — rejected, not checked. This never approves the waiver.' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    return { ...base, status: 'rejected',
      detail: `Scheme ${url.protocol} rejected — only http/https evidence links are checked or kept. This never approves the waiver.` };
  const attempt = async (method: string): Promise<Response> => {
    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : null;
    try {
      return await fetcher(url.href, { method, redirect: 'follow',
        ...(ctl ? { signal: ctl.signal } : {}) });
    } finally { if (timer) clearTimeout(timer); }
  };
  try {
    let res = await attempt('HEAD');
    if (res.status === 405 || res.status === 501) res = await attempt('GET');
    const httpStatus = res.status;
    if (httpStatus >= 200 && httpStatus < 400)
      return { ...base, url: url.href, httpStatus, status: 'live',
        detail: `Reachable (HTTP ${httpStatus}) at check time. Reachable evidence does not approve the waiver.` };
    if (httpStatus === 404 || httpStatus === 410)
      return { ...base, url: url.href, httpStatus, status: 'unreachable',
        detail: `Unreachable — server says HTTP ${httpStatus} (gone/not found). Replace the evidence; the waiver is not approved by this check.` };
    // 401/403/5xx/etc: something answered but the evidence itself could
    // not be verified — that is unknown, not live and not a pass.
    return { ...base, url: url.href, httpStatus, status: 'unknown',
      detail: `Unknown — server answered HTTP ${httpStatus}, so the evidence could not be verified. Not a pass; check manually. This never approves the waiver.` };
  } catch {
    return { ...base, url: url.href, status: 'unknown',
      detail: 'Unknown/unreachable — the request failed (network, CORS, DNS or timeout), so liveness could not be determined. Not a pass; this never approves the waiver.' };
  }
}

export async function checkEvidenceLinks(w: Pick<Waiver, 'evidenceLinks'>,
  fetcher: Fetcher = fetch, now: () => string = nowStamp): Promise<EvidenceCheck[]> {
  const out: EvidenceCheck[] = [];
  for (const url of evidenceLinkList(w)) out.push(await checkEvidenceLink(url, fetcher, now));
  return out;
}

// ---------- samples: purge on first real data ----------

/** First real import/add purges fictional samples so they can never mix
 *  into a real register, its totals or its exports. Adding nothing, or
 *  adding only samples, purges nothing. */
export function addRealRecords(existing: Waiver[], incoming: Waiver[]):
  { items: Waiver[]; purgedSamples: number } {
  const real = incoming.filter(w => !w.sample);
  if (!real.length) return { items: [...incoming, ...existing], purgedSamples: 0 };
  const kept = existing.filter(w => !w.sample);
  return { items: [...incoming, ...kept],
    purgedSamples: existing.length - kept.length };
}

// ---------- import: dedupe + commit (pure, so re-import is testable) ----------

const importFingerprint = (r: Pick<ImportRow, 'title' | 'policyRef' | 'assetScope' | 'expiryDate'>) =>
  [r.title, r.policyRef, r.assetScope, r.expiryDate].map(x => x.trim().toLowerCase()).join('|');

/** Dedupe import rows against the register AND within the file, by id when
 *  present and by content fingerprint otherwise — re-importing the same
 *  file (even id-less) adds nothing twice. Samples do not block real rows. */
export function dedupeImportRows(rows: ImportRow[], existing: Waiver[]):
  { fresh: ImportRow[]; duplicates: number } {
  const ids = new Set(existing.filter(w => !w.sample).map(w => w.id));
  const prints = new Set(existing.filter(w => !w.sample).map(w =>
    importFingerprint({ title: w.title, policyRef: w.policyRef,
      assetScope: w.assetScope, expiryDate: w.expiryDate })));
  const fresh: ImportRow[] = [];
  for (const r of rows) {
    const print = importFingerprint(r);
    if ((r.id && ids.has(r.id)) || prints.has(print)) continue;
    if (r.id) ids.add(r.id);
    prints.add(print);
    fresh.push(r);
  }
  return { fresh, duplicates: rows.length - fresh.length };
}

/** Turn deduped import rows into waivers: missing risk stays unknown
 *  (null), dangerous evidence schemes are stripped, approval unverified. */
export function importRowsToWaivers(rows: ImportRow[], existing: Waiver[],
  actor: string, kind: string): Waiver[] {
  let pool = [...existing];
  return rows.map(r => {
    const scored = [r.inherentLikelihood, r.inherentImpact,
      r.residualLikelihood, r.residualImpact].every(v => v !== null);
    const w = newWaiver({
      id: r.id || nextRegisterId(pool), title: r.title, policyRef: r.policyRef,
      assetScope: r.assetScope, reason: r.reason, riskOwner: r.riskOwner,
      requester: r.requester, approver: r.approver, grantedDate: r.grantedDate,
      expiryDate: r.expiryDate, compensatingControls: r.compensatingControls,
      status: r.status, notes: r.notes,
      evidenceLinks: sanitizeEvidenceLinks(r.evidenceLinks),
      outcome: r.outcome, renewalOf: r.renewalOf, cveIds: r.cveIds,
      inherentLikelihood: r.inherentLikelihood, inherentImpact: r.inherentImpact,
      residualLikelihood: r.residualLikelihood, residualImpact: r.residualImpact,
      riskScored: scored,
      history: [{ at: nowStamp(), actor: actor || 'Import',
        note: `Imported from ${kind} register. Approval NOT verified — imported status/dates taken as recorded, nothing invented.${scored ? '' : ' Risk inputs were missing/invalid in the source; risk reads unknown until assessed.'}` }],
    });
    pool = [w, ...pool];
    return w;
  });
}

// ---------- backup serialize / restore round-trip ----------

export function serializeBackup(items: Waiver[], exportedAt = nowStamp()): string {
  return JSON.stringify({ app: 'WaiverDesk', version: 2, exportedAt, items }, null, 2);
}

/** Parse a WaiverDesk (or pre-rename WaiverLedger) backup. Throws on a
 *  foreign/invalid file. If the backup contains real records, any samples
 *  riding along are purged; duplicate ids are dropped. */
export function parseBackup(text: string):
  { items: Waiver[]; dropped: number; purgedSamples: number } {
  const data = JSON.parse(text) as unknown;
  if (!Array.isArray(data) && data && typeof data === 'object'
      && 'app' in data && !['WaiverDesk', 'WaiverLedger'].includes(String((data as { app: unknown }).app)))
    throw new Error('other app');
  const rows = Array.isArray(data) ? data : (data as { items?: unknown })?.items;
  if (!Array.isArray(rows)) throw new Error('no items');
  const clean = dedupeWaivers(rows.map(sanitizeWaiver)
    .filter((w): w is Waiver => w !== null));
  if (!clean.items.length) throw new Error('no valid records');
  const hasReal = clean.items.some(w => !w.sample);
  const items = hasReal ? clean.items.filter(w => !w.sample) : clean.items;
  return { items, dropped: clean.dropped,
    purgedSamples: clean.items.length - items.length };
}

// ---------- overdue digest export ----------

export interface DigestEntry {
  id: string; title: string; effectiveStatus: Status; expiryDate: string;
  daysOverdue: number; riskOwner: string; approver: string; requester: string;
  residualRisk: string; cveIds: string[]; kevCveIds: string[];
  escalation: string;
}
export interface OverdueDigest {
  generatedFor: string; entries: DigestEntry[]; excludedSamples: number;
}

/** Expired/overdue open approvals (incl. pending/draft past expiry) as an
 *  escalation list, most-overdue first. Samples are excluded (counted,
 *  labelled), closed/rejected history is excluded, secrets are redacted
 *  at render time, unknown risk stays "unknown". */
export function overdueDigest(items: Waiver[], fromISO = todayISO()): OverdueDigest {
  const entries: DigestEntry[] = [];
  let excludedSamples = 0;
  for (const w of items) {
    const d = daysUntil(w.expiryDate, fromISO);
    if (!isOpen(w) || d === null || d >= 0) continue;
    if (w.sample) { excludedSamples++; continue; }
    const res = residualScore(w);
    const reasons: string[] = [];
    if (!w.approver.trim()) reasons.push('no approver recorded');
    if (!w.riskOwner.trim()) reasons.push('no risk owner');
    if (res === null) reasons.push('residual risk unknown — score it');
    else if (res >= 12) reasons.push(`residual risk ${res} (${riskLevel(res)})`);
    if (w.kevCveIds?.length) reasons.push(`KEV-listed: ${w.kevCveIds.join(', ')}`);
    if (w.needsReapproval) reasons.push('material edit / KEV — re-approval required');
    entries.push({
      id: w.id, title: w.title, effectiveStatus: effectiveStatus(w, fromISO),
      expiryDate: w.expiryDate, daysOverdue: -d,
      riskOwner: w.riskOwner, approver: w.approver, requester: w.requester,
      residualRisk: riskText(res), cveIds: extractCveIds(w),
      kevCveIds: w.kevCveIds ?? [],
      escalation: reasons.length ? reasons.join('; ')
        : 'renew, remediate, or close — decision overdue',
    });
  }
  entries.sort((a, b) => b.daysOverdue - a.daysOverdue || a.id.localeCompare(b.id));
  return { generatedFor: fromISO, entries, excludedSamples };
}

const mdCell = (v: string) => redactSecrets(v)
  .replace(/\\/g, '\\\\').replace(/\|/g, '\\|')
  .replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/\r?\n/g, ' ').trim();

export function overdueDigestMarkdown(items: Waiver[], fromISO = todayISO()): string {
  const d = overdueDigest(items, fromISO);
  const lines = [
    `# WaiverDesk overdue digest — ${d.generatedFor}`,
    '',
    'Expired/overdue open exceptions needing a decision (renew, remediate, or close).',
    'This digest documents recorded state; it does not approve anything.',
    ...(d.excludedSamples
      ? [`${d.excludedSamples} fictional SAMPLE record(s) excluded from this digest.`] : []),
    '',
  ];
  if (!d.entries.length) {
    lines.push('No overdue open exceptions in the real register on this date.');
    return lines.join('\n') + '\n';
  }
  lines.push('| ID | Title | Status | Expiry | Days overdue | Risk owner | Approver | Residual risk | CVE | Escalation |',
    '|---|---|---|---|---|---|---|---|---|---|');
  for (const e of d.entries) lines.push('| ' + [
    e.id, e.title, e.effectiveStatus, e.expiryDate, String(e.daysOverdue),
    e.riskOwner || '—', e.approver || '—', e.residualRisk,
    e.cveIds.join(', ') || '—', e.escalation,
  ].map(mdCell).join(' | ') + ' |');
  return lines.join('\n') + '\n';
}

export function overdueDigestCsv(items: Waiver[], fromISO = todayISO()): string {
  const d = overdueDigest(items, fromISO);
  const head = ['id', 'title', 'status', 'expiry', 'days overdue', 'risk owner',
    'approver', 'requester', 'residual risk', 'cve ids', 'kev cve ids', 'escalation'];
  const lines = [head.join(',')];
  for (const e of d.entries) lines.push([
    e.id, e.title, e.effectiveStatus, e.expiryDate, String(e.daysOverdue),
    e.riskOwner, e.approver, e.requester, e.residualRisk,
    e.cveIds.join(' '), e.kevCveIds.join(' '), e.escalation,
  ].map(csvCell).join(','));
  return lines.join('\n') + '\n';
}

// ---------- CISA KEV: extract, fetch/cache, flag/reopen ----------

const CVE_RE = /\bCVE-\d{4}-\d{4,}\b/gi;
/** CVE ids mentioned anywhere in the waiver record (explicit field first). */
export function extractCveIds(w: Waiver): string[] {
  const text = [w.cveIds, w.title, w.policyRef, w.assetScope, w.reason,
    w.compensatingControls, w.notes].join(' ');
  return [...new Set((text.match(CVE_RE) ?? []).map(x => x.toUpperCase()))];
}

export interface KevEntry { cveID: string; vulnerabilityName: string;
  dateAdded: string; dueDate: string }
export interface KevSnapshot { source: string; checkedAt: string;
  catalogVersion: string; entries: KevEntry[] }

export function parseKevFeed(json: unknown, checkedAt = nowStamp(),
  source = KEV_FEED_URL): KevSnapshot {
  const root = json as { vulnerabilities?: unknown; catalogVersion?: unknown } | null;
  if (!root || !Array.isArray(root.vulnerabilities)) throw new Error('not a KEV feed');
  const entries: KevEntry[] = [];
  for (const v of root.vulnerabilities as Record<string, unknown>[]) {
    const id = typeof v?.cveID === 'string' ? v.cveID.trim().toUpperCase() : '';
    if (!/^CVE-\d{4}-\d{4,}$/.test(id)) continue;
    entries.push({ cveID: id,
      vulnerabilityName: typeof v.vulnerabilityName === 'string' ? v.vulnerabilityName : '',
      dateAdded: typeof v.dateAdded === 'string' ? v.dateAdded : '',
      dueDate: typeof v.dueDate === 'string' ? v.dueDate : '' });
  }
  return { source, checkedAt,
    catalogVersion: typeof root.catalogVersion === 'string' ? root.catalogVersion : '',
    entries };
}

export const KEV_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
export function kevCacheFresh(cache: KevSnapshot | null, nowMs = Date.now(),
  ttlMs = KEV_CACHE_TTL_MS): boolean {
  if (!cache) return false;
  const t = Date.parse(cache.checkedAt);
  return Number.isFinite(t) && nowMs - t >= 0 && nowMs - t < ttlMs;
}
export function parseKevCache(text: string | null): KevSnapshot | null {
  if (!text) return null;
  try {
    const c = JSON.parse(text) as KevSnapshot;
    if (!c || typeof c.checkedAt !== 'string' || !Array.isArray(c.entries)) return null;
    return { source: typeof c.source === 'string' ? c.source : KEV_FEED_URL,
      checkedAt: c.checkedAt, catalogVersion: c.catalogVersion ?? '',
      entries: c.entries.filter(e => e && /^CVE-\d{4}-\d{4,}$/.test(e.cveID ?? '')) };
  } catch { return null; }
}

/** Flag/reopen waivers whose CVE is in the snapshot. Open waivers get
 *  needsReapproval + a KEV lint flag + one history entry per new CVE set;
 *  closed/rejected records are flagged for verification but their status
 *  is NOT resurrected. A CVE absent from KEV changes nothing (inverse),
 *  and an existing flag is never auto-cleared. Idempotent. */
export function applyKevMatches(items: Waiver[], snapshot: KevSnapshot,
  actor = 'CISA KEV check'): { items: Waiver[]; matchedIds: string[] } {
  const kev = new Map(snapshot.entries.map(e => [e.cveID, e]));
  const matchedIds: string[] = [];
  const out = items.map(w => {
    const hits = extractCveIds(w).filter(id => kev.has(id));
    if (!hits.length) return w;
    matchedIds.push(w.id);
    const already = new Set(w.kevCveIds ?? []);
    const fresh = hits.filter(id => !already.has(id));
    const merged = [...new Set([...(w.kevCveIds ?? []), ...hits])];
    if (!fresh.length && w.kevCheckedAt === snapshot.checkedAt) return w;
    const open = isOpen(w);
    const detail = hits.map(id => {
      const e = kev.get(id)!;
      return `${id}${e.dateAdded ? ` (added to KEV ${e.dateAdded})` : ''}`;
    }).join(', ');
    return { ...w, kevCveIds: merged, kevCheckedAt: snapshot.checkedAt,
      kevSource: snapshot.source,
      needsReapproval: open ? true : w.needsReapproval,
      updatedAt: nowStamp(),
      history: fresh.length ? [...w.history, { at: nowStamp(), actor,
        note: `CISA KEV match: ${detail}. Source: ${snapshot.source}; checked ${snapshot.checkedAt}. ${open
          ? 'Reopened for re-approval — known-exploited risk is not covered by the original approval.'
          : 'Closed record flagged — verify the remediation still holds; status not changed.'} Nothing auto-approved or auto-closed.` }]
        : w.history };
  });
  return { items: out, matchedIds };
}

export interface KevCheckResult {
  status: 'ok' | 'unknown'; source: string; checkedAt: string;
  fromCache: boolean; snapshot: KevSnapshot | null;
  items: Waiver[]; matchedIds: string[]; detail: string;
}

/** User-initiated KEV check with a 24h cache. Fetch/parse failure reads
 *  UNKNOWN (source + attempt time labelled), leaves every waiver exactly
 *  as it was, and never reads as "not in KEV" / a pass. */
export async function checkKev(items: Waiver[], opts: {
  fetcher?: Fetcher; cache?: KevSnapshot | null; force?: boolean;
  now?: () => string; nowMs?: number;
} = {}): Promise<KevCheckResult> {
  const now = opts.now ?? nowStamp;
  const cache = opts.cache ?? null;
  if (!opts.force && kevCacheFresh(cache, opts.nowMs ?? Date.now()) && cache) {
    const applied = applyKevMatches(items, cache);
    return { status: 'ok', source: cache.source, checkedAt: cache.checkedAt,
      fromCache: true, snapshot: cache, ...applied,
      detail: `KEV catalog from cache (checked ${cache.checkedAt}, ${cache.entries.length} entries, source ${cache.source}). ${applied.matchedIds.length} waiver(s) match.` };
  }
  const attemptedAt = now();
  try {
    const res = await (opts.fetcher ?? fetch)(KEV_FEED_URL,
      { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const snapshot = parseKevFeed(await res.json(), attemptedAt);
    const applied = applyKevMatches(items, snapshot);
    return { status: 'ok', source: snapshot.source, checkedAt: snapshot.checkedAt,
      fromCache: false, snapshot, ...applied,
      detail: `KEV catalog checked ${snapshot.checkedAt} (${snapshot.entries.length} entries, source ${snapshot.source}). ${applied.matchedIds.length} waiver(s) match.` };
  } catch {
    return { status: 'unknown', source: KEV_FEED_URL, checkedAt: attemptedAt,
      fromCache: false, snapshot: null, items, matchedIds: [],
      detail: `KEV status UNKNOWN — the feed could not be fetched/parsed (source ${KEV_FEED_URL}, attempted ${attemptedAt}). Unknown is not "not in KEV" and not a pass; waivers were left unchanged.${cache ? ` Last successful check: ${cache.checkedAt} (stale, not applied).` : ''}` };
  }
}
