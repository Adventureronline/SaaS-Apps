// FleetPatch core engine — pure, tested. Fleet patch posture vs policy.
// Honest rules: missing data is "unknown", never compliant. Stale/unknown stay
// in the compliance denominator. Exempt is separate, excluded from eligible.
// EOL OS = non-compliant. Reboot-pending past grace = not compliant.
// A device whose OS lifecycle was never checked (or whose version matches no
// known cycle, or whose cached lifecycle data is stale) can be overdue/stale
// on known facts, but can never be called compliant: EOL is unruled-out.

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
export const STORAGE_KEY = 'fleetpatch-v1';
export const LEGACY_STORAGE_KEY = 'patchledger-v1'; // pre-rename name; migrated on first load
/** Pick the stored state: new key wins; legacy (PatchLedger) state is adopted once. */
export function pickStoredState(current: string | null, legacy: string | null): { raw: string | null; migrated: boolean } {
  if (current) return { raw: current, migrated: false };
  if (legacy) return { raw: legacy, migrated: true };
  return { raw: null, migrated: false };
}
export interface Snapshot { at: string; source: string; total: number; eligible: number; compliant: number; pct: number; policy: Policy; }
export interface EolInfo { product: string; cycle: string; eol: string | null; latest: string; fetchedAt: string; }
/** What we know about a device's OS lifecycle: a matched cycle, null = checked
 *  but version unmatched (or no lifecycle source for this OS), 'unchecked' =
 *  never fetched, 'stale-cache' = fetched too long ago to trust as current. */
export type EolLookup = EolInfo | null | 'unchecked' | 'stale-cache';
export const EOL_CACHE_MAX_DAYS = 30;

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
export function verdict(d: Device, p: Policy, now: number, eol?: EolLookup): Verdict {
  const age = daysBetween(d.lastPatch, now);
  if (d.exempt) return { state: 'exempt', why: `Exempt${d.exemptReason ? ': ' + d.exemptReason : ''} — excluded from eligible fleet`, ageDays: age, dueIn: null };
  // EOL date is the last supported day; the OS is end-of-life the day after.
  if (eol && typeof eol === 'object' && eol.eol && eol.eol < isoDay(now))
    return { state: 'eol', why: `${d.os} ${eol.cycle} reached end-of-life ${eol.eol} — no security patches exist`, ageDays: age, dueIn: null };
  const checkinAge = daysBetween(d.lastCheckin, now);
  if (checkinAge === null) return { state: 'unknown', why: 'No last check-in recorded — posture unknown, never assumed compliant', ageDays: age, dueIn: null };
  if (checkinAge < -1) return { state: 'unknown', why: `Last check-in ${d.lastCheckin} is in the future — data error, posture unknown`, ageDays: age, dueIn: null };
  if (checkinAge > p.staleDays) return { state: 'stale', why: `No check-in for ${checkinAge}d (stale after ${p.staleDays}d) — data too old to trust`, ageDays: age, dueIn: null };
  if (age === null) return { state: 'unknown', why: 'No last-patch date recorded — unknown, never assumed compliant', ageDays: null, dueIn: null };
  if (age < -1) return { state: 'unknown', why: `Last patch ${d.lastPatch} is in the future — data error, posture unknown`, ageDays: age, dueIn: null };
  const limit = policyDays(p, d.patchClass);
  const dueIn = limit - Math.max(0, age);
  if (d.rebootPending) {
    const rAge = daysBetween(d.rebootSince || d.lastPatch, now) ?? 0;
    if (rAge > p.rebootGraceDays) return { state: 'reboot-pending', why: `Patch installed but reboot pending ${rAge}d (grace ${p.rebootGraceDays}d) — not protected until reboot`, ageDays: age, dueIn };
  }
  if (age > limit) {
    const frozen = inFreeze(p, now);
    return { state: 'overdue', why: `Last patched ${age}d ago, ${d.patchClass} policy is ${limit}d — ${age - limit}d overdue${frozen ? ' (inside freeze window — still counted, chase after freeze)' : ''}${d.pending ? `, ${d.pending} update(s) pending` : ''}`, ageDays: age, dueIn };
  }
  // Within the patch window on known facts — but compliance also requires the
  // OS itself to still receive patches. Unchecked / unmatched / stale-cache
  // lifecycle data cannot rule out end-of-life, so this stays unknown.
  if (productFor(d.os, d.osVersion)) {
    if (eol === undefined || eol === 'unchecked')
      return { state: 'unknown', why: `Patched ${Math.max(0, age)}d ago, but OS lifecycle never checked — cannot rule out end-of-life, not counted compliant`, ageDays: age, dueIn };
    if (eol === 'stale-cache')
      return { state: 'unknown', why: `Patched ${Math.max(0, age)}d ago, but cached OS lifecycle data is over ${EOL_CACHE_MAX_DAYS}d old — recheck before counting compliant`, ageDays: age, dueIn };
    if (eol === null)
      return { state: 'unknown', why: `Patched ${Math.max(0, age)}d ago, but ${d.os} version "${d.osVersion || '?'}" matches no known lifecycle cycle — end-of-life unruled-out`, ageDays: age, dueIn };
  }
  const checkinNote = checkinAge > p.checkinDays ? `, check-in overdue (${checkinAge}d, expected every ${p.checkinDays}d)` : `, checked in ${Math.max(0, checkinAge)}d ago`;
  const pendingNote = d.pending ? `, ${d.pending} update(s) pending` : '';
  if (dueIn <= p.dueSoonDays) return { state: 'due-soon', why: `Patched ${Math.max(0, age)}d ago, due within ${dueIn}d (${d.patchClass} policy ${limit}d)${pendingNote}${checkinNote}`, ageDays: age, dueIn };
  return { state: 'compliant', why: `Patched ${Math.max(0, age)}d ago within ${d.patchClass} policy ${limit}d${pendingNote}${checkinNote}`, ageDays: age, dueIn };
}
/** Resolve a device's lifecycle lookup from the cache. A device with no cache
 *  entry for its OS product is 'unchecked' — distinct from checked-unmatched.
 *  Stale cache still proves a past EOL date (that cannot un-happen). */
