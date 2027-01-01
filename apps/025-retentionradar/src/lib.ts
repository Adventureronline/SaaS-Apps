// RetentionRadar core — pure, deterministic, no network, no AI calls.
// Delete-by = collectedDate + retentionDays. A legal hold ALWAYS pauses
// deletion: overdue + held = hold-protected, never delete-now, and a held
// set due within 30 days is never told to "schedule disposal".
// Unknown/missing (blank retention, blank count, bad date) stays unknown —
// never 0, never pass, never fail. SAMPLE data never mixes with real data:
// first real add/import purges it, and totals/findings/exports exclude it
// whenever real data is present (sample-only views are labelled SAMPLE).
export type Sensitivity = 'low'|'medium'|'high'|'special'|'unknown';
export interface RecordSet {
  id: string; system: string; category: string; owner: string;
  legalBasis: string; collectedDate: string;
  retentionDays: number | null; // null = unknown, never clamped to 0
  records: number | null;       // null = unknown count, never 0
  sensitivity: Sensitivity;
  legalHold: boolean; holdReason: string; holdSince: string;
  disposed: boolean;
  sample?: boolean; source?: string; checkedAt?: string;
}
export interface Disposal {
  id: string; recordId: string; date: string; method: string;
  actor: string; recordsDestroyed: number | null; // null = unknown amount
  certificate: string; note: string;
  sample?: boolean; source?: string; checkedAt?: string;
}
export interface RadarState { records: RecordSet[]; disposals: Disposal[] }
export type Status = 'delete-now'|'hold-protected'|'due-soon'|'active'|'disposed'|'invalid';
export interface Finding { severity:'critical'|'high'|'medium'|'low'; code:string; recordId:string; message:string }

const DAY = 86400000;
export const parseDate = (s: unknown): number | null => {
  if (typeof s !== 'string') return null;
  const m = s.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const t = Date.UTC(+m[1], +m[2]-1, +m[3]);
  const d = new Date(t);
  if (d.getUTCFullYear()!==+m[1] || d.getUTCMonth()!==+m[2]-1 || d.getUTCDate()!==+m[3]) return null;
  return t;
};
export const isoDay = (t:number) => new Date(t).toISOString().slice(0,10);
export const todayUtc = (now = new Date()) => Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());

// ---------- sample handling ----------
export const isSampleRecord = (r: RecordSet) => r.sample === true || /\(SAMPLE\)/i.test(r.system);
export const hasSample = (s: RadarState) => s.records.some(isSampleRecord);
export const hasReal = (s: RadarState) => s.records.some(r => !isSampleRecord(r));
/** Records that count: real ones when any exist; sample only when nothing else. */
export function effectiveRecords(records: RecordSet[]): RecordSet[] {
  const real = records.filter(r => !isSampleRecord(r));
  return real.length ? real : records;
}
export function purgeSample(s: RadarState): RadarState {
  const sampleIds = new Set(s.records.filter(isSampleRecord).map(r => r.id));
  return {
    records: s.records.filter(r => !isSampleRecord(r)),
    disposals: s.disposals.filter(d => d.sample !== true && !sampleIds.has(d.recordId)),
  };
}

// ---------- secret / unsafe-link hygiene ----------
export function redactSecrets(s: string): string {
  return s
    .replace(/\b(api[_-]?key|access[_-]?token|auth[_-]?token|token|secret|password|passwd|pwd|client[_-]?secret)\s*[:=]\s*[^\s,;"']+/gi, '$1=[redacted]')
    .replace(/\bBearer\s+[A-Za-z0-9._\-+/=]{8,}/g, 'Bearer [redacted]')
    .replace(/\b(sk_live|sk_test|rk_live|pk_live)_[A-Za-z0-9]{8,}/g, '[redacted]')
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, '[redacted]')
    .replace(/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, '[redacted]');
}
/** Provenance source shown in UI/exports: no credentials, no unsafe schemes. */
export function safeSource(v: unknown): string {
  let s = redactSecrets(String(v ?? '').trim());
  if (/^(javascript|data|vbscript):/i.test(s)) return '';
  s = s.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/i, '$1'); // strip userinfo
  s = s.replace(/([?&](?:token|key|secret|password|api[_-]?key|access_token)=)[^&\s]*/gi, '$1[redacted]');
  return s.slice(0, 200);
}

