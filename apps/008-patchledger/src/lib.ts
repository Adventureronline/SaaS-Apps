// PatchLedger core engine — pure, tested. Fleet patch posture vs policy.
// Honest rules: missing data is "unknown", never compliant. Stale/unknown stay
// in the compliance denominator. Exempt is separate, excluded from eligible.
// EOL OS = non-compliant. Reboot-pending past grace = not compliant.

export type OS = 'windows' | 'macos' | 'ubuntu' | 'linux' | 'android' | 'ios';
export type Ring = 'pilot' | 'broad' | 'critical';
export type PatchClass = 'critical' | 'standard' | 'routine';
export type State = 'compliant' | 'due-soon' | 'overdue' | 'reboot-pending' | 'stale' | 'eol' | 'exempt' | 'unknown';

export interface Device {
  id: string; hostname: string; serial: string; owner: string; dept: string; location: string;
  os: OS; osVersion: string; lastPatch: string; pending: number | null;
  rebootPending: boolean; rebootSince: string; lastCheckin: string;
  criticality: 'critical' | 'high' | 'normal'; ring: Ring; patchClass: PatchClass;
  exempt: boolean; exemptReason: string; sample?: boolean;
}
export interface Policy {
  criticalDays: number; standardDays: number; routineDays: number;
  rebootGraceDays: number; checkinDays: number; staleDays: number; dueSoonDays: number;
  freezeFrom: string; freezeTo: string;
  wavePilot: string; waveBroad: string; waveCritical: string;
}
export const DEFAULT_POLICY: Policy = {
  criticalDays: 7, standardDays: 14, routineDays: 30,
  rebootGraceDays: 3, checkinDays: 7, staleDays: 14, dueSoonDays: 3,
  freezeFrom: '', freezeTo: '', wavePilot: '', waveBroad: '', waveCritical: '',
};
export interface Snapshot { at: string; source: string; total: number; eligible: number; compliant: number; pct: number; policy: Policy; }
export interface EolInfo { product: string; cycle: string; eol: string | null; latest: string; fetchedAt: string; }

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
export const DAY = 86400000;
export const parseDate = (s: string): number | null => {
  if (!s) return null;
  const t = Date.parse(s.length <= 10 ? s + 'T00:00:00Z' : s);
  return Number.isNaN(t) ? null : t;
};
export const daysBetween = (from: string, now: number): number | null => {
  const t = parseDate(from); return t === null ? null : Math.floor((now - t) / DAY);
};
export const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);

export function policyDays(p: Policy, c: PatchClass): number {
  return c === 'critical' ? p.criticalDays : c === 'routine' ? p.routineDays : p.standardDays;
}
export function inFreeze(p: Policy, now: number): boolean {
  const a = parseDate(p.freezeFrom), b = parseDate(p.freezeTo);
  return a !== null && b !== null && now >= a && now <= b + DAY - 1;
}

