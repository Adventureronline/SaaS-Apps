export const VERSION = '0.3.0';
export type Status = 'yes' | 'partial' | 'no' | 'unknown';
export type Freshness = 'fresh' | 'stale' | 'unknown';

export interface AutoEvidenceItem {
  id: string; label: string; status: Status; detail: string;
  source: string; checkedAt: string; // provenance: where + when
}
export interface Suggestion {
  status: Status; detail: string; source: string; checkedAt: string;
  items: AutoEvidenceItem[];
}
export interface Control {
  id: string; name: string; category: string; weight: number; status: Status;
  evidence: string; owner: string; due: string; fix: string; source: string;
  evidenceDate: string; // YYYY-MM-DD the evidence was gathered, '' = unknown date
  checkedAt: string;    // ISO timestamp of last edit / live check (provenance), '' = never
  cyberEssentials: string; nistCsf: string; // indicative framework mapping, not certification
  suggestion?: Suggestion | null; // auto-evidence awaiting human confirmation
}

/** Framework refs are indicative/generic mapping aids only — ShieldScore is
 *  not Cyber Essentials or NIST CSF certification and confers neither. */
export const CONTROLS: Omit<Control, 'status' | 'evidence' | 'owner' | 'due' | 'source' | 'evidenceDate' | 'checkedAt' | 'suggestion'>[] = [
  { id: 'mfa', name: 'MFA on email & admin accounts', category: 'Identity', weight: 15, fix: 'Enforce MFA for all staff, admins first', cyberEssentials: 'User access control', nistCsf: 'PR.AA Identity Management, Authentication & Access Control' },
  { id: 'backup', name: 'Backups tested (restore drill)', category: 'Recovery', weight: 15, fix: 'Run a restore drill and record the date and result', cyberEssentials: 'Secure configuration (indicative — no direct CE backup theme)', nistCsf: 'PR.DS Data Security · RC.RP Recovery Planning' },
  { id: 'patch', name: 'Patching within policy', category: 'Devices', weight: 12, fix: 'Patch overdue devices and record the exceptions', cyberEssentials: 'Security update management', nistCsf: 'PR.PS Platform Security' },
  { id: 'edr', name: 'EDR/antivirus on every device', category: 'Devices', weight: 10, fix: 'Install EDR on uncovered devices', cyberEssentials: 'Malware protection', nistCsf: 'DE.CM Continuous Monitoring · PR.PS Platform Security' },
  { id: 'dmarc', name: 'Email DMARC/SPF enforced', category: 'Email', weight: 10, fix: 'Publish SPF and move DMARC to quarantine/reject', cyberEssentials: 'Secure configuration (indicative)', nistCsf: 'PR.DS Data Security · PR.AA Identity Management, Authentication & Access Control' },
  { id: 'passwords', name: 'Password manager in use', category: 'Identity', weight: 8, fix: 'Roll out a password manager to every team', cyberEssentials: 'User access control', nistCsf: 'PR.AA Identity Management, Authentication & Access Control' },
  { id: 'training', name: 'Staff phishing training', category: 'People', weight: 7, fix: 'Run training plus a phishing simulation', cyberEssentials: 'User access control (indicative — no direct CE training theme)', nistCsf: 'PR.AT Awareness & Training' },
  { id: 'access', name: 'Leaver access removed promptly', category: 'Identity', weight: 8, fix: 'Offboarding checklist completed within 24h', cyberEssentials: 'User access control', nistCsf: 'PR.AA Identity Management, Authentication & Access Control' },
  { id: 'encryption', name: 'Disk encryption on laptops', category: 'Devices', weight: 7, fix: 'Enable BitLocker/FileVault and escrow recovery keys', cyberEssentials: 'Secure configuration', nistCsf: 'PR.DS Data Security' },
  { id: 'incident', name: 'Incident response plan', category: 'Governance', weight: 8, fix: 'Write a 1-page IR plan with named contacts', cyberEssentials: 'No direct CE theme (indicative governance)', nistCsf: 'RS.MA Incident Management · GV.RM Risk Management Strategy' },
]; // weights sum to 100