// ---------- core maths ----------
export function deleteBy(r: RecordSet): number | null {
  const c = parseDate(r.collectedDate);
  if (c === null || r.retentionDays === null || !Number.isFinite(r.retentionDays) || r.retentionDays < 0) return null;
  return c + Math.floor(r.retentionDays) * DAY;
}
/** Known destroyed total; unknown-amount disposals make the true total unknown. */
export function destroyedTotal(recordId: string, disposals: Disposal[]): { known: number; hasUnknown: boolean; count: number } {
  let known = 0, hasUnknown = false, count = 0;
  for (const d of disposals) {
    if (d.recordId !== recordId) continue;
    count++;
    if (d.recordsDestroyed === null || !Number.isFinite(d.recordsDestroyed) || d.recordsDestroyed < 0) hasUnknown = true;
    else known += Math.floor(d.recordsDestroyed);
  }
  return { known, hasUnknown, count };
}
/** Remaining after partial disposals accumulate; null when count/amount unknown. */
export function remainingRecords(r: RecordSet, disposals: Disposal[] = []): number | null {
  if (r.records === null || !Number.isFinite(r.records)) return null;
  const t = destroyedTotal(r.id, disposals);
  if (t.hasUnknown) return null;
  return Math.max(0, Math.floor(r.records) - t.known);
}
export function isFullyDisposed(r: RecordSet, disposals: Disposal[] = []): boolean {
  if (r.disposed) return true;
  const rem = remainingRecords(r, disposals);
  return rem !== null && r.records !== null && r.records > 0 && rem === 0
    && destroyedTotal(r.id, disposals).count > 0;
}
export function statusOf(r: RecordSet, today = todayUtc(), disposals: Disposal[] = []): Status {
  if (isFullyDisposed(r, disposals)) return 'disposed';
  const db = deleteBy(r);
  if (db === null) return 'invalid';
  if (today > db) return r.legalHold ? 'hold-protected' : 'delete-now';
  if (db - today <= 30*DAY) return 'due-soon';
  return 'active';
}
/** Null when delete-by is unknown — never reported as 0 days overdue. */
export function daysOverdue(r: RecordSet, today = todayUtc()): number | null {
  const db = deleteBy(r); if (db === null) return null;
  return Math.max(0, Math.floor((today-db)/DAY));
}

export function findings(records: RecordSet[], disposals: Disposal[], today = todayUtc()): Finding[] {
  const eff = effectiveRecords(records);
  const effIds = new Set(eff.map(r => r.id));
  const effDisposals = disposals.filter(d => effIds.has(d.recordId) || !records.some(r => r.id === d.recordId));
  const out: Finding[] = [];
  const byId = new Map(eff.map(r => [r.id, r]));
  for (const r of eff) {
    const st = statusOf(r, today, effDisposals); const od = daysOverdue(r, today);
    const name = `${r.system} / ${r.category}`;
    const db = deleteBy(r);
    if (db === null && st !== 'disposed') out.push({severity:'high',code:'INVALID',recordId:r.id,message:`${name}: collected date or retention period is unknown/invalid — delete-by cannot be calculated, so nothing is assumed safe or overdue.`});
    if (st === 'delete-now') out.push({severity:(r.sensitivity==='high'||r.sensitivity==='special')?'critical':'high',code:'DELETE_NOW',recordId:r.id,message:`${name}: ${od}d past delete-by (${isoDay(db!)}), ${r.records === null ? 'unknown number of' : r.records.toLocaleString()} records, no legal hold — delete now.`});
    if (st === 'hold-protected') out.push({severity:'medium',code:'HOLD_CONFLICT',recordId:r.id,message:`${name}: ${od}d past delete-by BUT under legal hold — must NOT be deleted until the hold is released.`});
    if (st === 'due-soon' && r.legalHold) out.push({severity:'medium',code:'DUE_SOON_HELD',recordId:r.id,message:`${name}: delete-by ${isoDay(db!)} is within 30 days BUT under legal hold — do NOT schedule disposal; deletion stays paused until the hold is released.`});
    else if (st === 'due-soon') out.push({severity:'low',code:'DUE_SOON',recordId:r.id,message:`${name}: delete-by ${isoDay(db!)} is within 30 days — schedule disposal.`});
    if (r.legalHold && !r.holdReason.trim()) out.push({severity:'high',code:'HOLD_NO_REASON',recordId:r.id,message:`${name}: legal hold has no reason/matter recorded — an undocumented hold is not defensible.`});
    if (r.legalHold) {
      const hs = parseDate(r.holdSince);
      if (hs === null) out.push({severity:'medium',code:'HOLD_SINCE_UNKNOWN',recordId:r.id,message:`${name}: legal hold start date is unknown — record when the hold began.`});
      else if (today-hs > 365*DAY) out.push({severity:'medium',code:'HOLD_STALE',recordId:r.id,message:`${name}: legal hold is over a year old (${r.holdSince}) — re-confirm it is still required.`});
    }
    if (!r.owner.trim() && st !== 'disposed') out.push({severity:'medium',code:'NO_OWNER',recordId:r.id,message:`${name}: no owner accountable for deletion.`});
    if (!r.legalBasis.trim() && st !== 'disposed') out.push({severity:'medium',code:'NO_LEGAL_BASIS',recordId:r.id,message:`${name}: no legal basis recorded for keeping this data.`});
    if (r.records === null && st !== 'disposed') out.push({severity:'low',code:'UNKNOWN_RECORD_COUNT',recordId:r.id,message:`${name}: record count is unknown — excluded from record totals, not counted as 0.`});
    if (r.sensitivity === 'unknown' && st !== 'disposed') out.push({severity:'low',code:'UNKNOWN_SENSITIVITY',recordId:r.id,message:`${name}: sensitivity is unknown — classify it before prioritising disposal.`});
    const c = parseDate(r.collectedDate);
    if (c !== null && c > today) out.push({severity:'medium',code:'FUTURE_COLLECTED',recordId:r.id,message:`${name}: collected date ${r.collectedDate} is in the future — check the source data.`});
    if (st === 'disposed' && r.legalHold) out.push({severity:'critical',code:'DISPOSED_UNDER_HOLD',recordId:r.id,message:`${name}: marked disposed while under legal hold — investigate immediately.`});
    // partial / over-count disposals accumulate across the whole log
    const t = destroyedTotal(r.id, effDisposals);
    if (t.count > 0 && r.records !== null && t.known > r.records)
      out.push({severity:'medium',code:'DISPOSAL_OVERCOUNT',recordId:r.id,message:`Disposals for ${name} claim ${t.known.toLocaleString()} destroyed in total but inventory holds ${r.records.toLocaleString()}.`});
    else if (t.count > 0 && st !== 'disposed') {
      const rem = remainingRecords(r, effDisposals);
      out.push({severity:'low',code:'PARTIAL_DISPOSAL',recordId:r.id,message:`${name}: ${t.known.toLocaleString()} records destroyed so far${t.hasUnknown ? ' (plus an unknown amount)' : ''}, ${rem === null ? 'unknown number' : rem.toLocaleString()} remain — set is not fully disposed.`});
    }
  }
  for (const d of effDisposals) {
    const r = byId.get(d.recordId);
    if (!r) { out.push({severity:'medium',code:'DISPOSAL_ORPHAN',recordId:d.recordId,message:`Disposal ${d.id} references unknown record set ${d.recordId}.`}); continue; }
    if (r.legalHold) out.push({severity:'critical',code:'DISPOSED_UNDER_HOLD',recordId:r.id,message:`Disposal logged ${d.date} for ${r.system} / ${r.category} which is under legal hold.`});
    if (!d.actor.trim() || !d.method.trim()) out.push({severity:'low',code:'DISPOSAL_INCOMPLETE',recordId:r.id,message:`Disposal for ${r.system} is missing actor or method — weak evidence.`});
    if (parseDate(d.date) === null || d.recordsDestroyed === null || d.recordsDestroyed <= 0)
      out.push({severity:'medium',code:'DISPOSAL_INVALID',recordId:r.id,message:`Disposal for ${r.system} has an invalid date or unknown/non-positive destroyed count — remaining records cannot be verified from it.`});
  }
  const rank = {critical:0,high:1,medium:2,low:3};
  return out.sort((a,b)=>rank[a.severity]-rank[b.severity]);
}