export interface Verdict { state: State; why: string; ageDays: number | null; dueIn: number | null; }
export function verdict(d: Device, p: Policy, now: number, eol?: EolInfo | null): Verdict {
  if (d.exempt) return { state: 'exempt', why: `Exempt${d.exemptReason ? ': ' + d.exemptReason : ''} — excluded from eligible fleet`, ageDays: daysBetween(d.lastPatch, now), dueIn: null };
  if (eol && eol.eol && parseDate(eol.eol) !== null && parseDate(eol.eol)! < now)
    return { state: 'eol', why: `${d.os} ${eol.cycle} reached end-of-life ${eol.eol} — no security patches exist`, ageDays: daysBetween(d.lastPatch, now), dueIn: null };
  const checkinAge = daysBetween(d.lastCheckin, now);
  if (checkinAge === null) return { state: 'unknown', why: 'No last check-in recorded — posture unknown, never assumed compliant', ageDays: daysBetween(d.lastPatch, now), dueIn: null };
  if (checkinAge > p.staleDays) return { state: 'stale', why: `No check-in for ${checkinAge}d (stale after ${p.staleDays}d) — data too old to trust`, ageDays: daysBetween(d.lastPatch, now), dueIn: null };
  const age = daysBetween(d.lastPatch, now);
  if (age === null) return { state: 'unknown', why: 'No last-patch date recorded — unknown, never assumed compliant', ageDays: null, dueIn: null };
  const limit = policyDays(p, d.patchClass);
  const dueIn = limit - age;
  if (d.rebootPending) {
    const rAge = daysBetween(d.rebootSince || d.lastPatch, now) ?? 0;
    if (rAge > p.rebootGraceDays) return { state: 'reboot-pending', why: `Patch installed but reboot pending ${rAge}d (grace ${p.rebootGraceDays}d) — not protected until reboot`, ageDays: age, dueIn };
  }
  if (age > limit) {
    const frozen = inFreeze(p, now);
    return { state: 'overdue', why: `Last patched ${age}d ago, ${d.patchClass} policy is ${limit}d — ${age - limit}d overdue${frozen ? ' (inside freeze window — still counted, chase after freeze)' : ''}${d.pending ? `, ${d.pending} update(s) pending` : ''}`, ageDays: age, dueIn };
  }
  if (dueIn <= p.dueSoonDays) return { state: 'due-soon', why: `Patched ${age}d ago, due within ${dueIn}d (${d.patchClass} policy ${limit}d)`, ageDays: age, dueIn };
  return { state: 'compliant', why: `Patched ${age}d ago within ${d.patchClass} policy ${limit}d, checked in ${checkinAge}d ago`, ageDays: age, dueIn };
}

export interface FleetStats {
  total: number; eligible: number; exempt: number; compliant: number; pct: number;
  counts: Record<State, number>;
  byOs: Record<string, { eligible: number; compliant: number; pct: number }>;
  byDept: Record<string, { eligible: number; compliant: number; pct: number }>;
  byRing: Record<string, { eligible: number; compliant: number; pct: number }>;
  aging: { label: string; n: number }[];
}
const pctOf = (c: number, e: number) => (e === 0 ? 100 : Math.round((c / e) * 1000) / 10);
export function fleetStats(devices: Device[], p: Policy, now: number, eolMap: Record<string, EolInfo | null>): FleetStats {
  const counts: Record<State, number> = { compliant: 0, 'due-soon': 0, overdue: 0, 'reboot-pending': 0, stale: 0, eol: 0, exempt: 0, unknown: 0 };
  const bucket = () => ({ eligible: 0, compliant: 0, pct: 100 });
  const byOs: FleetStats['byOs'] = {}, byDept: FleetStats['byDept'] = {}, byRing: FleetStats['byRing'] = {};
  const agingDefs = [[0, 7, '0–7d'], [8, 14, '8–14d'], [15, 30, '15–30d'], [31, 60, '31–60d'], [61, 1e9, '61d+'], [-1, -1, 'unknown']] as const;
  const aging = agingDefs.map(([, , label]) => ({ label, n: 0 }));
  let eligible = 0, compliant = 0;
  for (const d of devices) {
    const v = verdict(d, p, now, eolMap[d.id]);
    counts[v.state]++;
    const age = daysBetween(d.lastPatch, now);
    const ai = age === null ? 5 : agingDefs.findIndex(([a, b]) => age >= a && age <= b);
    aging[ai].n++;
    if (v.state === 'exempt') continue;
    eligible++;
    const ok = v.state === 'compliant' || v.state === 'due-soon';
    if (ok) compliant++;
    for (const [map, key] of [[byOs, d.os], [byDept, d.dept || '—'], [byRing, d.ring]] as const) {
      map[key] = map[key] || bucket(); map[key].eligible++; if (ok) map[key].compliant++;
    }
  }
  for (const map of [byOs, byDept, byRing]) for (const k in map) map[k].pct = pctOf(map[k].compliant, map[k].eligible);
  return { total: devices.length, eligible, exempt: counts.exempt, compliant, pct: pctOf(compliant, eligible), counts, byOs, byDept, byRing, aging };
}
export function worstOffenders(devices: Device[], p: Policy, now: number, eolMap: Record<string, EolInfo | null>, n = 8) {
  const rank: Record<State, number> = { eol: 0, overdue: 1, 'reboot-pending': 2, stale: 3, unknown: 4, 'due-soon': 5, compliant: 6, exempt: 7 };
  return devices.map(d => ({ d, v: verdict(d, p, now, eolMap[d.id]) }))
    .filter(x => rank[x.v.state] < 5)
    .sort((a, b) => rank[a.v.state] - rank[b.v.state] || (b.v.ageDays ?? 0) - (a.v.ageDays ?? 0)).slice(0, n);
}
export function makeSnapshot(devices: Device[], p: Policy, now: number, eolMap: Record<string, EolInfo | null>, source: string): Snapshot {
  const s = fleetStats(devices, p, now, eolMap);
  return { at: new Date(now).toISOString(), source, total: s.total, eligible: s.eligible, compliant: s.compliant, pct: s.pct, policy: { ...p } };
}