const iso = (d: Date) => d.toISOString().slice(0, 10);
const plusDays = (base: Date, n: number) => { const d = new Date(base); d.setDate(d.getDate() + n); return iso(d); };
export const isValidDate = (s: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s || '')) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && iso(d) === s;
};

/** Clearly-labelled sample for a fictional 42-person firm. Due dates and
 *  evidence dates are relative to today so the sample never goes stale. */
export function sample(now = new Date()): Control[] {
  const rows: [Status, string, string, number, number][] = [
    ['yes', 'SAMPLE — MFA enforced for 42/42 mailboxes, admins use hardware keys', 'IT Lead', 90, 20],
    ['partial', 'SAMPLE — nightly backups run; last restore drill covered files only, not the finance VM', 'IT Lead', 14, 45],
    ['partial', 'SAMPLE — 6 of 48 laptops >30 days behind on OS patches', 'Ops Manager', 7, 10],
    ['yes', 'SAMPLE — EDR agent reporting on 48/48 laptops and 3 servers', 'IT Lead', 60, 15],
    ['no', 'SAMPLE — DMARC still p=none (monitoring only), SPF present', 'IT Lead', 21, 12],
    ['partial', 'SAMPLE — password manager rolled out to finance + IT (18/42 staff)', 'Ops Manager', 30, 30],
    ['no', 'SAMPLE — last phishing training was over a year ago; 9 new joiners untrained', 'HR Lead', 45, 60],
    ['yes', 'SAMPLE — last 4 leavers deprovisioned same day, checklist signed', 'HR Lead', 90, 25],
    ['unknown', 'SAMPLE — encryption status not yet inventoried for remote laptops', 'IT Lead', 10, 5],
    ['no', 'SAMPLE — no written IR plan; escalation contacts live in one inbox', 'Director', 30, 40],
  ];
  return CONTROLS.map((c, i) => ({
    ...c, status: rows[i][0], evidence: rows[i][1], owner: rows[i][2],
    due: plusDays(now, rows[i][3]), evidenceDate: plusDays(now, -rows[i][4]),
    checkedAt: '', source: 'SAMPLE', suggestion: null,
  }));
}

/** Empty starting point: every control unknown, no invented evidence. */
export function blank(): Control[] {
  return CONTROLS.map(c => ({ ...c, status: 'unknown' as Status, evidence: '', owner: '', due: '', evidenceDate: '', checkedAt: '', source: 'manual', suggestion: null }));
}

export const isSample = (cs: Control[]) => cs.some(c => c.source === 'SAMPLE');
/** Drop every SAMPLE row back to blank unknown; real rows are kept as-is.
 *  Called automatically on the first real import / edit / live check so
 *  sample data can never merge into a real score or export. */
export function purgeSample(cs: Control[]): Control[] {
  if (!isSample(cs)) return cs;
  const blanks = new Map(blank().map(c => [c.id, c]));
  return cs.map(c => (c.source === 'SAMPLE' ? blanks.get(c.id)! : c));
}

/* ---------- scoring, staleness ----------
 * Transparent rule (shown in the UI):
 *  - yes = full weight, partial = half, no = 0.
 *  - unknown = NOT assessed: contributes 0 to the floor score but is never
 *    a pass or a fail; if NOTHING is assessed the score is null
 *    ("not assessed"), never 0 / "Exposed". An all-"no" assessment is a
 *    real assessment and legitimately scores 0 / "Exposed".
 *  - Evidence freshness: dated within 365 days = fresh (full contribution).
 *    Older than 365 days = STALE, needs re-verify: contribution halved.
 *    Missing / invalid / future evidence date = freshness UNKNOWN (not
 *    fresh): contribution halved until a real date is recorded. */