export function canDispose(r: RecordSet, today = todayUtc(), disposals: Disposal[] = []): {ok:boolean; reason:string} {
  if (r.legalHold) return {ok:false, reason:'Under legal hold — deletion is paused until the hold is released.'};
  if (isFullyDisposed(r, disposals)) return {ok:false, reason:'Already fully disposed.'};
  if (deleteBy(r) === null) return {ok:false, reason:'Delete-by is unknown — fix the collected date / retention period first.'};
  const rem = remainingRecords(r, disposals);
  if (rem !== null && rem <= 0) return {ok:false, reason:'No records remain to dispose of.'};
  const st = statusOf(r, today, disposals);
  return {ok:true, reason: st==='delete-now' ? 'Past delete-by, no hold.' : st==='due-soon' ? 'Due within 30 days, no hold.' : 'Before delete-by — early disposal, note the justification.'};
}

/** Log a disposal: partial amounts accumulate and decrement the remaining
 *  count; the set flips to disposed only when the cumulative total covers it. */
export function applyDisposal(s: RadarState, d: Disposal, today = todayUtc()):
  { state: RadarState; ok: boolean; reason: string; remaining: number | null } {
  const r = s.records.find(x => x.id === d.recordId);
  if (!r) return { state: s, ok: false, reason: 'Unknown record set.', remaining: null };
  const gate = canDispose(r, today, s.disposals);
  if (!gate.ok) return { state: s, ok: false, reason: gate.reason, remaining: remainingRecords(r, s.disposals) };
  if (d.recordsDestroyed === null || !Number.isFinite(d.recordsDestroyed) || d.recordsDestroyed <= 0)
    return { state: s, ok: false, reason: 'Records destroyed must be a positive number — unknown amounts cannot evidence disposal.', remaining: remainingRecords(r, s.disposals) };
  if (!d.method.trim() || !d.actor.trim())
    return { state: s, ok: false, reason: 'Method and actor are required for disposal evidence.', remaining: remainingRecords(r, s.disposals) };
  const remBefore = remainingRecords(r, s.disposals);
  if (remBefore !== null && d.recordsDestroyed > remBefore)
    return { state: s, ok: false, reason: `Only ${remBefore.toLocaleString()} records remain — destroying ${d.recordsDestroyed.toLocaleString()} would over-count.`, remaining: remBefore };
  const disposals = [d, ...s.disposals];
  const rem = remainingRecords(r, disposals);
  const records = s.records.map(x => x.id === r.id
    ? { ...x, disposed: rem !== null && r.records !== null && r.records > 0 && rem === 0 }
    : x);
  return { state: { records, disposals }, ok: true,
    reason: rem === 0 ? 'All records destroyed — set disposed.' : `Partial disposal logged — ${rem === null ? 'unknown number' : rem.toLocaleString()} records remain.`,
    remaining: rem };
}
/** Inverse of logging a disposal: removing it restores the remaining count
 *  and un-disposes the set if the log no longer covers it. */
export function removeDisposal(s: RadarState, disposalId: string): RadarState {
  const d = s.disposals.find(x => x.id === disposalId);
  if (!d) return s;
  const disposals = s.disposals.filter(x => x.id !== disposalId);
  const records = s.records.map(r => {
    if (r.id !== d.recordId) return r;
    const rem = remainingRecords(r, disposals);
    const covered = rem !== null && r.records !== null && r.records > 0 && rem === 0
      && destroyedTotal(r.id, disposals).count > 0;
    return { ...r, disposed: covered };
  });
  return { records, disposals };
}

