// SeatWarden core logic — pure, tested. Money is ALWAYS integer minor units
// (paise/cents): annual normalization and FX conversion round to the nearest
// minor unit at the per-seat step, so waste/spend/savings never carry
// fractional paise that display rounding would silently hide or invent.
export type Currency = 'INR' | 'USD' | 'EUR' | 'GBP';
export interface Sub { id: string; tool: string; vendor: string; category: string; seatsBought: number; pricePerSeatMinor: number; cycle: 'monthly' | 'annual'; currency: Currency; renewalDate: string; noticeDays: number; owner: string; notes: string; sample?: boolean }
export interface Assign { id: string; tool: string; person: string; email: string; lastActive: string; status: 'active' | 'left' | 'unknown'; role: string; reclaimed?: string; sample?: boolean }
export interface Saving { id: string; tool: string; person: string; seats: number; monthlyMinorHome: number; date: string; evidence: string }
export const uid = () => Math.random().toString(36).slice(2, 10);
export const norm = (s: string) => (s || '').trim().toLowerCase().replace(/\s+/g, ' ');

// --- Dates (strict: 2027-02-31 is invalid, never silently rolled to March) ---
export function isValidISODate(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || '');
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}
export const daysBetween = (a: string, b: string) =>
  isValidISODate(a) && isValidISODate(b)
    ? Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5)
    : NaN;