// ---- endoflife.date mapping (live source, CORS * verified) ----
export const EOL_PRODUCT: Record<OS, string | null> = { windows: 'windows', macos: 'macos', ubuntu: 'ubuntu', linux: null, android: 'android', ios: 'ios' };
export function cycleCandidates(os: OS, version: string): string[] {
  const v = version.trim().toLowerCase();
  if (!v) return [];
  if (os === 'windows') {
    const feat = v.match(/(\d{2}h[12])/); const major = v.match(/\b(11|10|8\.1|8|7)\b/);
    if (major && feat) return [`${major[1]}-${feat[1]}-w`, `${major[1]}-${feat[1]}-e`, `${major[1]}-${feat[1]}`];
    if (major && (major[1] === '8.1' || major[1] === '8')) return [major[1]];
    if (major && major[1] === '7') return ['7-sp1'];
    return [];
  }
  if (os === 'ubuntu') { const m = v.match(/(\d{2})\.(\d{2})/); return m ? [`${m[1]}.${m[2]}`] : []; }
  if (os === 'android') { const m = v.match(/(\d+(?:\.\d+)?)/); if (!m) return []; const major = m[1].split('.')[0]; return m[1] === major ? [major] : [m[1], major]; }
  const m = v.match(/(\d+)/); return m ? [m[1]] : []; // macos, ios major
}
export interface EolCycle { cycle: string; eol: boolean | string; support?: boolean | string; latest?: string; lts?: boolean; }
export function matchEol(os: OS, version: string, cycles: EolCycle[], fetchedAt: string): EolInfo | null {
  const product = EOL_PRODUCT[os]; if (!product) return null;
  for (const cand of cycleCandidates(os, version)) {
    const c = cycles.find(x => String(x.cycle).toLowerCase() === cand);
    if (c) return { product, cycle: String(c.cycle), eol: typeof c.eol === 'string' ? c.eol : null, latest: c.latest || '', fetchedAt };
  }
  return null;
}
export async function fetchEol(os: OS): Promise<EolCycle[]> {
  const product = EOL_PRODUCT[os]; if (!product) return [];
  const r = await fetch(`https://endoflife.date/api/${product}.json`);
  if (!r.ok) throw new Error(`endoflife.date ${product} HTTP ${r.status}`);
  return r.json();
}