export function summary(records: RecordSet[], today = todayUtc(), disposals: Disposal[] = []) {
  const eff = effectiveRecords(records);
  const s = { total: eff.length, deleteNow:0, holdProtected:0, dueSoon:0, heldDueSoon:0,
    active:0, disposed:0, invalid:0, recordsOverdue:0, recordsHeld:0,
    recordsRemaining:0, unknownCountSets:0,
    sampleExcluded: records.length - eff.length,
    sampleOnly: eff.length > 0 && eff.every(isSampleRecord) };
  for (const r of eff) {
    const st = statusOf(r, today, disposals);
    if (st==='delete-now'){ s.deleteNow++; if (r.records===null) s.unknownCountSets++; else s.recordsOverdue+=Math.max(0,r.records); }
    else if (st==='hold-protected'){ s.holdProtected++; if (r.records===null) s.unknownCountSets++; else s.recordsHeld+=Math.max(0,r.records); }
    else if (st==='due-soon'){ if (r.legalHold) s.heldDueSoon++; else s.dueSoon++; }
    else if (st==='active') s.active++;
    else if (st==='disposed') s.disposed++;
    else s.invalid++;
    const rem = remainingRecords(r, disposals);
    if (rem !== null && st !== 'disposed') s.recordsRemaining += rem;
  }
  return s;
}

// ---------- India DPDP readiness ----------
export const DPDP = {
  date: '2027-05-13',
  label: 'India DPDP retention/erasure duties (DPDP Act s.8(7) + DPDP Rules 2025 Rule 8)',
  source: 'Source: DPDP Rules, 2025 (G.S.R. 846(E), notified 2025-11-13) phased commencement — retention/erasure duties from 2027-05-13. Not legal advice; confirm against current MeitY notifications.',
};
export function dpdpReadiness(records: RecordSet[], today = todayUtc(), disposals: Disposal[] = []) {
  const start = parseDate(DPDP.date)!;
  const eff = effectiveRecords(records);
  let extendingPast = 0, unknownDeleteBy = 0, overdueOrHeld = 0;
  for (const r of eff) {
    const st = statusOf(r, today, disposals);
    if (st === 'disposed') continue;
    const db = deleteBy(r);
    if (db === null) unknownDeleteBy++;
    else if (db > start) extendingPast++;
    if (st === 'delete-now' || st === 'hold-protected') overdueOrHeld++;
  }
  const daysUntil = Math.round((start - today) / DAY);
  return { date: DPDP.date, label: DPDP.label, source: DPDP.source, daysUntil,
    inForce: daysUntil <= 0, extendingPast, unknownDeleteBy, overdueOrHeld,
    message: daysUntil > 0
      ? `${DPDP.label} start ${DPDP.date} — ${daysUntil} days from today. ${extendingPast} record set(s) are kept past that date and need a working erasure process by then; ${unknownDeleteBy} have an unknown delete-by and cannot be assessed; ${overdueOrHeld} are already overdue or hold-protected.`
      : `${DPDP.label} have been in force since ${DPDP.date} (${-daysUntil} days ago). ${extendingPast} record set(s) are kept past that date; ${unknownDeleteBy} have an unknown delete-by and cannot be assessed; ${overdueOrHeld} are overdue or hold-protected.` };
}

// ---------- import parsing ----------
/** Blank / "indefinite" / garbage retention = unknown (null), never 0.
 *  Accepts days, "365 days", "7 years", "18 months", "2 weeks". */