export const todayISO = () => {
  const d = new Date(); // local calendar day, not UTC (IST evening must not flip the date)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
export function addDays(iso: string, n: number) {
  if (!isValidISODate(iso)) return '';
  const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export function parseDate(s: string): string {
  s = (s || '').trim(); if (!s) return '';
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) { const iso = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`; return isValidISODate(iso) ? iso : ''; }
  m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (m) {
    // Day-first assumed (labelled in UI), unless that is impossible and
    // month-first is the only reading (e.g. 06/25/2027).
    let [, a, b, y] = m;
    if (+b > 12 && +a <= 12) [a, b] = [b, a];
    const iso = `${y}-${b.padStart(2, '0')}-${a.padStart(2, '0')}`;
    return isValidISODate(iso) ? iso : '';
  }
  m = s.match(/^(\d{1,2})[ -]([A-Za-z]{3,9})[ -](\d{4})$/); // 15 Mar 2027
  if (m) {
    const mon = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'].indexOf(m[2].slice(0, 3).toLowerCase());
    if (mon >= 0) { const iso = `${m[3]}-${String(mon + 1).padStart(2, '0')}-${m[1].padStart(2, '0')}`; return isValidISODate(iso) ? iso : ''; }
  }
  return ''; // never guess via Date.parse (timezone day-shift + locale ambiguity)
}

// --- Money ---
const clampInt = (n: number) => Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
// Monthly cost per seat in its own currency, integer minor units.
export const monthlyPerSeat = (s: Sub) =>
  s.cycle === 'annual' ? Math.round(clampInt(s.pricePerSeatMinor) / 12) : clampInt(s.pricePerSeatMinor);
// FX: rates[CUR] = units of CUR per 1 USD (Frankfurter base=USD).
export function convertMinor(minor: number, from: Currency, home: Currency, rates: Record<string, number>): number | null {
  if (!Number.isFinite(minor)) return null;
  if (from === home) return Math.round(minor);
  const rf = from === 'USD' ? 1 : rates[from], rh = home === 'USD' ? 1 : rates[home];
  if (!Number.isFinite(rf) || !Number.isFinite(rh) || rf <= 0 || rh <= 0) return null;
  return Math.round(minor / rf * rh);
}
// ECB reference rates publish on business days: a Friday rate read on Monday
// is 3 days old and normal. Older than 4 days (or invalid/future) is stale,
// regardless of when it was fetched — a fresh fetch of an old rate is stale.
export const fxAgeDays = (rateDate: string, today: string) => daysBetween(rateDate, today);
export const isFxStale = (rateDate: string, today: string) => {
  const age = fxAgeDays(rateDate, today);
  return !Number.isFinite(age) || age < 0 || age > 4;
};
export const fmtMoney = (minor: number, cur: Currency) => {
  const sym = { INR: '₹', USD: '$', EUR: '€', GBP: '£' }[cur];
  const neg = minor < 0; const abs = Math.abs(Math.round(minor));
  const frac = abs % 100 !== 0; // show paise/cents when they exist; $15.50 must not render as $16
  return (neg ? '-' : '') + sym + (abs / 100).toLocaleString(cur === 'INR' ? 'en-IN' : 'en-US',
    { minimumFractionDigits: frac ? 2 : 0, maximumFractionDigits: frac ? 2 : 0 });
};

// --- Reconciliation ---
// One person = one seat per tool, even if an import/restore duplicated the
// row. Keep the freshest evidence; on a tie a leaver record wins (safer to
// surface for reclaim than to hide).
export function dedupeAssigns(assigns: Assign[]): Assign[] {
  const byKey = new Map<string, Assign>();
  for (const a of assigns) {
    const key = norm(a.tool) + '|' + norm(a.email || a.person);
    const prev = byKey.get(key);
    if (!prev) { byKey.set(key, a); continue; }
    const fresh = (x: Assign) => isValidISODate(x.lastActive) ? x.lastActive : '';
    if (fresh(a) > fresh(prev) || (fresh(a) === fresh(prev) && a.status === 'left' && prev.status !== 'left'))
      byKey.set(key, a);
  }
  return [...byKey.values()];
}
export interface Recon { sub: Sub; assigned: number; activeUsers: number; ghost: Assign[]; leavers: Assign[]; unused: number; overAssigned: number; reclaimable: number; monthlyWasteMinor: number; monthlySpendMinor: number; renewalIn: number; noticeBy: string; noticePassed: boolean }
export function reconcile(sub: Sub, assigns: Assign[], thresholdDays: number, today: string): Recon {
  const mine = dedupeAssigns(assigns.filter(a => norm(a.tool) === norm(sub.tool) && !a.reclaimed));
  const leavers = mine.filter(a => a.status === 'left');
  // Ghost = no trustworthy recent activity: missing/invalid/future last-active
  // date, or inactive strictly over the threshold (exactly at it is not ghost).
  const ghost = mine.filter(a => {
    if (a.status === 'left') return false;
    const idle = daysBetween(a.lastActive, today);
    return !Number.isFinite(idle) || idle < 0 || idle > thresholdDays;
  });
  const activeUsers = mine.length - leavers.length - ghost.length;
  const bought = clampInt(sub.seatsBought);
  const unused = Math.max(0, bought - mine.length);
  const overAssigned = Math.max(0, mine.length - bought);
  // Waste can never exceed spend: with more people assigned than seats bought,
  // only the bought seats are being paid for, however many ghosts there are.
  const reclaimable = Math.min(bought, unused + ghost.length + leavers.length);
  const per = monthlyPerSeat(sub);
  const renewalOk = isValidISODate(sub.renewalDate);
  const noticeBy = renewalOk ? addDays(sub.renewalDate, -clampInt(sub.noticeDays)) : '';
  return { sub, assigned: mine.length, activeUsers, ghost, leavers, unused, overAssigned, reclaimable,
    monthlyWasteMinor: reclaimable * per, monthlySpendMinor: bought * per,
    renewalIn: renewalOk ? daysBetween(today, sub.renewalDate) : NaN,
    noticeBy, noticePassed: !!noticeBy && daysBetween(today, noticeBy) < 0 };
}
export function duplicateCategories(subs: Sub[]): Record<string, string[]> {
  const m: Record<string, string[]> = {};
  for (const s of subs) { const c = norm(s.category); if (c) (m[c] ||= []).push(s.tool); }
  for (const c of Object.keys(m)) if (m[c].length < 2) delete m[c];
  return m;
}
export const realizedTotal = (savings: Saving[]) =>
  savings.reduce((t, s) => t + (Number.isFinite(s.monthlyMinorHome) ? Math.round(s.monthlyMinorHome) * 12 : 0), 0);

// --- CSV ---
export function parseCSV(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = [], cell = '', q = false;
  const src = (text || '').replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) { const c = src[i];
    if (q) { if (c === '"' && src[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"' && cell === '') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && src[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some(x => x.trim())) rows.push(row); row = []; }
    else cell += c; }
  row.push(cell); if (row.some(x => x.trim())) rows.push(row);
  return rows;
}
const headerKey = (s: string) => norm(s).replace(/\([^)]*\)/g, ' ').replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
// Exact header first, then a header that contains the synonym as words
// ("Price per seat (USD)", "Email address", "Last active date" all match).
const pick = (h: string[], names: string[]) => {
  const keys = h.map(headerKey);
  for (const n of names) { const i = keys.indexOf(n); if (i >= 0) return i; }
  for (const n of names) { const i = keys.findIndex(k => (' ' + k + ' ').includes(' ' + n + ' ')); if (i >= 0) return i; }
  return -1;
};
// "1,299.00" / "₹1,299" / "15,50" (decimal comma) / "-5" (rejected, not flipped positive)
export function parseMoneyMinor(raw: string): number | null {
  let s = (raw || '').trim().replace(/^(₹|rs\.?|inr|\$|usd|€|eur|£|gbp)\s*/i, '').replace(/\s*(inr|usd|eur|gbp)$/i, '').trim();
  if (!s || /^-/.test(s) || /e\+?\d/i.test(s)) return null;
  s = s.replace(/[\s']/g, '');
  if (!/^[\d.,]+$/.test(s)) return null;
  const lastDot = s.lastIndexOf('.'), lastComma = s.lastIndexOf(',');
  if (lastDot >= 0 && lastComma >= 0) {
    const dec = Math.max(lastDot, lastComma);
    s = s.slice(0, dec).replace(/[.,]/g, '') + '.' + s.slice(dec + 1);
  } else if (lastComma >= 0) {
    const tail = s.slice(lastComma + 1);
    s = tail.length === 3 && s.indexOf(',') === lastComma ? s.replace(',', '') : s.replace(',', '.');
    if (s.includes(',')) s = s.replace(/,/g, '');
  }
  const v = parseFloat(s);
  return Number.isFinite(v) && v >= 0 ? Math.round(v * 100) : null;
}
export function parseCount(raw: string): number | null {
  const s = (raw || '').trim().replace(/,/g, ''); // "1,000" seats is 1000, not 1
  if (!/^\d+(\.0+)?$/.test(s)) return null;
  return parseInt(s, 10);
}
export function parseCurrency(raw: string): Currency | null {
  const s = norm(raw);
  if (!s) return null;
  if (s === 'inr' || s.includes('₹') || /\brs\b|rupee/.test(s)) return 'INR';
  if (s === 'usd' || s.includes('$') || /dollar/.test(s)) return 'USD';
  if (s === 'eur' || s.includes('€') || /euro/.test(s)) return 'EUR';
  if (s === 'gbp' || s.includes('£') || /pound|sterling/.test(s)) return 'GBP';
  return null;
}
export interface ImportResult<T> { items: T[]; warnings: string[]; dupes: number }
export function importSubs(text: string, existing: Sub[]): ImportResult<Sub> {
  const rows = parseCSV(text); const warnings: string[] = [];
  if (rows.length < 2) return { items: [], warnings: ['No data rows found.'], dupes: 0 };
  const h = rows[0];
  const ix = { tool: pick(h, ['tool','software','product','name','app','subscription']),
    vendor: pick(h, ['vendor','provider']), cat: pick(h, ['category','type']),
    seats: pick(h, ['seats bought','seats purchased','total seats','seats','licences','licenses','licence count','license count','quantity','qty']),
    price: pick(h, ['price per seat','cost per seat','per seat','price','cost','amount','rate']),
    cycle: pick(h, ['billing cycle','cycle','billing','term']),
    cur: pick(h, ['currency','curr']), renewal: pick(h, ['renewal date','renewal','renews','expiry','end date']),
    notice: pick(h, ['notice days','notice']), owner: pick(h, ['owner']) };
  if (ix.tool < 0) warnings.push('No tool/product column recognised — nothing can be imported safely.');
  if (ix.seats < 0) warnings.push('No seats column recognised — seats will import as 0.');
  if (ix.price < 0) warnings.push('No price column recognised — prices will import as 0.');
  if (ix.tool < 0) return { items: [], warnings, dupes: 0 };
  const seen = new Set(existing.map(s => norm(s.tool))); const items: Sub[] = []; let dupes = 0;
  for (const r of rows.slice(1)) {
    const tool = (r[ix.tool] || '').trim(); if (!tool) continue;
    if (seen.has(norm(tool))) { dupes++; continue; } seen.add(norm(tool));
    const priceRaw = ix.price >= 0 ? (r[ix.price] || '') : '';
    if (/e\+?\d/i.test(priceRaw)) warnings.push(`${tool}: price "${priceRaw.trim()}" looks Excel-mangled (scientific notation) — imported as 0, fix it.`);
    const price = parseMoneyMinor(priceRaw);
    if (price === null && priceRaw.trim() && !/e\+?\d/i.test(priceRaw)) warnings.push(`${tool}: price "${priceRaw.trim()}" not understood — imported as 0.`);
    const seatsRaw = ix.seats >= 0 ? (r[ix.seats] || '') : '';
    const seats = parseCount(seatsRaw);
    if (seats === null && seatsRaw.trim()) warnings.push(`${tool}: seats "${seatsRaw.trim()}" not a whole number — imported as 0.`);
    const curRaw = ix.cur >= 0 ? (r[ix.cur] || '') : '';
    const cur = parseCurrency(curRaw) || parseCurrency(priceRaw);
    if (!cur && curRaw.trim()) warnings.push(`${tool}: currency "${curRaw.trim()}" not one of INR/USD/EUR/GBP — imported as USD, check it.`);
    const renewalRaw = ix.renewal >= 0 ? (r[ix.renewal] || '').trim() : '';
    const renewalDate = parseDate(renewalRaw);
    if (renewalRaw && !renewalDate) warnings.push(`${tool}: renewal date "${renewalRaw}" not understood (use YYYY-MM-DD or DD/MM/YYYY) — left blank.`);
    items.push({ id: uid(), tool, vendor: ix.vendor >= 0 ? (r[ix.vendor] || '').trim() : '',
      category: ix.cat >= 0 ? (r[ix.cat] || '').trim() : '',
      seatsBought: seats ?? 0, pricePerSeatMinor: price ?? 0,
      cycle: /annual|year|yr/i.test(ix.cycle >= 0 ? (r[ix.cycle] || '') : '') ? 'annual' : 'monthly',
      currency: cur || 'USD', renewalDate,
      noticeDays: (ix.notice >= 0 ? parseCount(r[ix.notice] || '') : null) ?? 30,
      owner: ix.owner >= 0 ? (r[ix.owner] || '').trim() : '', notes: '' });
  }
  if (dupes) warnings.push(`${dupes} duplicate tool row(s) skipped (one row per tool; a second plan for the same tool needs a distinct tool name).`);
  return { items, warnings, dupes };
}
export function importAssigns(text: string, existing: Assign[]): ImportResult<Assign> {
  const rows = parseCSV(text); const warnings: string[] = [];
  if (rows.length < 2) return { items: [], warnings: ['No data rows found.'], dupes: 0 };
  const h = rows[0];
  const ix = { tool: pick(h, ['tool','software','product','app','subscription']),
    person: pick(h, ['person','employee name','name','user','employee','member']),
    email: pick(h, ['email address','email','e mail']),
    last: pick(h, ['last active date','last active','last login','last used','lastactive']),
    status: pick(h, ['employment status','status','employment']),
    role: pick(h, ['role','title','job title']) };
  if (ix.tool < 0 || ix.person < 0) { warnings.push('Need tool and person/user columns — nothing imported.'); return { items: [], warnings, dupes: 0 }; }
  // Dedupe on email AND on person (same human with/without email is one seat).
  // Reclaimed rows do not block a re-import: someone who rejoins gets a seat again.
  const emailKeys = new Set<string>(), personKeys = new Set<string>();
  for (const a of existing) {
    if (a.reclaimed) continue;
    if (a.email) emailKeys.add(norm(a.tool) + '|' + norm(a.email));
    personKeys.add(norm(a.tool) + '|' + norm(a.person));
  }
  const items: Assign[] = []; let dupes = 0;
  for (const r of rows.slice(1)) {
    const tool = (r[ix.tool] || '').trim(), person = (r[ix.person] || '').trim();
    if (!tool || !person) continue;
    const email = ix.email >= 0 ? (r[ix.email] || '').trim() : '';
    const eKey = email ? norm(tool) + '|' + norm(email) : '', pKey = norm(tool) + '|' + norm(person);
    const lastRaw = ix.last >= 0 ? (r[ix.last] || '').trim() : '';
    const lastActive = parseDate(lastRaw);
    if (lastRaw && !lastActive) warnings.push(`${person} (${tool}): last-active "${lastRaw}" not understood — treated as no date (ghost).`);
    const st = norm(ix.status >= 0 ? (r[ix.status] || '') : '');
    const status: Assign['status'] =
      /left|leaver|departed|terminated|resigned|exited|offboarded|inactive employee/.test(st) ? 'left'
      : /^(active|employed|current|working)$/.test(st) ? 'active' : 'unknown';
    const dupeAt = items.findIndex(a => norm(a.tool) === norm(tool) &&
      ((email && norm(a.email) === norm(email)) || norm(a.person) === norm(person)));
    if ((eKey && emailKeys.has(eKey)) || personKeys.has(pKey) || dupeAt >= 0) {
      dupes++;
      // A repeated row inside the same file with fresher activity updates the
      // first copy instead of being silently dropped.
      if (dupeAt >= 0 && lastActive && lastActive > (items[dupeAt].lastActive || ''))
        items[dupeAt] = { ...items[dupeAt], lastActive, status, email: email || items[dupeAt].email };
      continue;
    }
    if (eKey) emailKeys.add(eKey); personKeys.add(pKey);
    items.push({ id: uid(), tool, person, email, lastActive, status,
      role: ix.role >= 0 ? (r[ix.role] || '').trim() : '' });
  }
  return { items, warnings, dupes };
}
export const csvCell = (v: string | number) => {
  let s = String(v);
  if (/^\s*[=+\-@\t\r]/.test(s)) s = "'" + s; // formula-injection neutralized
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};

// --- Labelled samples: fictional people, dates relative to the day they are
// loaded so the demo is never stale (renewals/ghosts always read correctly).
const FIRST = ['Asha','Rohan','Meera','Kabir','Priya','Arjun','Sana','Vikram','Nisha','Dev','Ishita','Rahul','Ananya','Karan','Divya','Manav','Ritu','Sameer','Tara','Nikhil','Farah','Aditya','Kavya','Varun','Leena','Omar','Pooja','Yash','Reema','Sahil'];
const LAST = ['Sharma','Patel','Iyer','Khan','Reddy','Nair','Gupta','Singh','Rao','Mehta','Das','Kaur','Verma','Joshi','Pillai','Chopra','Malik','Bose','Anand','Kulkarni'];
const ROLES = ['Engineer','Designer','PM','Support','Sales','Ops','Analyst','QA','Marketing','Finance'];
export function makeSamples(today: string): { subs: Sub[]; assigns: Assign[] } {
  const subs: Sub[] = [
    { id: uid(), tool: 'Slack', vendor: 'Salesforce', category: 'Chat', seatsBought: 50, pricePerSeatMinor: 1500, cycle: 'monthly', currency: 'USD', renewalDate: addDays(today, 38), noticeDays: 30, owner: 'IT', notes: '', sample: true },
    { id: uid(), tool: 'Microsoft Teams', vendor: 'Microsoft', category: 'Chat', seatsBought: 25, pricePerSeatMinor: 650, cycle: 'monthly', currency: 'EUR', renewalDate: addDays(today, 120), noticeDays: 30, owner: 'IT', notes: '', sample: true },
    { id: uid(), tool: 'Figma', vendor: 'Figma', category: 'Design', seatsBought: 20, pricePerSeatMinor: 18000, cycle: 'annual', currency: 'USD', renewalDate: addDays(today, 84), noticeDays: 30, owner: 'Design', notes: '', sample: true },
    { id: uid(), tool: 'Zoom', vendor: 'Zoom', category: 'Meetings', seatsBought: 30, pricePerSeatMinor: 1199, cycle: 'monthly', currency: 'GBP', renewalDate: addDays(today, 16), noticeDays: 30, owner: 'IT', notes: '', sample: true },
    { id: uid(), tool: 'Notion', vendor: 'Notion Labs', category: 'Docs', seatsBought: 40, pricePerSeatMinor: 65000, cycle: 'monthly', currency: 'INR', renewalDate: addDays(today, 9), noticeDays: 7, owner: 'Ops', notes: '', sample: true }];
  const assigns: Assign[] = []; let n = 0;
  const person = () => { const i = n++; const name = `${FIRST[i % FIRST.length]} ${LAST[(i * 7 + 3) % LAST.length]}`;
    return { person: name, email: name.toLowerCase().replace(' ', '.') + '@example.com', role: ROLES[i % ROLES.length] }; };
  const add = (tool: string, count: number, idleDays: (i: number) => number | null, status: Assign['status']) => {
    for (let i = 0; i < count; i++) { const idle = idleDays(i);
      assigns.push({ id: uid(), tool, ...person(), lastActive: idle === null ? '' : addDays(today, -idle), status, sample: true }); }
  };
  add('Slack', 34, i => i % 13, 'active');            // used this fortnight
  add('Slack', 5, i => 75 + i * 21, 'active');         // ghosts
  add('Slack', 1, () => null, 'unknown');              // no last-active date = ghost
  add('Slack', 4, i => 40 + i * 35, 'left');           // leavers still holding seats
  add('Microsoft Teams', 12, i => i % 9, 'active');
  add('Microsoft Teams', 2, i => 90 + i * 40, 'active');
  add('Microsoft Teams', 1, () => 55, 'left');
  add('Figma', 14, i => i % 6, 'active');
  add('Figma', 2, i => 95 + i * 30, 'active');
  add('Zoom', 22, i => i % 11, 'active');
  add('Zoom', 1, () => 130, 'active');
  add('Zoom', 3, i => 60 + i * 45, 'left');
  add('Notion', 31, i => i % 8, 'active');
  add('Notion', 3, i => 80 + i * 25, 'active');
  add('Notion', 2, i => 35 + i * 50, 'left');
  return { subs, assigns };
}

// --- Live FX payloads. Primary: Frankfurter v2 (v1 carries a Deprecation
// header pointing at v2). Fallback: v1. Both normalize to
// { rates: units per 1 USD, date: oldest rate date in the payload }.
export interface FxPayload { rates: Record<string, number>; date: string }
export function parseFxV2(j: unknown): FxPayload | null {
  if (!Array.isArray(j)) return null;
  const rates: Record<string, number> = {}; let date = '';
  for (const row of j as any[]) {
    if (!row || row.base !== 'USD' || !['INR', 'EUR', 'GBP'].includes(row.quote)) continue;
    if (!Number.isFinite(row.rate) || row.rate <= 0 || !isValidISODate(row.date)) return null;
    rates[row.quote] = row.rate;
    if (!date || row.date < date) date = row.date; // honest oldest-of-set date
  }
  return ['INR', 'EUR', 'GBP'].every(c => rates[c]) && date ? { rates, date } : null;
}
export function parseFxV1(j: any): FxPayload | null {
  if (!j || j.base !== 'USD' || !isValidISODate(j.date)) return null;
  const rates: Record<string, number> = {};
  for (const c of ['INR', 'EUR', 'GBP']) {
    if (!Number.isFinite(j.rates?.[c]) || j.rates[c] <= 0) return null;
    rates[c] = j.rates[c];
  }
  return { rates, date: j.date };
}