export const STALE_AFTER_DAYS = 365;
export function freshness(c: Pick<Control, 'evidenceDate'>, today = iso(new Date())): Freshness {
  if (!isValidDate(c.evidenceDate) || !isValidDate(today)) return 'unknown';
  const ageDays = Math.round((Date.parse(today + 'T00:00:00Z') - Date.parse(c.evidenceDate + 'T00:00:00Z')) / 86400000);
  if (ageDays < 0) return 'unknown'; // future-dated evidence cannot be fresh proof
  return ageDays > STALE_AFTER_DAYS ? 'stale' : 'fresh';
}
const pts = (s: Status) => (s === 'yes' ? 1 : s === 'partial' ? 0.5 : 0);
/** Points this control actually contributes today, after staleness decay. */
export function contribution(c: Control, today = iso(new Date())): number {
  const base = c.weight * pts(c.status);
  if (!base) return 0;
  return freshness(c, today) === 'fresh' ? base : base / 2;
}
export const isAssessed = (cs: Control[]) => cs.some(c => c.status !== 'unknown');
/** Weighted score /100, or null when nothing is assessed (blank /
 *  all-unknown / empty) — "not assessed", never 0. */
export function score(cs: Control[], today = iso(new Date())): number | null {
  const max = cs.reduce((a, c) => a + c.weight, 0);
  if (!max || !isAssessed(cs)) return null;
  return Math.round((cs.reduce((a, c) => a + contribution(c, today), 0) / max) * 100);
}
export function assessmentSummary(cs: Control[], today = iso(new Date())) {
  const assessedWeight = cs.filter(c => c.status !== 'unknown').reduce((a, c) => a + c.weight, 0);
  const totalWeight = cs.reduce((a, c) => a + c.weight, 0);
  return {
    score: score(cs, today), assessedWeight, totalWeight,
    unknownWeight: totalWeight - assessedWeight,
    stale: cs.filter(c => c.status !== 'unknown' && freshness(c, today) === 'stale').length,
    unknownFreshness: cs.filter(c => (c.status === 'yes' || c.status === 'partial') && freshness(c, today) === 'unknown').length,
    sample: isSample(cs),
  };
}
export function gaps(cs: Control[], today = iso(new Date())) {
  return cs.filter(c => c.status !== 'yes' || freshness(c, today) !== 'fresh')
    .map(c => ({ ...c, lost: +(c.weight - contribution(c, today)).toFixed(1), freshness: freshness(c, today) }))
    .filter(c => c.lost > 0)
    .sort((a, b) => b.lost - a.lost || a.name.localeCompare(b.name));
}
export function grade(s: number | null) {
  if (s === null) return 'Not assessed';
  return s >= 85 ? 'Strong' : s >= 65 ? 'Fair' : s >= 45 ? 'At risk' : 'Exposed';
}
export function counts(cs: Control[]) {
  const n: Record<Status, number> = { yes: 0, partial: 0, no: 0, unknown: 0 };
  cs.forEach(c => { n[c.status]++; });
  return n;
}
export function categoryScores(cs: Control[], today = iso(new Date())) {
  const by = new Map<string, Control[]>();
  cs.forEach(c => by.set(c.category, [...(by.get(c.category) || []), c]));
  return [...by.entries()]
    .map(([category, list]) => ({ category, score: score(list, today) }))
    .sort((a, b) => (a.score ?? -1) - (b.score ?? -1) || a.category.localeCompare(b.category));
}
export function isOverdue(c: Control, today = iso(new Date())) {
  return !!c.due && c.status !== 'yes' && c.due < today;
}