export function parseRetention(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? Math.floor(v) : null;
  const s = String(v).trim().toLowerCase();
  if (!s || /^(unknown|indefinite|indefinitely|permanent|until\b|n\/?a|none|-)$/.test(s)) return null;
  const m = s.match(/^(\d+(?:\.\d+)?)\s*(d|day|days)?$/);
  if (m) return Math.floor(+m[1]);
  const u = s.match(/^(\d+(?:\.\d+)?)\s*(year|years|yr|yrs|y|month|months|mo|week|weeks|wk|wks)$/);
  if (u) {
    const n = +u[1], unit = u[2];
    if (unit.startsWith('y')) return Math.round(n * 365);
    if (unit.startsWith('mo')) return Math.round(n * 365 / 12);
    return Math.round(n * 7);
  }
  return null;
}
export function parseCount(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? Math.floor(v) : null;
  const s = String(v).trim().replace(/,/g, '');
  if (!s || /^(unknown|n\/?a|none|-)$/i.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}
const SENS: Sensitivity[] = ['low','medium','high','special','unknown'];
const normKey = (k: string) => k.toLowerCase().replace(/[^a-z0-9]/g, '');
const ALIASES: Record<string, string[]> = {
  id: ['id','recordid','ref','reference','activityid'],
  system: ['system','application','app','tool','platform','source system','processor','systemname','database','repository'],
  category: ['category','processingactivity','activity','purpose','datacategories','datacategory','recordtype','dataset','name','processingpurpose'],
  owner: ['owner','controller','department','responsible','dataowner','accountable','team','businessowner','dpo'],
  legalBasis: ['legalbasis','lawfulbasis','basis','lawfulground','legalground'],
  collectedDate: ['collecteddate','collectiondate','collected','startdate','created','createddate','datecollected','processingstart'],
  retentionDays: ['retentiondays','retention','retentionperiod','retentionperioddays','keepdays','retentiontime','storageduration','retentionrule'],
  records: ['records','recordcount','volume','numberofrecords','datasubjectscount','count','rows','subjects'],
  sensitivity: ['sensitivity','datasensitivity','classification','dataclassification'],
  legalHold: ['legalhold','hold','onhold','litigationhold'],
  holdReason: ['holdreason','holdmatter','matter','holdnotes'],
  holdSince: ['holdsince','holddate','holdstart'],
  disposed: ['disposed','deleted','erased'],
  sample: ['sample','issample'],
  source: ['source','provenance'],
  checkedAt: ['checkedat','checked','importedat','asof'],
};
function pick(raw: any, field: string): unknown {
  if (!raw || typeof raw !== 'object') return undefined;
  const byNorm = new Map(Object.keys(raw).map(k => [normKey(k), raw[k]]));
  for (const a of [field, ...(ALIASES[field] ?? [])]) {
    const v = byNorm.get(normKey(a));
    if (v !== undefined) return v;
  }
  return undefined;
}
const truthy = (v: unknown) => v === true || /^(true|yes|1|hold|y)$/i.test(String(v ?? '').trim());
const str = (v: unknown, n: number) => redactSecrets(String(v ?? '').trim()).slice(0, n);

function cleanRecord(raw: any, i: number, defaults: { source?: string; checkedAt?: string } = {}): RecordSet | null {
  if (!raw || typeof raw !== 'object') return null;
  const system = str(pick(raw, 'system'), 120);
  const category = str(pick(raw, 'category'), 120);
  if (!system || !category) return null;
  let sensitivity = String(pick(raw, 'sensitivity') ?? '').trim().toLowerCase() as Sensitivity;
  if (/special/.test(sensitivity)) sensitivity = 'special';
  else if (!SENS.includes(sensitivity)) {
    // RoPA "special category data: yes" style columns
    const sc = pick(raw, 'specialcategory') ?? (raw as any)['Special category data'];
    sensitivity = truthy(sc) ? 'special' : 'unknown';
  }
  const checkedRaw = String(pick(raw, 'checkedAt') ?? defaults.checkedAt ?? '').trim();
  return {
    id: str(pick(raw, 'id') ?? `imp-${i}-${system}`, 80) || `imp-${i}`,
    system, category,
    owner: str(pick(raw, 'owner'), 80),
    legalBasis: str(pick(raw, 'legalBasis'), 160),
    collectedDate: str(pick(raw, 'collectedDate'), 10),
    retentionDays: parseRetention(pick(raw, 'retentionDays')),
    records: parseCount(pick(raw, 'records')),
    sensitivity,
    legalHold: truthy(pick(raw, 'legalHold')),
    holdReason: str(pick(raw, 'holdReason'), 200),
    holdSince: str(pick(raw, 'holdSince'), 10),
    disposed: truthy(pick(raw, 'disposed')),
    sample: truthy(pick(raw, 'sample')) || /\(SAMPLE\)/i.test(system),
    source: safeSource(pick(raw, 'source') ?? defaults.source ?? '') || undefined,
    checkedAt: parseDate(checkedRaw) !== null ? checkedRaw.slice(0, 10) : undefined,
  };
}
function cleanDisposal(raw: any, i: number, defaults: { source?: string; checkedAt?: string } = {}): Disposal | null {
  if (!raw || typeof raw !== 'object') return null;
  const recordId = str(raw.recordId ?? raw.record_id ?? raw.recordset ?? '', 80);
  if (!recordId) return null;
  const checkedRaw = String(raw.checkedAt ?? defaults.checkedAt ?? '').trim();
  return {
    id: str(raw.id ?? `disp-imp-${i}`, 80) || `disp-imp-${i}`,
    recordId,
    date: str(raw.date ?? raw.disposedOn ?? raw.disposed_on ?? '', 10),
    method: str(raw.method, 120), actor: str(raw.actor, 80),
    recordsDestroyed: parseCount(raw.recordsDestroyed ?? raw.records_destroyed ?? raw.destroyed),
    certificate: str(raw.certificate, 120), note: str(raw.note, 200),
    sample: truthy(raw.sample),
    source: safeSource(raw.source ?? defaults.source ?? '') || undefined,
    checkedAt: parseDate(checkedRaw) !== null ? checkedRaw.slice(0, 10) : undefined,
  };
}
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'rule';

/** AWS S3 get-bucket-lifecycle-configuration JSON. Lifecycle rules carry no
 *  collected date / record count, so those stay unknown until edited. */
function parseS3(j: any, defaults: { checkedAt?: string }): RecordSet[] | null {
  const rules = j?.Rules ?? j?.LifecycleConfiguration?.Rules ?? j?.lifecycleConfiguration?.rules;
  if (!Array.isArray(rules) || !rules.some((r: any) => r && ('Expiration' in r || 'Transitions' in r || 'NoncurrentVersionExpiration' in r || 'Filter' in r || 'Status' in r))) return null;
  const bucket = str(j?.Bucket ?? j?.bucket ?? '', 80);
  return rules.map((rule: any, i: number) => {
    const prefix = rule?.Filter?.Prefix ?? rule?.Prefix ?? rule?.Filter?.And?.Prefix ?? '';
    const tag = rule?.Filter?.Tag ? `${rule.Filter.Tag.Key}=${rule.Filter.Tag.Value}` : '';
    const enabled = String(rule?.Status ?? 'Enabled').toLowerCase() === 'enabled';
    const expDays = rule?.Expiration?.Days;
    const expDate = rule?.Expiration?.Date;
    const noncurrent = rule?.NoncurrentVersionExpiration?.NoncurrentDays;
    const abort = rule?.AbortIncompleteMultipartUpload?.DaysAfterInitiation;
    let retention: number | null = null, kind = 'expiration';
    if (typeof expDays === 'number') retention = expDays;
    else if (typeof noncurrent === 'number') { retention = noncurrent; kind = 'noncurrent-version expiration'; }
    else if (typeof abort === 'number') { retention = abort; kind = 'abort incomplete multipart upload'; }
    if (!enabled) retention = null; // a disabled rule deletes nothing — unknown, not enforced
    const notes = [`AWS S3 lifecycle ${kind}`];
    if (!enabled) notes.push('rule DISABLED — not enforced');
    if (expDate) notes.push(`fixed expiration date ${String(expDate).slice(0,10)} (set collected date + retention via Edit)`);
    if (!expDays && !noncurrent && !abort && !expDate) notes.push('transition-only rule — no deletion scheduled');
    return cleanRecord({
      id: `s3-${bucket ? slug(bucket) + '-' : ''}${slug(String(rule?.ID ?? `rule-${i}`))}`,
      system: bucket ? `AWS S3 ${bucket}` : 'AWS S3',
      category: [prefix || tag || String(rule?.ID ?? `rule ${i+1}`)].join(' '),
      legalBasis: notes.join('; '),
      collectedDate: '', retentionDays: retention, records: null, sensitivity: 'unknown',
      source: 'AWS S3 lifecycle configuration import', checkedAt: defaults.checkedAt,
    }, i)!;
  }).filter(Boolean);
}
/** Azure Blob Storage lifecycle management policy JSON. */
function parseAzure(j: any, defaults: { checkedAt?: string }): RecordSet[] | null {
  const rules = j?.rules ?? j?.policy?.rules ?? j?.properties?.policy?.rules;
  if (!Array.isArray(rules) || !rules.some((r: any) => r?.definition?.actions || r?.type === 'Lifecycle')) return null;
  const account = str(j?.account ?? j?.storageAccount ?? j?.name ?? '', 80);
  return rules.map((rule: any, i: number) => {
    const def = rule?.definition ?? {};
    const prefixes: string[] = def?.filters?.prefixMatch ?? [];
    const blobTypes: string[] = def?.filters?.blobTypes ?? [];
    const enabled = rule?.enabled !== false;
    const a = def?.actions ?? {};
    const base = a?.baseBlob?.delete?.daysAfterModificationGreaterThan ?? a?.baseBlob?.delete?.daysAfterCreationGreaterThan;
    const snap = a?.snapshot?.delete?.daysAfterCreationGreaterThan;
    const ver = a?.version?.delete?.daysAfterCreationGreaterThan;
    let retention: number | null = null, kind = 'base blob delete';
    if (typeof base === 'number') retention = base;
    else if (typeof snap === 'number') { retention = snap; kind = 'snapshot delete'; }
    else if (typeof ver === 'number') { retention = ver; kind = 'version delete'; }
    if (!enabled) retention = null;
    const notes = [`Azure Blob lifecycle ${kind}`];
    if (!enabled) notes.push('rule DISABLED — not enforced');
    if (retention === null && enabled) notes.push('tiering-only rule — no deletion scheduled');
    return cleanRecord({
      id: `azure-${account ? slug(account) + '-' : ''}${slug(String(rule?.name ?? `rule-${i}`))}`,
      system: account ? `Azure Blob ${account}` : 'Azure Blob Storage',
      category: `${prefixes.join(', ') || String(rule?.name ?? `rule ${i+1}`)}${blobTypes.length ? ` (${blobTypes.join('/')})` : ''}`,
      legalBasis: notes.join('; '),
      collectedDate: '', retentionDays: retention, records: null, sensitivity: 'unknown',
      source: 'Azure Blob lifecycle policy import', checkedAt: defaults.checkedAt,
    }, i)!;
  }).filter(Boolean);
}

export interface ImportResult {
  records: RecordSet[]; disposals: Disposal[]; skipped: number;
  format: 'backup'|'json'|'csv'|'ropa-csv'|'s3-lifecycle'|'azure-lifecycle';
  isBackup: boolean; sample: boolean;
}
export function parseImport(text: string, opts: { checkedAt?: string; source?: string } = {}): ImportResult {
  const checkedAt = opts.checkedAt ?? isoDay(todayUtc());
  const t = text.trim();
  const empty: ImportResult = { records: [], disposals: [], skipped: 0, format: 'csv', isBackup: false, sample: false };
  if (!t) return empty;
  let rows: any[] = []; let disposalRows: any[] = [];
  let format: ImportResult['format'] = 'csv'; let isBackup = false;
  let prebuilt: RecordSet[] | null = null;
  if (t.startsWith('[') || t.startsWith('{')) {
    const j = JSON.parse(t);
    prebuilt = parseS3(j, { checkedAt }) ?? parseAzure(j, { checkedAt });
    if (prebuilt) format = parseS3(j, { checkedAt }) ? 's3-lifecycle' : 'azure-lifecycle';
    else if (Array.isArray(j)) { rows = j; format = 'json'; }
    else if (Array.isArray(j.records)) {
      rows = j.records; format = 'json';
      if (Array.isArray(j.disposals) || j.app === 'retentionradar') {
        isBackup = true; format = 'backup'; disposalRows = Array.isArray(j.disposals) ? j.disposals : [];
      }
    } else throw new Error('JSON must be an array, {records:[...]}, a RetentionRadar backup, an AWS S3 lifecycle config, or an Azure Blob lifecycle policy');
  } else {
    const body = t.split('\n').filter(l => !l.trimStart().startsWith('#')).join('\n');
    const lines = splitCsv(body); if (lines.length < 2) return empty;
    const head = lines[0].map(h => h.trim());
    const normHead = head.map(normKey);
    format = normHead.some(h => ['processingactivity','lawfulbasis','recordofprocessing','datacategories','purpose'].includes(h)) ? 'ropa-csv' : 'csv';
    rows = lines.slice(1).filter(l => !(l.length === 1 && !l[0].trim()))
      .map(l => Object.fromEntries(head.map((h, i) => [h, l[i] ?? ''])));
  }
  const sourceLabel = opts.source ?? ({ 's3-lifecycle': 'AWS S3 lifecycle configuration import',
    'azure-lifecycle': 'Azure Blob lifecycle policy import', 'ropa-csv': 'RoPA CSV import',
    backup: 'RetentionRadar backup restore', json: 'JSON import', csv: 'CSV import' } as const)[format];
  const seen = new Set<string>(); const out: RecordSet[] = []; let skipped = 0;
  const rawRecords: (RecordSet | null)[] = prebuilt ?? rows.slice(0, 5000).map((raw, i) => cleanRecord(raw, i, { source: sourceLabel, checkedAt }));
  rawRecords.forEach(r => {
    if (!r || seen.has(r.id)) { skipped++; return; }
    seen.add(r.id); out.push(r);
  });
  if (!prebuilt) skipped += Math.max(0, rows.length - 5000);
  const seenD = new Set<string>(); const disposals: Disposal[] = [];
  disposalRows.slice(0, 5000).forEach((raw, i) => {
    const d = cleanDisposal(raw, i, { source: sourceLabel, checkedAt });
    if (!d || seenD.has(d.id)) { skipped++; return; }
    seenD.add(d.id); disposals.push(d);
  });
  return { records: out, disposals, skipped, format, isBackup,
    sample: out.length > 0 && out.every(isSampleRecord) };
}
export function splitCsv(text:string): string[][] {
  const rows:string[][]=[]; let row:string[]=[], cell='', q=false;
  for (let i=0;i<text.length;i++){ const c=text[i];
    if (q){ if(c==='"'){ if(text[i+1]==='"'){cell+='"';i++;} else q=false; } else cell+=c; }
    else if (c==='"') q=true;
    else if (c===','){row.push(cell);cell='';}
    else if (c==='\n'){row.push(cell);rows.push(row);row=[];cell='';}
    else if (c!=='\r') cell+=c;
  }
  row.push(cell); rows.push(row); return rows;
}

/** Merge an import: backup restores (replaces, incl. disposals); a real
 *  import purges SAMPLE first and upserts by id so re-import dedupes. */
export function mergeImport(s: RadarState, imp: ImportResult):
  { state: RadarState; added: number; updated: number; purgedSample: boolean; restored: boolean } {
  if (imp.isBackup) {
    return { state: { records: imp.records, disposals: imp.disposals },
      added: imp.records.length, updated: 0, purgedSample: false, restored: true };
  }
  const purgedSample = hasSample(s) && imp.records.some(r => !isSampleRecord(r));
  const base = purgedSample ? purgeSample(s) : s;
  const byId = new Map(base.records.map(r => [r.id, r]));
  let added = 0, updated = 0;
  for (const r of imp.records) { if (byId.has(r.id)) updated++; else added++; byId.set(r.id, r); }
  const dById = new Map(base.disposals.map(d => [d.id, d]));
  for (const d of imp.disposals) dById.set(d.id, d);
  return { state: { records: [...byId.values()], disposals: [...dById.values()] },
    added, updated, purgedSample, restored: false };
}
/** First real manual add purges SAMPLE data. */
export function addRecordToState(s: RadarState, r: RecordSet): { state: RadarState; purgedSample: boolean } {
  const purgedSample = hasSample(s) && !isSampleRecord(r);
  const base = purgedSample ? purgeSample(s) : s;
  return { state: { ...base, records: [r, ...base.records.filter(x => x.id !== r.id)] }, purgedSample };
}
/** Edit-in-place: patch one record set, id and sample flag preserved. */
export function updateRecord(s: RadarState, id: string, patch: Partial<RecordSet>): RadarState {
  return { ...s, records: s.records.map(r => r.id === id
    ? { ...r, ...patch, id: r.id, sample: r.sample,
        source: patch.source !== undefined ? (safeSource(patch.source) || undefined) : r.source }
    : r) };
}

// ---------- export ----------
const guard = (v: string) => {
  const s = redactSecrets(v);
  return /^[=+\-@\t\r]/.test(s) || /^\s*(javascript|data|vbscript):/i.test(s) ? `'${s}` : s;
};
const csvCell = (v: unknown) => { const s = guard(String(v ?? '')); return /[",\n]/.test(s) ? `"${s.replace(/"/g,'""')}"` : s; };
export function auditCsv(records: RecordSet[], disposals: Disposal[], today = todayUtc()): string {
  const eff = effectiveRecords(records);
  const sampleOnly = eff.length > 0 && eff.every(isSampleRecord);
  const excluded = records.length - eff.length;
  const head = ['id','system','category','owner','legalBasis','collectedDate','retentionDays','deleteBy','status','daysOverdue','records','destroyedTotal','remainingRecords','sensitivity','legalHold','holdReason','disposals','sample','source','checkedAt'];
  const lines = [head.join(',')];
  for (const r of eff) {
    const db = deleteBy(r); const od = daysOverdue(r, today);
    const t = destroyedTotal(r.id, disposals); const rem = remainingRecords(r, disposals);
    lines.push([r.id, r.system, r.category, r.owner, r.legalBasis, r.collectedDate,
      r.retentionDays ?? 'unknown', db === null ? 'unknown' : isoDay(db), statusOf(r, today, disposals),
      od === null ? 'unknown' : od, r.records ?? 'unknown',
      t.hasUnknown ? `${t.known}+unknown` : t.known, rem ?? 'unknown',
      r.sensitivity, r.legalHold ? 'yes' : 'no', r.holdReason, t.count,
      isSampleRecord(r) ? 'SAMPLE' : '', safeSource(r.source ?? ''), r.checkedAt ?? ''].map(csvCell).join(','));
  }
  if (sampleOnly) lines.push('# SAMPLE data — not a finding about real record sets');
  if (excluded > 0) lines.push(`# SAMPLE data excluded from this export (${excluded} record set(s))`);
  return lines.join('\n');
}
/** Backup export: whitelisted fields only, secrets redacted, sample labelled.
 *  Restores round-trip via parseImport + mergeImport, disposals included. */
export function exportBackup(s: RadarState, exportedAt = new Date().toISOString()): string {
  const rec = (r: RecordSet) => ({ id: r.id, system: str(r.system,120), category: str(r.category,120),
    owner: str(r.owner,80), legalBasis: str(r.legalBasis,160), collectedDate: r.collectedDate,
    retentionDays: r.retentionDays, records: r.records, sensitivity: r.sensitivity,
    legalHold: r.legalHold, holdReason: str(r.holdReason,200), holdSince: r.holdSince,
    disposed: r.disposed, sample: isSampleRecord(r),
    source: safeSource(r.source ?? '') || undefined, checkedAt: r.checkedAt });
  const disp = (d: Disposal) => ({ id: d.id, recordId: d.recordId, date: d.date,
    method: str(d.method,120), actor: str(d.actor,80), recordsDestroyed: d.recordsDestroyed,
    certificate: str(d.certificate,120), note: str(d.note,200), sample: d.sample === true,
    source: safeSource(d.source ?? '') || undefined, checkedAt: d.checkedAt });
  return JSON.stringify({ app: 'retentionradar', version: '0.2.0', exportedAt,
    sample: s.records.length > 0 && s.records.every(isSampleRecord),
    records: s.records.map(rec), disposals: s.disposals.map(disp) }, null, 2);
}

export function sampleData(today = todayUtc()): RadarState {
  const d = (off:number) => isoDay(today + off*DAY);
  const base = { sample: true, source: 'SAMPLE data', checkedAt: isoDay(today) };
  const records: RecordSet[] = [
    {id:'crm-leads',system:'CRM (SAMPLE)',category:'Old marketing leads',owner:'Growth',legalBasis:'Consent',collectedDate:d(-900),retentionDays:730,records:18400,sensitivity:'medium',legalHold:false,holdReason:'',holdSince:'',disposed:false,...base},
    {id:'hr-applicants',system:'HR ATS (SAMPLE)',category:'Rejected applicants',owner:'People',legalBasis:'Legitimate interest',collectedDate:d(-500),retentionDays:365,records:3200,sensitivity:'high',legalHold:true,holdReason:'Employment tribunal matter ET-2026-114',holdSince:d(-60),disposed:false,...base},
    {id:'support-chats',system:'Support desk (SAMPLE)',category:'Chat transcripts',owner:'Support',legalBasis:'Contract',collectedDate:d(-340),retentionDays:365,records:92100,sensitivity:'medium',legalHold:false,holdReason:'',holdSince:'',disposed:false,...base},
    {id:'billing',system:'Billing (SAMPLE)',category:'Invoices',owner:'Finance',legalBasis:'Legal obligation (tax)',collectedDate:d(-1000),retentionDays:2555,records:54000,sensitivity:'high',legalHold:false,holdReason:'',holdSince:'',disposed:false,...base},
    {id:'old-backups',system:'Backups (SAMPLE)',category:'Legacy DB snapshots',owner:'',legalBasis:'',collectedDate:d(-1400),retentionDays:365,records:42,sensitivity:'special',legalHold:false,holdReason:'',holdSince:'',disposed:false,...base},
  ];
  const disposals: Disposal[] = [{id:'disp-1',recordId:'crm-leads',date:d(-200),method:'Crypto-shredding',actor:'IT Ops',recordsDestroyed:1200,certificate:'CERT-2026-08',note:'Partial purge of unsubscribed leads',...base}];
  return { records, disposals };
}