// ---- CSV ----
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = []; let row: string[] = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some(c => c.trim())) rows.push(row); row = []; }
    else cell += ch;
  }
  row.push(cell); if (row.some(c => c.trim())) rows.push(row);
  if (!rows.length) return [];
  const head = rows[0].map(h => h.trim().toLowerCase().replace(/[^a-z0-9]+/g, ''));
  return rows.slice(1).map(r => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));
}
const pick = (r: Record<string, string>, keys: string[]) => { for (const k of keys) if (r[k]) return r[k]; return ''; };
export function normDate(s: string): string {
  if (!s) return '';
  const iso = s.match(/(\d{4})-(\d{2})-(\d{2})/); if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const dmy = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/); // day-first assumed, labelled in UI
  if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
  const t = Date.parse(s); return Number.isNaN(t) ? '' : isoDay(t);
}
export function normOs(s: string): OS {
  const v = s.toLowerCase();
  if (v.includes('win')) return 'windows';
  if (v.includes('mac') || v.includes('osx') || v.includes('os x')) return 'macos';
  if (v.includes('ubuntu')) return 'ubuntu';
  if (v.includes('android')) return 'android';
  if (v.includes('ios') || v.includes('iphone') || v.includes('ipad')) return 'ios';
  return 'linux';
}
export function rowToDevice(r: Record<string, string>): Device | null {
  const hostname = pick(r, ['hostname', 'devicename', 'computername', 'name', 'device', 'assetname']);
  if (!hostname) return null;
  const osRaw = pick(r, ['os', 'operatingsystem', 'platform', 'osname']);
  const pendRaw = pick(r, ['pendingupdates', 'pending', 'updatespending', 'missingpatches', 'pendingpatches']);
  const rebootRaw = pick(r, ['rebootpending', 'pendingreboot', 'restartpending', 'rebootrequired']).toLowerCase();
  const ringRaw = pick(r, ['ring', 'wave', 'patchring', 'group']).toLowerCase();
  const critRaw = pick(r, ['criticality', 'priority', 'importance']).toLowerCase();
  return {
    id: uid(), hostname,
    serial: pick(r, ['serial', 'serialnumber', 'serialno']),
    owner: pick(r, ['owner', 'assignedto', 'user', 'primaryuser', 'username', 'employee']),
    dept: pick(r, ['dept', 'department', 'team', 'businessunit']),
    location: pick(r, ['location', 'site', 'office']),
    os: normOs(osRaw || pick(r, ['osversion', 'version'])),
    osVersion: pick(r, ['osversion', 'version', 'build', 'osbuild', 'release']),
    lastPatch: normDate(pick(r, ['lastpatch', 'lastpatched', 'lastpatchdate', 'patchdate', 'lastupdate', 'lastsecurityupdate'])),
    pending: pendRaw === '' ? null : (Number.isNaN(parseInt(pendRaw)) ? null : parseInt(pendRaw)),
    rebootPending: ['yes', 'true', '1', 'pending', 'required'].includes(rebootRaw),
    rebootSince: normDate(pick(r, ['rebootsince', 'rebootpendingdate'])),
    lastCheckin: normDate(pick(r, ['lastcheckin', 'lastseen', 'lastsync', 'lastcontact', 'lastinventory', 'checkin'])),
    criticality: critRaw.includes('crit') ? 'critical' : critRaw.includes('high') ? 'high' : 'normal',
    ring: ringRaw.includes('pilot') ? 'pilot' : ringRaw.includes('crit') ? 'critical' : 'broad',
    patchClass: critRaw.includes('crit') ? 'critical' : 'standard',
    exempt: ['yes', 'true', '1'].includes(pick(r, ['exempt', 'exemption']).toLowerCase()),
    exemptReason: pick(r, ['exemptreason', 'exemptionreason']),
  };
}
export interface ImportPreview { add: Device[]; update: Device[]; skipped: number; warnings: string[]; }
export function previewImport(rows: Record<string, string>[], existing: Device[]): ImportPreview {
  const key = (d: Device) => (d.hostname.toLowerCase() + '|' + d.serial.toLowerCase());
  const byKey = new Map(existing.map(d => [key(d), d]));
  const byHost = new Map(existing.map(d => [d.hostname.toLowerCase(), d]));
  const seen = new Set<string>(); const add: Device[] = [], update: Device[] = [], warnings: string[] = [];
  let skipped = 0;
  for (const r of rows) {
    const d = rowToDevice(r);
    if (!d) { skipped++; continue; }
    if (seen.has(key(d))) { warnings.push(`Duplicate in file: ${d.hostname} — kept first`); skipped++; continue; }
    seen.add(key(d));
    const match = byKey.get(key(d)) || (!d.serial ? byHost.get(d.hostname.toLowerCase()) : undefined);
    if (match) update.push({ ...d, id: match.id, sample: match.sample });
    else add.push(d);
  }
  return { add, update, skipped, warnings };
}
export const csvCell = (s: string | number) => {
  let v = String(s ?? '');
  if (/^[=+\-@\t\r]/.test(v)) v = "'" + v; // formula-injection guard
  return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
};
export function chaseCsv(devices: Device[], p: Policy, now: number, eolMap: Record<string, EolInfo | null>): string {
  const head = ['hostname', 'owner', 'dept', 'os', 'osVersion', 'state', 'why', 'lastPatch', 'lastCheckin', 'pending', 'ring'];
  const lines = devices.map(d => ({ d, v: verdict(d, p, now, eolMap[d.id]) }))
    .filter(x => !['compliant', 'exempt'].includes(x.v.state))
    .sort((a, b) => a.d.owner.localeCompare(b.d.owner))
    .map(({ d, v }) => [d.hostname, d.owner, d.dept, d.os, d.osVersion, v.state, v.why, d.lastPatch, d.lastCheckin, d.pending ?? '', d.ring].map(csvCell).join(','));
  return [head.join(','), ...lines].join('\n');
}