/* ---------- edit-in-place (first real edit purges SAMPLE) ---------- */
export function updateControl(cs: Control[], id: string, patch: Partial<Control>, now = new Date()): Control[] {
  const target = cs.find(c => c.id === id);
  if (!target) return cs;
  const wasSample = target.source === 'SAMPLE';
  const base = purgeSample(cs);
  return base.map(c => {
    if (c.id !== id) return c;
    const p: Partial<Control> = { ...patch };
    if (wasSample) {
      // Editing a sample row starts from blank: sample text can never be
      // silently adopted as real evidence. Text typed after the sample
      // text (append-editing the pre-filled field) is kept, the rest isn't.
      for (const k of ['evidence', 'owner'] as const) {
        if (typeof p[k] === 'string') {
          const old = target[k];
          p[k] = old && p[k]!.startsWith(old) ? p[k]!.slice(old.length).trim() : (p[k]!.includes('SAMPLE') ? '' : p[k]);
        }
      }
    }
    const next: Control = { ...c, ...p, id: c.id, source: p.source ?? 'manual', checkedAt: now.toISOString() };
    // A fresh human attestation with no date recorded is dated today;
    // an explicitly cleared/invalid date stays unknown-freshness.
    if ((patch.status !== undefined || patch.evidence !== undefined) && patch.evidenceDate === undefined && !next.evidenceDate)
      next.evidenceDate = iso(now);
    if (next.evidenceDate && !isValidDate(next.evidenceDate)) next.evidenceDate = '';
    return next;
  });
}

/* ---------- import (dedupe, sample purge) ---------- */
function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = []; let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some(v => v.trim())) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell); if (row.some(v => v.trim())) rows.push(row);
  if (!rows.length) return [];
  const head = rows[0].map(h => h.trim().toLowerCase());
  return rows.slice(1).map(v => Object.fromEntries(head.map((h, i) => [h, (v[i] ?? '').trim()])));
}

function mapStatus(raw: string): Status | null {
  const s = raw.trim().toLowerCase().replace(/[\s_-]+/g, ' ');
  if (!s) return null;
  if (/^(unknown|unsure|not assessed|n\/a|na)$/.test(s)) return 'unknown';
  if (/^(partial|partially|in progress|warn|warning|amber|some)$/.test(s)) return 'partial';
  if (/^(no|none|fail|failed|failing|overdue|missing|not done|not compliant|non compliant|absent)$/.test(s)) return 'no';
  if (/^(yes|pass|passed|passing|compliant|done|complete|completed|enforced|present|ok)$/.test(s)) return 'yes';
  return null; // unrecognised wording is never guessed into a score
}

export function parseImport(text: string, cs: Control[], now = new Date()) {
  let rows: any[] = [];
  try {
    const j = JSON.parse(text);
    rows = Array.isArray(j) ? j : j.controls || j.cs || j.findings || [];
  } catch { rows = parseCsv(text); }
  if (!Array.isArray(rows)) rows = [];
  // Dedupe: duplicate rows for one control collapse (last wins), counted once.
  const byId = new Map<string, any>();
  let duplicates = 0;
  for (const r of rows) {
    const id = String(r?.id ?? r?.control_id ?? '').trim().toLowerCase();
    const name = String(r?.control ?? r?.name ?? '').trim().toLowerCase();
    const hit = CONTROLS.find(c => c.id === id || c.name.toLowerCase() === name);
    if (!hit) continue;
    if (byId.has(hit.id)) duplicates++;
    byId.set(hit.id, r);
  }
  const matched = byId.size;
  if (!matched) return { updated: cs, matched: 0, duplicates, purgedSample: false };
  // First real import auto-clears SAMPLE before merging — never merges over it.
  const purgedSample = isSample(cs);
  const base = purgeSample(cs);
  const updated = base.map(c => {
    const r = byId.get(c.id);
    if (!r) return c;
    const status = mapStatus(String(r.status ?? r.state ?? r.result ?? '')) ?? c.status;
    const evDate = String(r.evidenceDate ?? r.evidence_date ?? '').trim();
    return {
      ...c, status,
      evidence: String(r.evidence ?? r.note ?? c.evidence),
      owner: String(r.owner ?? c.owner),
      due: isValidDate(String(r.due ?? '')) ? String(r.due) : (r.due === undefined ? c.due : ''),
      // No evidence date in the file = freshness unknown; never fabricate one.
      evidenceDate: isValidDate(evDate) ? evDate : '',
      source: 'imported', checkedAt: now.toISOString(), suggestion: null,
    };
  });
  return { updated, matched, duplicates, purgedSample };
}

