import { useEffect, useMemo, useRef, useState } from 'react';
import { LocalNotifications } from '@capacitor/local-notifications';
import { Capacitor } from '@capacitor/core';
import * as L from './lib';

interface State { subs: L.Sub[]; assigns: L.Assign[]; savings: L.Saving[]; threshold: number; home: L.Currency; fx: { rates: Record<string, number>; date: string; fetched: string } | null; manualRate: string }
const KEY = 'seatwarden-v1';
const blank: State = { subs: [], assigns: [], savings: [], threshold: 60, home: 'INR', fx: null, manualRate: '' };
function load(): State { try { return { ...blank, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { return blank; } }
const samples = (): Partial<State> => {
  const subs: L.Sub[] = [
    { id: L.uid(), tool: 'Slack', vendor: 'Salesforce', category: 'Chat', seatsBought: 50, pricePerSeatMinor: 1500, cycle: 'monthly', currency: 'USD', renewalDate: L.addDays(L.todayISO(), 40), noticeDays: 30, owner: 'IT', notes: '', sample: true },
    { id: L.uid(), tool: 'Figma', vendor: 'Figma', category: 'Design', seatsBought: 20, pricePerSeatMinor: 18000, cycle: 'annual', currency: 'USD', renewalDate: L.addDays(L.todayISO(), 90), noticeDays: 30, owner: 'Design', notes: '', sample: true },
    { id: L.uid(), tool: 'Zoom', vendor: 'Zoom', category: 'Meetings', seatsBought: 30, pricePerSeatMinor: 1300, cycle: 'monthly', currency: 'USD', renewalDate: L.addDays(L.todayISO(), 15), noticeDays: 30, owner: 'IT', notes: '', sample: true }];
  const assigns: L.Assign[] = [];
  const add = (tool: string, n: number, last: string, st: L.Assign['status']) => { for (let i = 0; i < n; i++) assigns.push({ id: L.uid(), tool, person: `Sample ${tool} user ${assigns.length + 1}`, email: '', lastActive: last, status: st, role: '', sample: true }); };
  add('Slack', 33, L.addDays(L.todayISO(), -2), 'active'); add('Slack', 5, L.addDays(L.todayISO(), -140), 'active'); add('Slack', 4, L.addDays(L.todayISO(), -200), 'left');
  add('Figma', 14, L.addDays(L.todayISO(), -1), 'active'); add('Figma', 2, L.addDays(L.todayISO(), -95), 'active');
  add('Zoom', 22, L.addDays(L.todayISO(), -3), 'active'); add('Zoom', 3, L.addDays(L.todayISO(), -120), 'left');
  return { subs, assigns };
};

export default function App() {
  const [st, setSt] = useState<State>(() => { const s = load(); if (location.hash === '#samples' && s.subs.length === 0) { const sm = samples(); return { ...s, subs: sm.subs!, assigns: sm.assigns!, fx: s.fx || { rates: { INR: 92.89, EUR: 0.93502, GBP: 0.78278 }, date: '2026-12-24', fetched: L.todayISO() } }; } return s; });
  const [tab, setTab] = useState<'box' | 'reclaim' | 'import' | 'vault'>('box');
  const [msg, setMsg] = useState('');
  const [preview, setPreview] = useState<{ kind: string; items: any[]; warnings: string[]; dupes: number } | null>(null);
  const [form, setForm] = useState<any>(null);
  const [fxMsg, setFxMsg] = useState('');
  useEffect(() => { localStorage.setItem(KEY, JSON.stringify(st)); }, [st]);
  const today = L.todayISO();
  const rates = useMemo(() => {
    const r = { ...(st.fx?.rates || {}) };
    const m = parseFloat(st.manualRate);
    if (m > 0 && st.home !== 'USD') r[st.home] = m; // manual USD->home override
    return r;
  }, [st.fx, st.manualRate, st.home]);
  const homeMinor = (minor: number, cur: L.Currency) => L.convertMinor(minor, cur, st.home, rates);
  const recons = useMemo(() => st.subs.map(s => L.reconcile(s, st.assigns, st.threshold, today)), [st, today]);
  const dupCats = L.duplicateCategories(st.subs);
  const totals = useMemo(() => {
    let spend = 0, waste = 0, unknownFx = 0;
    for (const r of recons) {
      const sp = homeMinor(r.monthlySpendMinor, r.sub.currency), wa = homeMinor(r.monthlyWasteMinor, r.sub.currency);
      if (sp === null || wa === null) unknownFx++; else { spend += sp; waste += wa; }
    }
    return { spend, waste, unknownFx };
  }, [recons, rates, st.home]);
  const reclaimRows = useMemo(() => recons.flatMap(r => [
    ...r.leavers.map(a => ({ r, a, why: 'Left the company' })),
    ...r.ghost.map(a => ({ r, a, why: a.lastActive ? `Inactive since ${a.lastActive}` : 'No last-active date' })),
  ]).sort((x, y) => (homeMinor(y.r.monthlyWasteMinor, y.r.sub.currency) || 0) - (homeMinor(x.r.monthlyWasteMinor, x.r.sub.currency) || 0)), [recons, rates]);

  async function fetchFx() {
    setFxMsg('Fetching live rates…');
    try {
      const res = await fetch('https://api.frankfurter.dev/v1/latest?base=USD&symbols=INR,EUR,GBP');
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const j = await res.json();
      setSt(s => ({ ...s, fx: { rates: j.rates, date: j.date, fetched: today } }));
      setFxMsg(`Live rates loaded — rate date ${j.date} (Frankfurter, ECB reference).`);
    } catch (e: any) {
      setFxMsg(st.fx ? `Offline — using cached rates from ${st.fx.date} (stale, labelled).` : 'Could not fetch rates and none cached. Set a manual USD rate in Vault, or reconnect.');
    }
  }
  useEffect(() => { if (!st.fx || st.fx.fetched !== today) fetchFx(); /* once on open */ }, []); // eslint-disable-line

  function reclaim(r: L.Recon, a: L.Assign) {
    const monthly = homeMinor(L.monthlyPerSeat(r.sub), r.sub.currency) || 0;
    setSt(s => ({ ...s, assigns: s.assigns.map(x => x.id === a.id ? { ...x, reclaimed: today } : x),
      savings: [...s.savings, { id: L.uid(), tool: r.sub.tool, person: a.person, seats: 1, monthlyMinorHome: monthly, date: today, evidence: 'Marked reclaimed in SeatWarden' }] }));
    setMsg(`Reclaimed ${a.person}'s ${r.sub.tool} seat — ${L.fmtMoney(monthly * 12, st.home)}/year added to savings ledger. Now actually remove it at the vendor before renewal.`);
  }
  function cutUnused(r: L.Recon) {
    const monthly = (homeMinor(L.monthlyPerSeat(r.sub), r.sub.currency) || 0) * r.unused;
    setSt(s => ({ ...s, subs: s.subs.map(x => x.id === r.sub.id ? { ...x, seatsBought: x.seatsBought - r.unused } : x),
      savings: [...s.savings, { id: L.uid(), tool: r.sub.tool, person: `${r.unused} unassigned seats cut`, seats: r.unused, monthlyMinorHome: monthly, date: today, evidence: 'Seat count reduced in SeatWarden' }] }));
    setMsg(`Cut ${r.unused} unassigned ${r.sub.tool} seats — ${L.fmtMoney(monthly * 12, st.home)}/year. Confirm the reduction with the vendor before ${r.noticeBy || 'renewal'}.`);
  }
  function onFile(kind: 'subs' | 'assigns', f: File) {
    f.text().then(t => {
      const r = kind === 'subs' ? L.importSubs(t, st.subs) : L.importAssigns(t, st.assigns);
      setPreview({ kind, items: r.items, warnings: r.warnings, dupes: r.dupes });
    });
  }
  function applyPreview() {
    if (!preview) return;
    setSt(s => preview.kind === 'subs' ? { ...s, subs: [...s.subs, ...preview.items] } : { ...s, assigns: [...s.assigns, ...preview.items] });
    setMsg(`Imported ${preview.items.length} ${preview.kind === 'subs' ? 'subscriptions' : 'assignments'} (${preview.dupes} duplicates skipped).`);
    setPreview(null); setTab('box');
  }
  function download(name: string, text: string, type = 'text/csv') {
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click();
  }
  function exportReport() {
    const lines = [['Tool','Category','Seats bought','Assigned','Active','Ghost','Leaver','Unused','Reclaimable','Monthly waste (own currency)','Currency','Renewal','Notice by'].join(',')];
    for (const r of recons) lines.push([r.sub.tool, r.sub.category, r.sub.seatsBought, r.assigned, r.activeUsers, r.ghost.length, r.leavers.length, r.unused, r.reclaimable, (r.monthlyWasteMinor / 100).toFixed(2), r.sub.currency, r.sub.renewalDate, r.noticeBy].map(L.csvCell).join(','));
    download('seatwarden-report.csv', lines.join('\n'));
  }
  async function alerts() {
    const soon = recons.filter(r => r.renewalIn >= 0 && r.renewalIn <= 45);
    if (!soon.length) { setMsg('No renewals in the next 45 days.'); return; }
    const body = soon.map(r => `${r.sub.tool} renews in ${r.renewalIn}d — cut ${r.reclaimable} seats by ${r.noticeBy}`).join('\n');
    if (Capacitor.isNativePlatform()) {
      await LocalNotifications.requestPermissions();
      await LocalNotifications.schedule({ notifications: soon.map((r, i) => ({ id: 700 + i, title: `SeatWarden: ${r.sub.tool} renewal`, body: `Renews in ${r.renewalIn} days. Notice deadline ${r.noticeBy}. ${r.reclaimable} reclaimable seats.`, schedule: { at: new Date(Date.now() + 60000) } })) });
      setMsg('Renewal alerts scheduled on this device.');
    } else if ('Notification' in window) { await Notification.requestPermission(); new Notification('SeatWarden renewals', { body }); setMsg(body); }
    else setMsg(body);
  }
  const realized = L.realizedTotal(st.savings);

  return <div className="app">
    <header>
      <div className="brand"><span className="seat-ico">▣</span><div><h1>SEATWARDEN</h1><p>Which seats does nobody use — and what do they cost?</p></div></div>
      <nav>
        {(['box','reclaim','import','vault'] as const).map(t => <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{t === 'box' ? 'Box Office' : t === 'reclaim' ? `Reclaim (${reclaimRows.length})` : t === 'import' ? 'Import' : 'Vault'}</button>)}
        <button className="gold" onClick={() => setForm({ tool: '', vendor: '', category: '', seatsBought: 10, price: '15', cycle: 'monthly', currency: 'USD', renewalDate: '', noticeDays: 30, owner: '' })}>+ Subscription</button>
      </nav>
    </header>
    {msg && <div className="msg" onClick={() => setMsg('')}>{msg}</div>}
    <section className="totals">
      <div><b>{L.fmtMoney(totals.spend, st.home)}/mo</b><span>Total seat spend</span></div>
      <div className="waste"><b>{L.fmtMoney(totals.waste, st.home)}/mo</b><span>Wasted on unused seats</span></div>
      <div><b>{L.fmtMoney(totals.waste * 12, st.home)}/yr</b><span>Reclaimable per year</span></div>
      <div className="saved"><b>{L.fmtMoney(realized, st.home)}/yr</b><span>Realized savings ledger</span></div>
    </section>
    <p className="fxline">{st.fx ? <>Rates: 1 USD = {st.home === 'USD' ? '1 USD' : `${(rates[st.home] || 0).toFixed(2)} ${st.home}`} · rate date {st.fx.date}{st.fx.fetched !== today ? ' · cached (stale)' : ''} · Frankfurter/ECB</> : 'No FX rates yet — totals in other currencies need rates (Vault).'}
      {totals.unknownFx > 0 && <> · {totals.unknownFx} subscription(s) excluded from totals: no rate.</>}
      {' '}Annual prices normalized to monthly. Every figure comes from your data — no industry averages.</p>

    {tab === 'box' && <>
      {st.subs.length === 0 && <div className="empty"><h2>The house is dark.</h2>
        <p>Import what you're billed for and who actually uses it (Import tab), add a subscription manually, or load labelled samples to see the seat map.</p>
        <button className="gold" onClick={() => { const s = samples(); setSt(x => ({ ...x, subs: s.subs!, assigns: s.assigns! })); }}>Load labelled samples</button></div>}
      {Object.entries(dupCats).map(([c, tools]) => <div key={c} className="dup">Duplicate category “{c}”: {tools.join(' + ')} — paying for two tools that do the same job?</div>)}
      <div className="grid">{recons.map(r => <article key={r.sub.id} className="card">
        <div className="cardhead"><div><h3>{r.sub.tool}{r.sub.sample && <em> SAMPLE</em>}</h3><span>{r.sub.category || 'uncategorized'} · {r.sub.vendor}</span></div>
          <div className="wastebox"><b>{L.fmtMoney(homeMinor(r.monthlyWasteMinor, r.sub.currency) ?? r.monthlyWasteMinor, homeMinor(r.monthlyWasteMinor, r.sub.currency) === null ? r.sub.currency : st.home)}/mo</b><span>wasted</span></div></div>
        <SeatMap r={r} />
        <ul className="facts">
          <li>{r.sub.seatsBought} bought · {r.activeUsers} active · {r.ghost.length} ghost · {r.leavers.length} leaver · {r.unused} unassigned</li>
          <li>{L.fmtMoney(r.sub.pricePerSeatMinor, r.sub.currency)}/seat/{r.sub.cycle === 'annual' ? 'yr' : 'mo'}{r.sub.cycle === 'annual' ? ` (= ${L.fmtMoney(L.monthlyPerSeat(r.sub), r.sub.currency)}/mo)` : ''}</li>
          {r.sub.renewalDate && <li className={r.noticePassed ? 'bad' : r.renewalIn <= 45 ? 'warn' : ''}>Renews {r.sub.renewalDate} ({r.renewalIn}d) · notice by {r.noticeBy}{r.noticePassed ? ' — PASSED' : ''}</li>}
          {r.reclaimable > 0 && <li className="act">Cut {r.reclaimable} seats before {r.noticeBy || 'renewal'} → save {L.fmtMoney((homeMinor(r.monthlyWasteMinor, r.sub.currency) ?? 0) * 12, st.home)}/yr</li>}
        </ul>
        <div className="row">
          {r.unused > 0 && <button onClick={() => cutUnused(r)}>Cut {r.unused} unassigned</button>}
          <button onClick={() => setTab('reclaim')}>Reclaim people</button>
          <button className="ghostbtn" onClick={() => { if (confirm(`Remove ${r.sub.tool}?`)) setSt(s => ({ ...s, subs: s.subs.filter(x => x.id !== r.sub.id) })); }}>Remove</button>
        </div>
      </article>)}</div>
      {st.subs.length > 0 && <div className="row"><button onClick={alerts}>Renewal alerts</button><button onClick={exportReport}>Export finance CSV</button><button onClick={() => window.print()}>Print report</button></div>}
    </>}

    {tab === 'reclaim' && <section className="panel"><h2>Reclaim list — sorted by money</h2>
      <p>Ghost = inactive over {st.threshold} days or no last-active date. SeatWarden prices the waste; you remove the seat at the vendor, then mark it here.</p>
      {reclaimRows.length === 0 && <p>No ghost or leaver seats. Empty chairs: none. 🎭</p>}
      {reclaimRows.map(({ r, a, why }) => <div key={a.id} className="reclaimrow">
        <div><b>{a.person}</b> — {r.sub.tool}<span>{why}{a.email ? ` · ${a.email}` : ''}</span></div>
        <div className="money">{L.fmtMoney((homeMinor(L.monthlyPerSeat(r.sub), r.sub.currency) ?? 0) * 12, st.home)}/yr</div>
        <button className="gold" onClick={() => reclaim(r, a)}>Mark reclaimed</button></div>)}
      {st.savings.length > 0 && <><h3>Savings ledger — {L.fmtMoney(realized, st.home)}/yr realized</h3>
        {st.savings.map(s => <div key={s.id} className="reclaimrow"><div><b>{s.tool}</b> — {s.person}<span>{s.date} · {s.evidence}</span></div><div className="money">{L.fmtMoney(s.monthlyMinorHome * 12, st.home)}/yr</div></div>)}</>}
    </section>}

    {tab === 'import' && <section className="panel"><h2>Import — preview before anything applies</h2>
      <p><b>1. Billed CSV</b> columns: tool, seats, price per seat, cycle, currency, renewal date, category, vendor, owner.</p>
      <input type="file" accept=".csv,text/csv" onChange={e => e.target.files?.[0] && onFile('subs', e.target.files[0])} />
      <p><b>2. Users CSV</b> columns: tool, person, email, last login, status (active/left), role. Dates day-first (DD/MM/YYYY) or ISO.</p>
      <input type="file" accept=".csv,text/csv" onChange={e => e.target.files?.[0] && onFile('assigns', e.target.files[0])} />
      <p className="hint">Example billed row: <code>Slack,50,15,monthly,USD,2027-01-15,Chat</code> · Example user row: <code>Slack,Asha,asha@co.com,2026-12-20,active</code></p>
      {preview && <div className="preview"><h3>Preview: {preview.items.length} new, {preview.dupes} duplicates skipped</h3>
        {preview.warnings.map((w, i) => <p key={i} className="warn">⚠ {w}</p>)}
        <pre>{preview.items.slice(0, 8).map((x: any) => preview.kind === 'subs' ? `${x.tool} — ${x.seatsBought} seats × ${L.fmtMoney(x.pricePerSeatMinor, x.currency)}/${x.cycle}` : `${x.tool} — ${x.person} (${x.status}, last ${x.lastActive || '?'})`).join('\n')}{preview.items.length > 8 ? `\n…and ${preview.items.length - 8} more` : ''}</pre>
        <div className="row"><button className="gold" onClick={applyPreview}>Apply import</button><button onClick={() => setPreview(null)}>Discard</button></div></div>}
    </section>}

    {tab === 'vault' && <section className="panel"><h2>Vault & settings</h2>
      <label>Home currency <select value={st.home} onChange={e => setSt(s => ({ ...s, home: e.target.value as L.Currency }))}>{(['INR','USD','EUR','GBP'] as const).map(c => <option key={c}>{c}</option>)}</select></label>
      <label>Ghost threshold <select value={st.threshold} onChange={e => setSt(s => ({ ...s, threshold: +e.target.value }))}>{[30, 60, 90].map(d => <option key={d} value={d}>{d} days inactive</option>)}</select></label>
      <div className="row"><button onClick={fetchFx}>Refresh live FX rates</button></div>
      {fxMsg && <p>{fxMsg}</p>}
      <label>Manual USD→{st.home} rate override (blank = live) <input value={st.manualRate} onChange={e => setSt(s => ({ ...s, manualRate: e.target.value }))} placeholder={st.fx?.rates[st.home]?.toString() || ''} /></label>
      <div className="row">
        <button onClick={() => download('seatwarden-backup.json', JSON.stringify(st, null, 2), 'application/json')}>JSON backup</button>
        <label className="filebtn">Restore<input type="file" accept=".json" hidden onChange={e => e.target.files?.[0]?.text().then(t => { try { setSt({ ...blank, ...JSON.parse(t) }); setMsg('Restored.'); } catch { setMsg('Restore failed: not a SeatWarden backup.'); } })} /></label>
        <button onClick={exportReport}>Finance CSV</button>
        <button className="ghostbtn" onClick={() => { if (confirm('Clear samples?')) setSt(s => ({ ...s, subs: s.subs.filter(x => !x.sample), assigns: s.assigns.filter(x => !x.sample) })); }}>Clear samples</button>
        <button className="ghostbtn" onClick={() => { if (confirm('Erase everything on this device?')) setSt(blank); }}>Erase all</button>
      </div>
      <p className="hint">Privacy: everything stays on this device. Only FX rate requests leave it (no data sent). SeatWarden finds and prices waste — it does not connect to vendors or cancel anything. Savings are realized only when you actually cut the seat.</p>
    </section>}

    {form && <div className="modal"><div className="sheet"><h2>Add subscription</h2>
      {(['tool','vendor','category','owner'] as const).map(k => <label key={k}>{k}<input value={form[k]} onChange={e => setForm({ ...form, [k]: e.target.value })} /></label>)}
      <label>Seats bought<input type="number" value={form.seatsBought} onChange={e => setForm({ ...form, seatsBought: +e.target.value })} /></label>
      <label>Price per seat<input value={form.price} onChange={e => setForm({ ...form, price: e.target.value })} /></label>
      <label>Cycle<select value={form.cycle} onChange={e => setForm({ ...form, cycle: e.target.value })}><option>monthly</option><option>annual</option></select></label>
      <label>Currency<select value={form.currency} onChange={e => setForm({ ...form, currency: e.target.value })}>{(['USD','INR','EUR','GBP'] as const).map(c => <option key={c}>{c}</option>)}</select></label>
      <label>Renewal date<input type="date" value={form.renewalDate} onChange={e => setForm({ ...form, renewalDate: e.target.value })} /></label>
      <label>Notice days<input type="number" value={form.noticeDays} onChange={e => setForm({ ...form, noticeDays: +e.target.value })} /></label>
      <div className="row"><button className="gold" onClick={() => {
        if (!form.tool.trim()) { setMsg('Tool name required.'); return; }
        setSt(s => ({ ...s, subs: [...s.subs, { id: L.uid(), tool: form.tool.trim(), vendor: form.vendor, category: form.category, seatsBought: form.seatsBought, pricePerSeatMinor: Math.round(parseFloat(form.price || '0') * 100), cycle: form.cycle, currency: form.currency, renewalDate: form.renewalDate, noticeDays: form.noticeDays, owner: form.owner, notes: '' }] }));
        setForm(null);
      }}>Save</button><button onClick={() => setForm(null)}>Cancel</button></div>
    </div></div>}
    <footer>SeatWarden v0.1.0 · App #007 · local-first, no login · waste priced from your data only</footer>
  </div>;
}
function SeatMap({ r }: { r: L.Recon }) {
  const cap = 30;
  const cells: string[] = [
    ...Array(r.activeUsers).fill('active'), ...Array(r.ghost.length).fill('ghost'),
    ...Array(r.leavers.length).fill('leaver'), ...Array(r.unused).fill('unused')];
  const shown = cells.slice(0, cap);
  return <div className="seatmap" aria-label={`${r.activeUsers} active, ${r.ghost.length} ghost, ${r.leavers.length} leaver, ${r.unused} unassigned seats`}>
    {shown.map((c, i) => <span key={i} className={`seat ${c}`} style={{ animationDelay: `${Math.min(i * 18, 700)}ms` }} title={c}>{c === 'leaver' ? '✕' : ''}</span>)}
    {cells.length > cap && <span className="more">+{cells.length - cap}</span>}
    <div className="legend"><i className="seat active" /> active <i className="seat ghost" /> ghost <i className="seat leaver">✕</i> leaver <i className="seat unused" /> unassigned</div>
  </div>;
}