export function samples(now: number): Device[] {
  const d = (days: number) => isoDay(now - days * DAY);
  const base = { serial: '', location: 'HQ', pending: 0, rebootPending: false, rebootSince: '', criticality: 'normal' as const, ring: 'broad' as Ring, patchClass: 'standard' as PatchClass, exempt: false, exemptReason: '', sample: true };
  return [
    { ...base, id: uid(), hostname: 'LT-ENG-014', serial: 'SMP001', owner: 'A. Example', dept: 'Engineering', os: 'windows', osVersion: '11 25H2', lastPatch: d(4), lastCheckin: d(0) },
    { ...base, id: uid(), hostname: 'LT-ENG-022', serial: 'SMP002', owner: 'B. Example', dept: 'Engineering', os: 'windows', osVersion: '11 23H2', lastPatch: d(12), lastCheckin: d(1), pending: 2 },
    { ...base, id: uid(), hostname: 'LT-FIN-007', serial: 'SMP003', owner: 'C. Example', dept: 'Finance', os: 'windows', osVersion: '10 22H2', lastPatch: d(46), lastCheckin: d(2), pending: 9, criticality: 'high' },
    { ...base, id: uid(), hostname: 'MB-DES-003', serial: 'SMP004', owner: 'D. Example', dept: 'Design', os: 'macos', osVersion: '15.8', lastPatch: d(6), lastCheckin: d(0), ring: 'pilot' },
    { ...base, id: uid(), hostname: 'MB-DES-009', serial: 'SMP005', owner: 'E. Example', dept: 'Design', os: 'macos', osVersion: '13.7', lastPatch: d(20), lastCheckin: d(3), pending: 4 },
    { ...base, id: uid(), hostname: 'SRV-APP-01', serial: 'SMP006', owner: 'IT Ops', dept: 'IT', os: 'ubuntu', osVersion: '24.04', lastPatch: d(3), lastCheckin: d(0), criticality: 'critical', ring: 'critical', patchClass: 'critical' },
    { ...base, id: uid(), hostname: 'SRV-OLD-02', serial: 'SMP007', owner: 'IT Ops', dept: 'IT', os: 'ubuntu', osVersion: '20.04', lastPatch: d(90), lastCheckin: d(40), pending: 31 },
    { ...base, id: uid(), hostname: 'PH-SALES-11', serial: 'SMP008', owner: 'F. Example', dept: 'Sales', os: 'android', osVersion: '14', lastPatch: d(9), lastCheckin: d(1), rebootPending: true, rebootSince: d(6) },
    { ...base, id: uid(), hostname: 'LT-HR-005', serial: 'SMP009', owner: 'G. Example', dept: 'HR', os: 'windows', osVersion: '11 25H2', lastPatch: '', lastCheckin: '', pending: null },
    { ...base, id: uid(), hostname: 'KIOSK-01', serial: 'SMP010', owner: 'Facilities', dept: 'Ops', os: 'windows', osVersion: '10 21H2', lastPatch: d(120), lastCheckin: d(1), exempt: true, exemptReason: 'Vendor-locked kiosk, compensating network isolation' },
  ];
}