/* ---------- export (sample labelled, secrets redacted, formulas dead) ---------- */
export function redactSecrets(v: string): string {
  return v
    .replace(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [redacted]')
    .replace(/\b(api[_-]?key|access[_-]?token|secret|password|passwd|token)\s*[:=]\s*\S+/gi, '$1=[redacted]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[redacted]')
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, '[redacted]')
    .replace(/\bghp_[A-Za-z0-9]{20,}\b/g, '[redacted]');
}
export const csvEscape = (v: string) => {
  const clean = redactSecrets(v);
  const safe = /^\s*([=+\-@\t\r]|javascript:|data:text\/html)/i.test(clean) ? "'" + clean : clean;
  return /[",\n\r]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
};
export function toCsv(cs: Control[], today = iso(new Date())) {
  const head = 'id,control,category,weight,status,contribution_pts,freshness,evidence,evidence_date,owner,due,source,checked_at,cyber_essentials_indicative,nist_csf_indicative,fix';
  const lines = cs.map(c => [
    c.id, c.name, c.category, c.weight, c.status, contribution(c, today),
    c.status === 'unknown' ? 'not assessed' : freshness(c, today),
    c.source === 'SAMPLE' && !c.evidence.startsWith('SAMPLE') ? `SAMPLE — ${c.evidence}` : c.evidence,
    c.evidenceDate, c.owner, c.due, c.source, c.checkedAt, c.cyberEssentials, c.nistCsf, c.fix,
  ].map(x => csvEscape(String(x))).join(','));
  return head + '\n' + lines.join('\n') + '\n';
}

/* ---------- backup / restore round-trip ---------- */
export interface Snapshot { date: string; score: number }
export function addSnapshot(snaps: Snapshot[], date: string, s: number | null): Snapshot[] {
  if (s === null || !isValidDate(date)) return snaps; // not assessed / sample: no trend point
  return [...snaps.filter(x => x.date !== date), { date, score: s }].sort((a, b) => a.date.localeCompare(b.date));
}
export function makeBackup(cs: Control[], snaps: Snapshot[], now = new Date()) {
  return {
    app: 'ShieldScore', version: VERSION, exported: now.toISOString(),
    sample: isSample(cs), // labelled in the file, never passed off as real
    note: 'Framework mapping is indicative only, not Cyber Essentials / NIST CSF certification.',
    cs, snaps,
  };
}
const STATUSES: Status[] = ['yes', 'partial', 'no', 'unknown'];
function sanitizeControl(base: Control, saved: any): Control {
  if (!saved || typeof saved !== 'object') return base;
  const sug = saved.suggestion;
  return {
    ...base,
    status: STATUSES.includes(saved.status) ? saved.status : 'unknown',
    evidence: String(saved.evidence ?? ''), owner: String(saved.owner ?? ''),
    due: isValidDate(String(saved.due ?? '')) ? saved.due : '',
    evidenceDate: isValidDate(String(saved.evidenceDate ?? '')) ? saved.evidenceDate : '',
    checkedAt: typeof saved.checkedAt === 'string' ? saved.checkedAt : '',
    source: String(saved.source ?? 'manual'),
    suggestion: sug && STATUSES.includes(sug.status) && typeof sug.detail === 'string'
      ? {
          status: sug.status, detail: sug.detail, source: String(sug.source ?? 'auto-evidence'),
          checkedAt: String(sug.checkedAt ?? ''),
          items: Array.isArray(sug.items) ? sug.items.filter((i: any) => i && STATUSES.includes(i.status))
            .map((i: any) => ({ id: String(i.id ?? ''), label: String(i.label ?? ''), status: i.status, detail: String(i.detail ?? ''), source: String(i.source ?? ''), checkedAt: String(i.checkedAt ?? '') })) : [],
        }
      : null,
  };
}
/** Restore a ShieldScore backup (current or legacy {cs,snaps}). Returns null
 *  for anything that is not a recognisable backup — never half-restores. */
export function parseBackup(text: string): { cs: Control[]; snaps: Snapshot[]; sample: boolean } | null {
  let j: any;
  try { j = JSON.parse(text); } catch { return null; }
  if (!j || typeof j !== 'object' || !Array.isArray(j.cs)) return null;
  if (j.app !== undefined && j.app !== 'ShieldScore') return null;
  // Dedupe by control id (last wins); unknown ids are dropped, missing
  // controls come back unknown — a restore never invents answers.
  const byId = new Map<string, any>();
  for (const r of j.cs) if (r && CONTROLS.some(c => c.id === r.id)) byId.set(r.id, r);
  if (!byId.size) return null;
  const cs = blank().map(base => sanitizeControl(base, byId.get(base.id)));
  const snapByDate = new Map<string, Snapshot>();
  for (const x of Array.isArray(j.snaps) ? j.snaps : [])
    if (isValidDate(String(x?.date ?? '')) && Number.isFinite(x?.score))
      snapByDate.set(x.date, { date: x.date, score: Math.max(0, Math.min(100, Math.round(x.score))) });
  return { cs, snaps: [...snapByDate.values()].sort((a, b) => a.date.localeCompare(b.date)), sample: isSample(cs) };
}
export { sanitizeControl };

/* ---------- live email DNS (DMARC + SPF) ----------
 * A successful DNS answer with no record = missing ('no').
 * A failed / SERVFAIL / truncated lookup = 'unknown' — never reported as missing. */
export interface DnsAnswer { status: number; txt: string[]; records?: string[]; ad?: boolean } // status = DNS RCODE (0 ok, 3 NXDOMAIN)
export function validDomain(d: string) {
  const s = d.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(s) ? s : null;
}
const cleanTxt = (t: string) => t.replace(/"\s*"/g, '').replace(/"/g, '');
export function dmarcVerdict(a: DnsAnswer): { status: Status; detail: string } {
  if (a.status === 3) return { status: 'no', detail: 'No DMARC record (_dmarc not found in DNS)' };
  if (a.status !== 0) return { status: 'unknown', detail: `DMARC lookup failed (DNS status ${a.status}) — result unknown, not missing` };
  const records = a.txt.map(cleanTxt).filter(t => /^\s*v=DMARC1\b/i.test(t));
  if (!records.length) return { status: 'no', detail: 'No DMARC record published at _dmarc' };
  if (records.length > 1) return { status: 'partial', detail: `${records.length} DMARC records published — receivers must ignore all of them (RFC 7489), so nothing is enforced` };
  const d = records[0];
  const p = /;\s*p\s*=\s*(none|quarantine|reject)\b/i.exec(d)?.[1]?.toLowerCase();
  if (!p) return { status: 'partial', detail: `DMARC record present but no valid p= policy: ${d}` };
  if (p === 'none') return { status: 'partial', detail: `DMARC p=none (monitoring only, not enforced): ${d}` };
  const pct = /;\s*pct\s*=\s*(\d{1,3})\b/i.exec(d)?.[1];
  if (pct !== undefined && Number(pct) < 100)
    return { status: 'partial', detail: `DMARC p=${p} but pct=${pct} (only ${pct}% of mail covered): ${d}` };
  return { status: 'yes', detail: `DMARC p=${p} enforced: ${d}` };
}
export function spfVerdict(a: DnsAnswer): { status: Status; detail: string } {
  if (a.status === 3) return { status: 'no', detail: 'No SPF record (domain not found in DNS)' };
  if (a.status !== 0) return { status: 'unknown', detail: `SPF lookup failed (DNS status ${a.status}) — result unknown, not missing` };
  const records = a.txt.map(cleanTxt).filter(t => /^\s*v=spf1\b/i.test(t));
  if (!records.length) return { status: 'no', detail: 'No SPF record published' };
  if (records.length > 1) return { status: 'partial', detail: `${records.length} SPF records published — SPF permerror, receivers may reject the check` };
  const s = records[0];
  if (/\s\+all\b/.test(s)) return { status: 'partial', detail: `SPF present but +all allows anyone to send: ${s}` };
  return { status: 'yes', detail: `SPF present: ${s}` };
}
/** Combined verdict for the DMARC/SPF control. */
export function emailVerdict(dmarc: DnsAnswer, spf: DnsAnswer): { status: Status; detail: string } {
  const d = dmarcVerdict(dmarc), s = spfVerdict(spf);
  const detail = `${d.detail} · ${s.detail}`;
  if (d.status === 'no') return { status: 'no', detail };
  if (d.status === 'unknown' || s.status === 'unknown') return { status: 'unknown', detail };
  if (d.status === 'yes' && s.status === 'yes') return { status: 'yes', detail };
  return { status: 'partial', detail };
}

/** DMARC is inherited from the organizational domain: for mail.example.com
 *  receivers fall back to _dmarc.example.com. Walk up parent domains so a
 *  subdomain is never falsely reported as missing DMARC. Stops (unknown)
 *  on a failed lookup rather than claiming absence. */
export async function resolveDmarc(domain: string, doh: (name: string) => Promise<DnsAnswer>): Promise<{ answer: DnsAnswer; inheritedFrom: string | null }> {
  const labels = domain.split('.');
  for (let i = 0; i <= labels.length - 2; i++) {
    const candidate = labels.slice(i).join('.');
    const answer = await doh(`_dmarc.${candidate}`);
    const hasRecord = answer.txt.some(t => /^\s*v=DMARC1\b/i.test(cleanTxt(t)));
    if (hasRecord) return { answer, inheritedFrom: i ? candidate : null };
    if (answer.status !== 0 && answer.status !== 3) return { answer, inheritedFrom: null }; // lookup failed: unknown
    // no record here (incl. NXDOMAIN): DMARC may still be inherited from a parent
  }
  return { answer: { status: 0, txt: [] }, inheritedFrom: null }; // checked every parent: genuinely missing
}

/* ---------- auto-evidence beyond DMARC/SPF (all DoH / CORS-bound) ----------
 * Every signal is a SUGGESTION with provenance. A failed lookup/fetch is
 * 'unknown', never 'no'. Nothing here overwrites a human attestation:
 * the user confirms or dismisses each suggestion explicitly. */
export function caaVerdict(a: DnsAnswer): { status: Status; detail: string } {
  if (a.status === 3) return { status: 'no', detail: 'No CAA record (domain not found in DNS) — any CA may issue certificates' };
  if (a.status !== 0) return { status: 'unknown', detail: `CAA lookup failed (DNS status ${a.status}) — result unknown, not missing` };
  const records = (a.records ?? a.txt).map(cleanTxt).filter(Boolean);
  if (!records.length) return { status: 'no', detail: 'No CAA record published — any CA may issue certificates for this domain' };
  return { status: 'yes', detail: `CAA restricts certificate issuance: ${records.join(' · ')}` };
}
export function mtaStsVerdict(a: DnsAnswer): { status: Status; detail: string } {
  if (a.status === 3) return { status: 'no', detail: 'No MTA-STS record (_mta-sts not found) — inbound mail TLS is opportunistic' };
  if (a.status !== 0) return { status: 'unknown', detail: `MTA-STS lookup failed (DNS status ${a.status}) — result unknown, not missing` };
  const rec = a.txt.map(cleanTxt).find(t => /^\s*v=STSv1\b/i.test(t));
  return rec
    ? { status: 'yes', detail: `MTA-STS published: ${rec}` }
    : { status: 'no', detail: 'No MTA-STS record published at _mta-sts — inbound mail TLS is opportunistic' };
}
export function dnssecVerdict(a: DnsAnswer): { status: Status; detail: string } {
  if (a.status !== 0 && a.status !== 3)
    return { status: 'unknown', detail: `DNSSEC lookup failed (DNS status ${a.status}) — result unknown` };
  if (a.ad) return { status: 'yes', detail: 'DNSSEC validated by the resolver (AD flag set on the DNS answer)' };
  if ((a.records ?? []).length) return { status: 'partial', detail: 'DNSKEY records published but the answer was not DNSSEC-validated (no AD flag)' };
  return { status: 'no', detail: 'No DNSSEC validation (no AD flag, no DNSKEY records) — DNS answers for this domain are unauthenticated' };
}
/** Security headers, only where CORS lets the browser read them. A failed
 *  fetch (offline, CORS, TLS, no site) is unknown — never a fail. Headers
 *  not readable via CORS are not claimed missing: some readable = partial,
 *  none readable = unknown. */
export function headersVerdict(r: { ok: boolean; headers?: Record<string, string> }): { status: Status; detail: string } {
  if (!r.ok) return { status: 'unknown', detail: 'Security-headers check could not read https:// response (CORS/offline/no site) — result unknown, not missing' };
  const h = Object.fromEntries(Object.entries(r.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
  const wanted: [string, string][] = [
    ['strict-transport-security', 'HSTS'], ['content-security-policy', 'CSP'],
    ['x-content-type-options', 'X-Content-Type-Options'], ['x-frame-options', 'X-Frame-Options'],
  ];
  const present = wanted.filter(([k]) => h[k]).map(([, label]) => label);
  if (present.length === wanted.length) return { status: 'yes', detail: `Security headers readable via CORS: ${present.join(', ')} all present` };
  if (present.length) return { status: 'partial', detail: `Security headers readable via CORS: ${present.join(', ')} present; others not readable/present — verify server-side` };
  return { status: 'unknown', detail: 'HTTPS responded but no security headers were readable via CORS — presence unknown, not missing' };
}
export function tlsVerdict(r: { ok: boolean }): { status: Status; detail: string } {
  return r.ok
    ? { status: 'yes', detail: 'HTTPS fetch succeeded — browser validated the TLS certificate at check time' }
    : { status: 'unknown', detail: 'HTTPS fetch did not complete (CORS/offline/TLS/no site) — TLS state unknown, not failed' };
}

/** Attach an auto-evidence suggestion to a control WITHOUT changing its
 *  human-attested status/evidence. First live check purges SAMPLE. */
export function attachSuggestion(cs: Control[], id: string, suggestion: Suggestion): Control[] {
  return purgeSample(cs).map(c => (c.id === id ? { ...c, suggestion } : c));
}
/** Human confirms: suggestion becomes the attestation, with provenance. */
export function confirmSuggestion(cs: Control[], id: string, now = new Date()): Control[] {
  return cs.map(c => {
    if (c.id !== id || !c.suggestion) return c;
    const s = c.suggestion;
    const extra = s.items.filter(i => i.id !== 'dmarc' && i.id !== 'spf')
      .map(i => `${i.label}: ${i.status} (${i.detail})`).join(' · ');
    return {
      ...c, status: s.status,
      evidence: redactSecrets(extra ? `${s.detail} · ${extra}` : s.detail),
      evidenceDate: iso(now), checkedAt: s.checkedAt || now.toISOString(),
      source: s.source, suggestion: null,
    };
  });
}
export function dismissSuggestion(cs: Control[], id: string): Control[] {
  return cs.map(c => (c.id === id ? { ...c, suggestion: null } : c));
}
