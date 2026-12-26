export type Status = 'yes' | 'partial' | 'no' | 'unknown';
export interface Control { id: string; name: string; category: string; weight: number; status: Status; evidence: string; owner: string; due: string; fix: string; source: string }

export const CONTROLS: Omit<Control, 'status' | 'evidence' | 'owner' | 'due' | 'source'>[] = [
  { id: 'mfa', name: 'MFA on email & admin accounts', category: 'Identity', weight: 15, fix: 'Enforce MFA for all staff, admins first' },
  { id: 'backup', name: 'Backups tested (restore drill)', category: 'Recovery', weight: 15, fix: 'Run a restore drill and record the date and result' },
  { id: 'patch', name: 'Patching within policy', category: 'Devices', weight: 12, fix: 'Patch overdue devices and record the exceptions' },
  { id: 'edr', name: 'EDR/antivirus on every device', category: 'Devices', weight: 10, fix: 'Install EDR on uncovered devices' },
  { id: 'dmarc', name: 'Email DMARC/SPF enforced', category: 'Email', weight: 10, fix: 'Publish SPF and move DMARC to quarantine/reject' },
  { id: 'passwords', name: 'Password manager in use', category: 'Identity', weight: 8, fix: 'Roll out a password manager to every team' },
  { id: 'training', name: 'Staff phishing training', category: 'People', weight: 7, fix: 'Run training plus a phishing simulation' },
  { id: 'access', name: 'Leaver access removed promptly', category: 'Identity', weight: 8, fix: 'Offboarding checklist completed within 24h' },
  { id: 'encryption', name: 'Disk encryption on laptops', category: 'Devices', weight: 7, fix: 'Enable BitLocker/FileVault and escrow recovery keys' },
  { id: 'incident', name: 'Incident response plan', category: 'Governance', weight: 8, fix: 'Write a 1-page IR plan with named contacts' },
]; // weights sum to 100

const iso = (d: Date) => d.toISOString().slice(0, 10);
const plusDays = (base: Date, n: number) => { const d = new Date(base); d.setDate(d.getDate() + n); return iso(d); };

/** Clearly-labelled sample for a fictional 42-person firm. Due dates are
 *  relative to today so the sample never goes stale. */
export function sample(now = new Date()): Control[] {
  const rows: [Status, string, string, number][] = [
    ['yes', 'SAMPLE — MFA enforced for 42/42 mailboxes, admins use hardware keys', 'IT Lead', 90],
    ['partial', 'SAMPLE — nightly backups run; last restore drill covered files only, not the finance VM', 'IT Lead', 14],
    ['partial', 'SAMPLE — 6 of 48 laptops >30 days behind on OS patches', 'Ops Manager', 7],
    ['yes', 'SAMPLE — EDR agent reporting on 48/48 laptops and 3 servers', 'IT Lead', 60],
    ['no', 'SAMPLE — DMARC still p=none (monitoring only), SPF present', 'IT Lead', 21],
    ['partial', 'SAMPLE — password manager rolled out to finance + IT (18/42 staff)', 'Ops Manager', 30],
    ['no', 'SAMPLE — last phishing training was over a year ago; 9 new joiners untrained', 'HR Lead', 45],
    ['yes', 'SAMPLE — last 4 leavers deprovisioned same day, checklist signed', 'HR Lead', 90],
    ['unknown', 'SAMPLE — encryption status not yet inventoried for remote laptops', 'IT Lead', 10],
    ['no', 'SAMPLE — no written IR plan; escalation contacts live in one inbox', 'Director', 30],
  ];
  return CONTROLS.map((c, i) => ({ ...c, status: rows[i][0], evidence: rows[i][1], owner: rows[i][2], due: plusDays(now, rows[i][3]), source: 'SAMPLE' }));
}

/** Empty starting point: every control unknown, no invented evidence. */
export function blank(): Control[] {
  return CONTROLS.map(c => ({ ...c, status: 'unknown' as Status, evidence: '', owner: '', due: '', source: 'manual' }));
}

const pts = (s: Status) => (s === 'yes' ? 1 : s === 'partial' ? 0.5 : 0);
/** Weighted score out of 100. yes=full, partial=half, no/unknown=0. */
export function score(cs: Control[]) {
  const max = cs.reduce((a, c) => a + c.weight, 0);
  const got = cs.reduce((a, c) => a + c.weight * pts(c.status), 0);
  return max ? Math.round((got / max) * 100) : 0;
}
export function gaps(cs: Control[]) {
  return cs.filter(c => c.status !== 'yes')
    .map(c => ({ ...c, lost: +(c.weight * (1 - pts(c.status))).toFixed(1) }))
    .sort((a, b) => b.lost - a.lost || a.name.localeCompare(b.name));
}
export function grade(s: number) { return s >= 85 ? 'Strong' : s >= 65 ? 'Fair' : s >= 45 ? 'At risk' : 'Exposed'; }
export function counts(cs: Control[]) {
  const n: Record<Status, number> = { yes: 0, partial: 0, no: 0, unknown: 0 };
  cs.forEach(c => { n[c.status]++; });
  return n;
}
export function categoryScores(cs: Control[]) {
  const by = new Map<string, Control[]>();
  cs.forEach(c => by.set(c.category, [...(by.get(c.category) || []), c]));
  return [...by.entries()].map(([category, list]) => ({ category, score: score(list) })).sort((a, b) => a.score - b.score);
}
export function isOverdue(c: Control, today = iso(new Date())) {
  return !!c.due && c.status !== 'yes' && c.due < today;
}

/* ---------- import ---------- */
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

export function parseImport(text: string, cs: Control[]) {
  let rows: any[] = [];
  try {
    const j = JSON.parse(text);
    rows = Array.isArray(j) ? j : j.controls || j.cs || j.findings || [];
  } catch { rows = parseCsv(text); }
  let matched = 0;
  const updated = cs.map(c => {
    const r = rows.find((r: any) => {
      const id = String(r?.id ?? r?.control_id ?? '').trim().toLowerCase();
      const name = String(r?.control ?? r?.name ?? '').trim().toLowerCase();
      return id === c.id || name === c.name.toLowerCase();
    });
    if (!r) return c;
    matched++;
    const status = mapStatus(String(r.status ?? r.state ?? r.result ?? '')) ?? c.status;
    return { ...c, status, evidence: String(r.evidence ?? r.note ?? c.evidence), owner: String(r.owner ?? c.owner), due: String(r.due ?? c.due), source: 'imported' };
  });
  return { updated, matched };
}

/* ---------- export ---------- */
export const csvEscape = (v: string) => {
  const safe = /^\s*[=+\-@\t\r]/.test(v) ? "'" + v : v; // neutralise spreadsheet formulas
  return /[",\n\r]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
};
export function toCsv(cs: Control[]) {
  return 'id,control,category,weight,status,evidence,owner,due,fix\n' +
    cs.map(c => [c.id, c.name, c.category, c.weight, c.status, c.evidence, c.owner, c.due, c.fix].map(x => csvEscape(String(x))).join(',')).join('\n');
}

/* ---------- live email DNS (DMARC + SPF) ----------
 * A successful DNS answer with no record = missing ('no').
 * A failed / SERVFAIL / truncated lookup = 'unknown' — never reported as missing. */
export interface DnsAnswer { status: number; txt: string[] } // status = DNS RCODE (0 ok, 3 NXDOMAIN)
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
