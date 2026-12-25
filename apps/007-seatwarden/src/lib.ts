// SeatWarden core logic — pure, tested. Money in minor units (paise/cents).
export type Currency = 'INR' | 'USD' | 'EUR' | 'GBP';
export interface Sub { id: string; tool: string; vendor: string; category: string; seatsBought: number; pricePerSeatMinor: number; cycle: 'monthly' | 'annual'; currency: Currency; renewalDate: string; noticeDays: number; owner: string; notes: string; sample?: boolean }
export interface Assign { id: string; tool: string; person: string; email: string; lastActive: string; status: 'active' | 'left' | 'unknown'; role: string; reclaimed?: string; sample?: boolean }
export interface Saving { id: string; tool: string; person: string; seats: number; monthlyMinorHome: number; date: string; evidence: string }
export const uid = () => Math.random().toString(36).slice(2, 10);
export const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5);
export const todayISO = () => new Date().toISOString().slice(0, 10);
export function addDays(iso: string, n: number) { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
// Monthly cost per seat in its own currency minor units; annual normalized (labelled in UI).
export const monthlyPerSeat = (s: Sub) => s.cycle === 'annual' ? s.pricePerSeatMinor / 12 : s.pricePerSeatMinor;
// FX: rates[CUR] = units of CUR per 1 USD (Frankfurter base=USD). Convert minor->minor home.
export function convertMinor(minor: number, from: Currency, home: Currency, rates: Record<string, number>): number | null {
  if (from === home) return minor;
  const rf = from === 'USD' ? 1 : rates[from], rh = home === 'USD' ? 1 : rates[home];
  if (!rf || !rh) return null;
  return minor / rf * rh;
}
export interface Recon { sub: Sub; assigned: number; activeUsers: number; ghost: Assign[]; leavers: Assign[]; unused: number; reclaimable: number; monthlyWasteMinor: number; monthlySpendMinor: number; renewalIn: number; noticeBy: string; noticePassed: boolean }
export function reconcile(sub: Sub, assigns: Assign[], thresholdDays: number, today: string): Recon {
  const mine = assigns.filter(a => norm(a.tool) === norm(sub.tool) && !a.reclaimed);
  const leavers = mine.filter(a => a.status === 'left');
  const ghost = mine.filter(a => a.status !== 'left' && (!a.lastActive || daysBetween(a.lastActive, today) > thresholdDays));
  const activeUsers = mine.length - leavers.length - ghost.length;
  const unused = Math.max(0, sub.seatsBought - mine.length);
  const reclaimable = unused + ghost.length + leavers.length;
  const per = monthlyPerSeat(sub);
  return { sub, assigned: mine.length, activeUsers, ghost, leavers, unused, reclaimable,
    monthlyWasteMinor: reclaimable * per, monthlySpendMinor: sub.seatsBought * per,
    renewalIn: sub.renewalDate ? daysBetween(today, sub.renewalDate) : NaN,
    noticeBy: sub.renewalDate ? addDays(sub.renewalDate, -sub.noticeDays) : '',
    noticePassed: !!sub.renewalDate && daysBetween(today, addDays(sub.renewalDate, -sub.noticeDays)) < 0 };
}
export function duplicateCategories(subs: Sub[]): Record<string, string[]> {
  const m: Record<string, string[]> = {};
  for (const s of subs) { const c = norm(s.category); if (c) (m[c] ||= []).push(s.tool); }
  for (const c of Object.keys(m)) if (m[c].length < 2) delete m[c];
  return m;
}
// CSV
export function parseCSV(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) { const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some(x => x.trim())) rows.push(row); row = []; }
    else cell += c; }
  row.push(cell); if (row.some(x => x.trim())) rows.push(row);
  return rows;
}
const pick = (h: string[], names: string[]) => h.findIndex(x => names.includes(norm(x).replace(/[^a-z ]/g, '').trim()));
export interface ImportResult<T> { items: T[]; warnings: string[]; dupes: number }
export function importSubs(text: string, existing: Sub[]): ImportResult<Sub> {
  const rows = parseCSV(text); const warnings: string[] = []; if (rows.length < 2) return { items: [], warnings: ['No data rows found.'], dupes: 0 };
  const h = rows[0];
  const ix = { tool: pick(h, ['tool','software','product','name','app','subscription']), vendor: pick(h, ['vendor','provider']), cat: pick(h, ['category','type']), seats: pick(h, ['seats','seats bought','licences','licenses','quantity','qty','users']), price: pick(h, ['price','price per seat','cost','amount','rate']), cycle: pick(h, ['cycle','billing','billing cycle','term']), cur: pick(h, ['currency','curr']), renewal: pick(h, ['renewal','renewal date','renews','expiry','end date']), notice: pick(h, ['notice','notice days']), owner: pick(h, ['owner']) };
  if (ix.tool < 0) warnings.push('No tool/product column recognised.');
  const seen = new Set(existing.map(s => norm(s.tool))); const items: Sub[] = []; let dupes = 0;
  for (const r of rows.slice(1)) {
    const tool = (r[ix.tool] || '').trim(); if (!tool) continue;
    if (seen.has(norm(tool))) { dupes++; continue; } seen.add(norm(tool));
    const priceRaw = (r[ix.price] || '').replace(/[^0-9.]/g, '');
    if (/e\+?\d/i.test(r[ix.price] || '')) warnings.push(`${tool}: price looks Excel-mangled (scientific notation) — check it.`);
    const cur = ((r[ix.cur] || 'USD').trim().toUpperCase()) as Currency;
    items.push({ id: uid(), tool, vendor: (r[ix.vendor] || '').trim(), category: (r[ix.cat] || '').trim(),
      seatsBought: Math.max(0, parseInt(r[ix.seats]) || 0), pricePerSeatMinor: Math.round((parseFloat(priceRaw) || 0) * 100),
      cycle: /annual|year/i.test(r[ix.cycle] || '') ? 'annual' : 'monthly',
      currency: ['INR','USD','EUR','GBP'].includes(cur) ? cur : 'USD',
      renewalDate: parseDate(r[ix.renewal] || ''), noticeDays: parseInt(r[ix.notice]) || 30, owner: (r[ix.owner] || '').trim(), notes: '' });
  }
  return { items, warnings, dupes };
}
export function importAssigns(text: string, existing: Assign[]): ImportResult<Assign> {
  const rows = parseCSV(text); const warnings: string[] = []; if (rows.length < 2) return { items: [], warnings: ['No data rows found.'], dupes: 0 };
  const h = rows[0];
  const ix = { tool: pick(h, ['tool','software','product','app','subscription']), person: pick(h, ['person','name','user','employee','member']), email: pick(h, ['email','e mail']), last: pick(h, ['last active','last login','last used','lastactive']), status: pick(h, ['status','employment','employment status']), role: pick(h, ['role','title']) };
  if (ix.tool < 0 || ix.person < 0) warnings.push('Need tool and person/user columns.');
  const seen = new Set(existing.map(a => norm(a.tool) + '|' + norm(a.email || a.person))); const items: Assign[] = []; let dupes = 0;
  for (const r of rows.slice(1)) {
    const tool = (r[ix.tool] || '').trim(), person = (r[ix.person] || '').trim(); if (!tool || !person) continue;
    const email = (r[ix.email] || '').trim(); const key = norm(tool) + '|' + norm(email || person);
    if (seen.has(key)) { dupes++; continue; } seen.add(key);
    const st = norm(r[ix.status] || '');
    items.push({ id: uid(), tool, person, email, lastActive: parseDate(r[ix.last] || ''),
      status: /left|leaver|departed|terminated|inactive employee/.test(st) ? 'left' : st === 'active' ? 'active' : 'unknown',
      role: (r[ix.role] || '').trim() });
  }
  return { items, warnings, dupes };
}
export function parseDate(s: string): string {
  s = s.trim(); if (!s) return '';
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/); // day-first assumed, labelled in UI
  if (m) return `${m[3]}-${m[2].padStart(2,'0')}-${m[1].padStart(2,'0')}`;
  const d = new Date(s); return isNaN(+d) ? '' : d.toISOString().slice(0, 10);
}
export const csvCell = (v: string | number) => { let s = String(v); if (/^[=+\-@\t]/.test(s)) s = "'" + s; return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
export const fmtMoney = (minor: number, cur: Currency) => {
  const sym = { INR: '₹', USD: '$', EUR: '€', GBP: '£' }[cur];
  return sym + (minor / 100).toLocaleString(cur === 'INR' ? 'en-IN' : 'en-US', { maximumFractionDigits: 0 });
};
export const realizedTotal = (savings: Saving[]) => savings.reduce((t, s) => t + s.monthlyMinorHome * 12, 0);