export function resolveEol(d: Device, cache: Record<string, { at: string; cycles: EolCycle[] }>, now: number): EolLookup {
  const product = productFor(d.os, d.osVersion);
  if (!product) return null; // no lifecycle source for this OS (e.g. other Linux)
  const entry = cache[product];
  if (!entry) return 'unchecked';
  const matched = matchEol(d.os, d.osVersion, entry.cycles, entry.at);
  const cacheAge = daysBetween(entry.at.slice(0, 10), now);
  if (cacheAge === null || cacheAge > EOL_CACHE_MAX_DAYS) {
    if (matched && matched.eol && matched.eol < isoDay(now)) return matched;
    return 'stale-cache';
  }
  return matched;
}
export type EolMap = Record<string, EolLookup>;
export const eolFor = (map: EolMap, d: Device): EolLookup => (d.id in map ? map[d.id] : 'unchecked');

export interface FleetStats {
  total: number; eligible: number; exempt: number; compliant: number; pct: number;
  counts: Record<State, number>;
  byOs: Record<string, { eligible: number; compliant: number; pct: number }>;
  byDept: Record<string, { eligible: number; compliant: number; pct: number }>;
  byRing: Record<string, { eligible: number; compliant: number; pct: number }>;
  aging: { label: string; n: number }[];
}
// No eligible devices is 0% / not-applicable — never a flattering 100%.
const pctOf = (c: number, e: number) => (e === 0 ? 0 : Math.round((c / e) * 1000) / 10);
export function fleetStats(devices: Device[], p: Policy, now: number, eolMap: EolMap): FleetStats {
  const counts: Record<State, number> = { compliant: 0, 'due-soon': 0, overdue: 0, 'reboot-pending': 0, stale: 0, eol: 0, exempt: 0, unknown: 0 };
  const bucket = () => ({ eligible: 0, compliant: 0, pct: 100 });
  const byOs: FleetStats['byOs'] = {}, byDept: FleetStats['byDept'] = {}, byRing: FleetStats['byRing'] = {};
  const agingDefs = [[0, 7, '0–7d'], [8, 14, '8–14d'], [15, 30, '15–30d'], [31, 60, '31–60d'], [61, 1e9, '61d+'], [-1, -1, 'unknown']] as const;
  const aging = agingDefs.map(([, , label]) => ({ label, n: 0 }));
  let eligible = 0, compliant = 0;
  for (const d of devices) {
    const v = verdict(d, p, now, eolFor(eolMap, d));
    counts[v.state]++;
    const age = daysBetween(d.lastPatch, now);
    const ai = age === null || age < -1 ? 5 : agingDefs.findIndex(([a, b]) => Math.max(0, age) >= a && Math.max(0, age) <= b);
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
export function worstOffenders(devices: Device[], p: Policy, now: number, eolMap: EolMap, n = 8) {
  const rank: Record<State, number> = { eol: 0, overdue: 1, 'reboot-pending': 2, stale: 3, unknown: 4, 'due-soon': 5, compliant: 6, exempt: 7 };
  return devices.map(d => ({ d, v: verdict(d, p, now, eolFor(eolMap, d)) }))
    .filter(x => rank[x.v.state] < 5)
    .sort((a, b) => rank[a.v.state] - rank[b.v.state] || (b.v.ageDays ?? 0) - (a.v.ageDays ?? 0)).slice(0, n);
}
export function makeSnapshot(devices: Device[], p: Policy, now: number, eolMap: EolMap, source: string): Snapshot {
  const s = fleetStats(devices, p, now, eolMap);
  return { at: new Date(now).toISOString(), source, total: s.total, eligible: s.eligible, compliant: s.compliant, pct: s.pct, policy: { ...p } };
}

// ---- endoflife.date mapping (live source, CORS * verified) ----
// Audited live 2026-12-26 against endoflife.date for the then-current cycles:
// Windows 11 26H2/26H1/25H2/24H2 + 10 22H2, Windows Server 2025/2022/2019,
// macOS 27/26/15/14, Ubuntu 26.10/26.04/24.04/22.04, Android 17/16/15,
// iOS/iPadOS 27/26/18, Debian 13/12. See docs/live-os-proof.txt.
export const EOL_PRODUCT: Record<OS, string | null> = { windows: 'windows', macos: 'macos', ubuntu: 'ubuntu', linux: null, android: 'android', ios: 'ios' };
/** Lifecycle product for a device: Windows Server, iPadOS and Debian ride
 *  along under the windows/ios/linux OS kinds, detected from the version text. */
export function productFor(os: OS, version: string): string | null {
  const v = version.toLowerCase();
  if (os === 'windows' && /server/.test(v)) return 'windows-server';
  if (os === 'ios' && /ipad/.test(v)) return 'ipados';
  if (os === 'linux' && /debian|trixie|bookworm|bullseye|buster/.test(v)) return 'debian';
  return EOL_PRODUCT[os];
}
const WIN_BUILD: Record<string, string> = {
  '28000': '11-26h1', '26300': '11-26h2', '26200': '11-25h2', '26100': '11-24h2',
  '22631': '11-23h2', '22621': '11-22h2', '22000': '11-21h2', '19045': '10-22h2',
  '19044': '10-21h2', '19043': '10-21h1', '19042': '10-20h2', '19041': '10-2004',
  '18363': '10-1909', '18362': '10-1903', '17763': '10-1809', '17134': '10-1803',
  '16299': '10-1709', '15063': '10-1703', '14393': '10-1607', '10586': '10-1511', '10240': '10-1507',
};
function winEditionCandidates(base: string, v: string): string[] {
  // Edition changes the EOL date by years (24H2: workstation 2026-10-13,
  // enterprise 2027-10-12, LTSC 2029-10-09, IoT LTSC 2034-10-10), so an
  // explicit edition in the version text must win. Unknown edition falls
  // back workstation-first: the earliest EOL, never a flattering guess.
  if (/iot/.test(v) && /lts/.test(v)) return [`${base}-iot-lts`, `${base}-e-lts`, `${base}-e`, `${base}-w`, base];
  if (/ltsc|lts/.test(v)) return [`${base}-e-lts`, `${base}-iot-lts`, `${base}-e`, `${base}-w`, base];
  if (/enterprise|education/.test(v)) return [`${base}-e`, `${base}-w`, base];
  return [`${base}-w`, `${base}-e`, base];
}
const MAC_NAMES: Record<string, string> = { sequoia: '15', sonoma: '14', ventura: '13', monterey: '12', 'big sur': '11', catalina: '10.15', mojave: '10.14', tahoe: '26' };
const UBUNTU_NAMES: Record<string, string> = { noble: '24.04', jammy: '22.04', focal: '20.04', questing: '25.10', plucky: '25.04', oracular: '24.10', mantic: '23.10', lunar: '23.04', kinetic: '22.10', impish: '21.10', hirsute: '21.04', groovy: '20.10' };
const DEBIAN_NAMES: Record<string, string> = { trixie: '13', bookworm: '12', bullseye: '11', buster: '10' };
const ANDROID_API: Record<string, string> = { '36': '16', '35': '15', '34': '14', '33': '13', '32': '12.1', '31': '12', '30': '11', '29': '10', '28': '9', '27': '8.1', '26': '8.0' };
export function cycleCandidates(os: OS, version: string): string[] {
  const v = version.trim().toLowerCase();
  if (!v) return [];
  const product = productFor(os, version);
  if (product === 'windows-server') {
    if (/2012\s*r2/.test(v)) return ['2012-r2'];
    const year = v.match(/\b(2025|2022|2019|2016|2012)\b/); if (year) return [year[1]];
    if (/23h2/.test(v)) return ['23h2-ac'];
    const build = v.match(/\b(26100|20348|17763|14393|9600|9200)\b/);
    if (build) return [{ '26100': '2025', '20348': '2022', '17763': '2019', '14393': '2016', '9600': '2012-r2', '9200': '2012' }[build[1]]!];
    return [];
  }
  if (os === 'windows') {
    const feat = v.match(/(\d{2}h[12])/); const major = v.match(/\b(11|10|8\.1|8|7)\b/);
    if (major && feat) return winEditionCandidates(`${major[1]}-${feat[1]}`, v);
    if (major && (major[1] === '8.1' || major[1] === '8')) return [major[1]];
    if (major && major[1] === '7') return ['7-sp1'];
    // Build-only exports ("10.0.26100", "26100.2605") are common from Intune.
    const build = v.match(/\b(2[0-9]{4}|19[0-9]{3}|1[0-9]{4})\b/);
    if (build && WIN_BUILD[build[1]]) return winEditionCandidates(WIN_BUILD[build[1]], v);
    return [];
  }
  if (os === 'ubuntu') {
    const m = v.match(/(\d{2})\.(\d{2})/); if (m) return [`${m[1]}.${m[2]}`];
    for (const name in UBUNTU_NAMES) if (v.includes(name)) return [UBUNTU_NAMES[name]];
    return [];
  }
  if (product === 'debian') {
    for (const name in DEBIAN_NAMES) if (v.includes(name)) return [DEBIAN_NAMES[name]];
    const m = v.match(/(\d{1,2})(?:\.\d+)?/); return m ? [m[1]] : [];
  }
  if (os === 'android') {
    const api = v.match(/api\s*(\d{2})/); if (api && ANDROID_API[api[1]]) return [ANDROID_API[api[1]]];
    const m = v.match(/(\d+(?:\.\d+)?)/); if (!m) return [];
    const major = m[1].split('.')[0];
    return m[1] === major || m[1] === major + '.0' ? [major] : [m[1], major];
  }
  if (os === 'macos') {
    for (const name in MAC_NAMES) if (v.includes(name)) return [MAC_NAMES[name]];
    const ten = v.match(/\b10\.(\d{1,2})\b/); if (ten) return [`10.${ten[1]}`];
    const m = v.match(/(\d+)/); return m ? [m[1]] : [];
  }
  const m = v.match(/(\d+)/); return m ? [m[1]] : []; // ios/ipados major
}
export interface EolCycle { cycle: string; eol: boolean | string; support?: boolean | string; latest?: string; lts?: boolean; }
export function matchEol(os: OS, version: string, cycles: EolCycle[], fetchedAt: string): EolInfo | null {
  const product = productFor(os, version); if (!product) return null;
  for (const cand of cycleCandidates(os, version)) {
    const c = cycles.find(x => String(x.cycle).toLowerCase() === cand);
    if (c) return { product, cycle: String(c.cycle), eol: typeof c.eol === 'string' ? c.eol : null, latest: c.latest || '', fetchedAt };
  }
  return null;
}
export async function fetchEolProduct(product: string): Promise<EolCycle[]> {
  const r = await fetch(`https://endoflife.date/api/${product}.json`);
  if (!r.ok) throw new Error(`endoflife.date ${product} HTTP ${r.status}`);
  return r.json();
}

// ---- CSV ----
export function parseCsv(text: string): Record<string, string>[] {
  // Spreadsheet exports vary: strip BOM, detect comma / semicolon / tab from
  // the header line (semicolon is the default in many European locales).
  const clean = text.replace(/^\uFEFF/, '');
  const headerLine = clean.split(/\r?\n/, 1)[0] || '';
  const delim = [';', '\t', ','].sort((a, b) => headerLine.split(b).length - headerLine.split(a).length)[0];
  const rows: string[][] = []; let row: string[] = [], cell = '', q = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (q) { if (ch === '"' && clean[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch; }
    else if (ch === '"') q = true;
    else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && clean[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some(c => c.trim())) rows.push(row); row = []; }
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
  const valid = (y: number, m: number, d: number) => {
    const t = Date.UTC(y, m - 1, d);
    const dt = new Date(t);
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? isoDay(t) : '';
  };
  const iso = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/); if (iso) return valid(+iso[1], +iso[2], +iso[3]);
  const dmy = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/); // day-first assumed, labelled in UI
  if (dmy) return valid(+dmy[3], +dmy[2], +dmy[1]);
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
const PLACEHOLDER = /^(n\/?a|unknown|none|null|-|to be filled.*|default string|0+)$/i;
const cleanSerial = (v: string) => (PLACEHOLDER.test(v.trim()) ? '' : v.trim());
const truthy = (v: string) => /^(yes|true|1|y|pending|required|exempt)$/i.test(v.trim()) || /pending|required/i.test(v);
export function rowToDevice(r: Record<string, string>): Device | null {
  const hostname = pick(r, ['hostname', 'devicename', 'computername', 'name', 'device', 'assetname']);
  if (!hostname) return null;
  const osRaw = pick(r, ['os', 'operatingsystem', 'platform', 'osname', 'operatingsystemname']);
  let osVersion = pick(r, ['osversion', 'operatingsystemversion', 'version', 'build', 'osbuild', 'release', 'osrelease']);
  // Exports often fold the version into the OS column ("Windows 11 24H2",
  // "macOS 15.8") with no separate version column — recover it for EOL match.
  if (!osVersion && osRaw) {
    const m = osRaw.match(/(\d{1,2}\s?\d{2}h[12]|\d+(?:\.\d+){0,2})/i);
    if (m) osVersion = m[1].trim();
  }
  // Keep the lifecycle-relevant marker when it only appears in the OS column
  // ("Windows Server 2022", "iPadOS 18", "Debian 12") so EOL matching works.
  if (osRaw && !/server|ipad|debian/i.test(osVersion)) {
    if (/server/i.test(osRaw)) osVersion = `Server ${osVersion}`.trim();
    else if (/ipad/i.test(osRaw)) osVersion = `iPadOS ${osVersion}`.trim();
    else if (/debian/i.test(osRaw)) osVersion = `Debian ${osVersion}`.trim();
  }
  const pendRaw = pick(r, ['pendingupdates', 'pending', 'updatespending', 'missingpatches', 'pendingpatches', 'missingupdates']);
  const pendNum = pendRaw === '' ? null : parseInt(pendRaw, 10);
  const rebootRaw = pick(r, ['rebootpending', 'pendingreboot', 'restartpending', 'rebootrequired', 'pendingrestart']);
  const ringRaw = pick(r, ['ring', 'wave', 'patchring', 'group', 'deploymentring']).toLowerCase();
  const critRaw = pick(r, ['criticality', 'priority', 'importance']).toLowerCase();
  const classRaw = pick(r, ['patchclass', 'patchpriority', 'updateclass']).toLowerCase();
  return {
    id: uid(), hostname,
    serial: cleanSerial(pick(r, ['serial', 'serialnumber', 'serialno', 'serialnumberprimary'])),
    owner: pick(r, ['owner', 'assignedto', 'user', 'primaryuser', 'username', 'employee', 'managedby']),
    dept: pick(r, ['dept', 'department', 'team', 'businessunit']),
    location: pick(r, ['location', 'site', 'office']),
    os: normOs(osRaw || osVersion),
    osVersion,
    lastPatch: normDate(pick(r, ['lastpatch', 'lastpatched', 'lastpatchdate', 'patchdate', 'lastupdate', 'lastsecurityupdate', 'lastpatchinstalldate', 'patchinstalldate', 'lastwindowsupdate', 'lastosupdate'])),
    pending: pendNum === null || Number.isNaN(pendNum) ? null : Math.max(0, pendNum),
    rebootPending: truthy(rebootRaw),
    rebootSince: normDate(pick(r, ['rebootsince', 'rebootpendingdate'])),
    lastCheckin: normDate(pick(r, ['lastcheckin', 'lastseen', 'lastsync', 'lastcontact', 'lastinventory', 'checkin', 'lastcheckindate', 'lastsynced'])),
    criticality: critRaw.includes('crit') ? 'critical' : critRaw.includes('high') ? 'high' : 'normal',
    ring: ringRaw.includes('pilot') ? 'pilot' : ringRaw.includes('crit') ? 'critical' : 'broad',
    patchClass: classRaw.includes('crit') ? 'critical' : classRaw.includes('routine') ? 'routine'
      : critRaw.includes('crit') ? 'critical' : 'standard',
    exempt: truthy(pick(r, ['exempt', 'exemption', 'exemptfrompolicy'])),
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
    if (match) {
      // A sparse export must not wipe known data: blank imported fields keep
      // the existing value (dates, owner, serial, exemption reason...).
      const merged: Device = { ...match, ...d, id: match.id, sample: match.sample };
      for (const f of ['serial', 'owner', 'dept', 'location', 'osVersion', 'lastPatch', 'lastCheckin', 'rebootSince', 'exemptReason'] as const)
        if (!merged[f]) merged[f] = match[f];
      if (merged.pending === null) merged.pending = match.pending;
      update.push(merged);
    } else {
      const hostTwin = byHost.get(d.hostname.toLowerCase());
      if (hostTwin && d.serial && hostTwin.serial)
        warnings.push(`${d.hostname} already exists with a different serial (${hostTwin.serial} → ${d.serial}) — added as a separate device; remove the old one if this is a replacement`);
      add.push(d);
    }
  }
  return { add, update, skipped, warnings };
}
export const csvCell = (s: string | number) => {
  let v = String(s ?? '');
  if (/^\s*[=+\-@\t\r]/.test(v)) v = "'" + v.trimStart(); // formula-injection guard (incl. leading spaces)
  return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
};
export function chaseCsv(devices: Device[], p: Policy, now: number, eolMap: EolMap): string {
  const rank: Record<State, number> = { eol: 0, overdue: 1, 'reboot-pending': 2, stale: 3, unknown: 4, 'due-soon': 5, compliant: 6, exempt: 7 };
  const head = ['hostname', 'owner', 'dept', 'os', 'osVersion', 'state', 'why', 'lastPatch', 'lastCheckin', 'pending', 'ring', 'location', 'criticality', 'dueInDays'];
  const lines = devices.map(d => ({ d, v: verdict(d, p, now, eolFor(eolMap, d)) }))
    .filter(x => !['compliant', 'exempt'].includes(x.v.state))
    .sort((a, b) => rank[a.v.state] - rank[b.v.state] || a.d.owner.localeCompare(b.d.owner) || a.d.hostname.localeCompare(b.d.hostname))
    .map(({ d, v }) => [d.hostname, d.owner, d.dept, d.os, d.osVersion, v.state, v.why, d.lastPatch, d.lastCheckin, d.pending ?? '', d.ring, d.location, d.criticality, v.dueIn ?? ''].map(csvCell).join(','));
  return [head.join(','), ...lines].join('\n');
}
/** Import template with dates relative to today, so it never looks stale. */
export function templateCsv(now: number): string {
  const d = (days: number) => isoDay(now - days * DAY);
  return 'hostname,serial,owner,dept,os,osVersion,lastPatch,lastCheckin,pending,rebootPending,ring\n'
    + `LT-ENG-014,5CG2410ABC,Maya Chen,Engineering,Windows,11 26H2,${d(3)},${d(0)},0,no,pilot\n`
    + `MB-DES-004,C02XL0ABJ1G5,Sofia Marino,Design,macOS,27,${d(11)},${d(1)},1,no,broad\n`;
}

/**
 * Realistic sample fleet (fictional people/machines, labelled SAMPLE).
 * All dates are relative to `now`, so the mix of states is the same whenever
 * it is loaded: mostly compliant, with due-soon, overdue, reboot-pending,
 * stale, unknown, exempt and end-of-life machines to chase. OS versions are
 * the current cycles as of Dec 2026 (Windows 11 26H2/25H2, macOS/iOS 27/26,
 * Ubuntu 26.04/24.04, Android 17) plus genuinely EOL ones (Windows 10 22H2,
 * macOS 14, Ubuntu 20.04) so the live lifecycle check has something to find.
 */
export function samples(now: number): Device[] {
  const d = (days: number) => isoDay(now - days * DAY);
  const base = { pending: 0, rebootPending: false, rebootSince: '', criticality: 'normal' as const, ring: 'broad' as Ring, patchClass: 'standard' as PatchClass, exempt: false, exemptReason: '', sample: true };
  return [
    { ...base, id: uid(), hostname: 'LT-ENG-014', serial: '5CG2410ABC', owner: 'Maya Chen', dept: 'Engineering', location: 'Austin', os: 'windows', osVersion: '11 26H2', lastPatch: d(3), lastCheckin: d(0), ring: 'pilot' },
    { ...base, id: uid(), hostname: 'LT-ENG-027', serial: '5CG2387KLM', owner: 'Jonas Weber', dept: 'Engineering', location: 'Berlin', os: 'windows', osVersion: '11 25H2', lastPatch: d(9), lastCheckin: d(1), pending: 1 },
    { ...base, id: uid(), hostname: 'LT-ENG-031', serial: 'C02XL0ABJ1G5', owner: 'Priya Nair', dept: 'Engineering', location: 'Remote — Bengaluru', os: 'macos', osVersion: '27', lastPatch: d(5), lastCheckin: d(0), ring: 'pilot' },
    { ...base, id: uid(), hostname: 'MB-DES-004', serial: 'FVFZQ2CDQ6L4', owner: 'Sofia Marino', dept: 'Design', location: 'Milan', os: 'macos', osVersion: '26', lastPatch: d(11), lastCheckin: d(2), pending: 1 },
    { ...base, id: uid(), hostname: 'LT-FIN-007', serial: 'PF2A9XYZ', owner: 'Daniel Osei', dept: 'Finance', location: 'London', os: 'windows', osVersion: '10 22H2', lastPatch: d(18), lastCheckin: d(1), pending: 6, criticality: 'high' },
    { ...base, id: uid(), hostname: 'LT-FIN-012', serial: 'PF3B7QWE', owner: 'Grace Liu', dept: 'Finance', location: 'Singapore', os: 'windows', osVersion: '11 25H2', lastPatch: d(16), lastCheckin: d(2), pending: 3 },
    { ...base, id: uid(), hostname: 'SRV-APP-01', serial: 'VM-8841', owner: 'IT Ops', dept: 'IT', location: 'Frankfurt DC', os: 'ubuntu', osVersion: '26.04', lastPatch: d(2), lastCheckin: d(0), criticality: 'critical', ring: 'critical', patchClass: 'critical' },
    { ...base, id: uid(), hostname: 'SRV-DB-02', serial: 'VM-8842', owner: 'IT Ops', dept: 'IT', location: 'Frankfurt DC', os: 'ubuntu', osVersion: '24.04', lastPatch: d(6), lastCheckin: d(0), pending: 2, criticality: 'critical', ring: 'critical', patchClass: 'critical' },
    { ...base, id: uid(), hostname: 'SRV-LEGACY-03', serial: 'VM-1207', owner: 'IT Ops', dept: 'IT', location: 'Frankfurt DC', os: 'ubuntu', osVersion: '20.04', lastPatch: d(44), lastCheckin: d(3), pending: 28, criticality: 'high' },
    { ...base, id: uid(), hostname: 'PH-SALES-11', serial: 'R5CX41ABCDE', owner: 'Tom Becker', dept: 'Sales', location: 'Munich', os: 'android', osVersion: '17', lastPatch: d(8), lastCheckin: d(1), rebootPending: true, rebootSince: d(5) },
    { ...base, id: uid(), hostname: 'PH-SALES-19', serial: 'F17DL0XYZAB', owner: 'Aisha Khan', dept: 'Sales', location: 'Dubai', os: 'ios', osVersion: '27', lastPatch: d(4), lastCheckin: d(0) },
    { ...base, id: uid(), hostname: 'LT-HR-005', serial: '5CG2290HR5', owner: 'Emma Wilson', dept: 'HR', location: 'Toronto', os: 'windows', osVersion: '11 25H2', lastPatch: '', lastCheckin: '', pending: null },
    { ...base, id: uid(), hostname: 'LT-OPS-018', serial: 'PF1C8OPS', owner: 'Lucas Meyer', dept: 'Ops', location: 'Hamburg', os: 'windows', osVersion: '11 25H2', lastPatch: d(10), lastCheckin: d(19), pending: 2 },
    { ...base, id: uid(), hostname: 'LT-ENG-044', serial: 'C02ZK9ENG44', owner: 'Noah Smith', dept: 'Engineering', location: 'Austin', os: 'macos', osVersion: '14', lastPatch: d(21), lastCheckin: d(4), pending: 4 },
    { ...base, id: uid(), hostname: 'WS-CAD-002', serial: 'CZC241CAD2', owner: 'Ingrid Johansson', dept: 'Engineering', location: 'Gothenburg', os: 'windows', osVersion: '11 25H2', lastPatch: d(13), lastCheckin: d(1), pending: 2, criticality: 'high' },
    { ...base, id: uid(), hostname: 'KIOSK-LOBBY-01', serial: 'KIOSK-0091', owner: 'Facilities', dept: 'Ops', location: 'HQ lobby', os: 'windows', osVersion: '10 21H2', lastPatch: d(120), lastCheckin: d(1), exempt: true, exemptReason: 'Vendor-locked kiosk, compensating network isolation, replacement budgeted' },
    { ...base, id: uid(), hostname: 'LT-SUP-009', serial: '5CG2455SUP', owner: 'Oliver Brown', dept: 'Support', location: 'Dublin', os: 'windows', osVersion: '11 25H2', lastPatch: d(1), lastCheckin: d(0) },
    { ...base, id: uid(), hostname: 'TAB-WH-06', serial: 'R52N90WH06', owner: 'Warehouse team', dept: 'Ops', location: 'Rotterdam', os: 'android', osVersion: '14', lastPatch: d(26), lastCheckin: d(6), pending: 5, patchClass: 'routine' },
  ];
}
