import { useEffect, useMemo, useRef, useState } from 'react';
import { LocalNotifications } from '@capacitor/local-notifications';
import { Capacitor } from '@capacitor/core';
import * as L from './lib';

interface State { subs: L.Sub[]; assigns: L.Assign[]; savings: L.Saving[]; leavers: L.Leaver[]; threshold: number; home: L.Currency; fx: { rates: Record<string, number>; date: string; fetched: string; source?: string; checkedAt?: string } | null; manualRate: string; manualCurrency: L.Currency | '' }
const KEY = 'seatwarden-v1';
const blank: State = { subs: [], assigns: [], savings: [], leavers: [], threshold: 60, home: 'INR', fx: null, manualRate: '', manualCurrency: '' };
function load(): State {
  try {
    const parsed = L.parseBackup(localStorage.getItem(KEY) || '{}');
    if (!parsed) return blank;
    const s: State = { ...blank, ...parsed };
    // Legacy manual override was not tied to a currency: bind it to the home
    // currency it was entered under, never carry it to a different one.
    if (s.manualRate && !s.manualCurrency) s.manualCurrency = s.home;
    return s;
  } catch { return blank; }
}
const samples = () => L.makeSamples(L.todayISO());

export default function App() {
  const [st, setSt] = useState<State>(() => { const s = load(); if (location.hash === '#samples' && s.subs.length === 0) { const sm = samples(); return { ...s, subs: sm.subs, assigns: sm.assigns }; } return s; }); // no hardcoded FX: sample totals stay per-currency until live rates fetch
  const [tab, setTab] = useState<'box' | 'reclaim' | 'import' | 'vault'>('box');
  const [msg, setMsg] = useState('');
  const [preview, setPreview] = useState<{ kind: string; items: any[]; warnings: string[]; dupes: number; preset?: string } | null>(null);
  const [leaverText, setLeaverText] = useState('');
  const [assignForm, setAssignForm] = useState<any>(null);
  const [form, setForm] = useState<any>(null);
  const [fxMsg, setFxMsg] = useState('');
  useEffect(() => { localStorage.setItem(KEY, JSON.stringify(st)); }, [st]);
  const today = L.todayISO();
  const rates = useMemo(() => {
    const r = { ...(st.fx?.rates || {}) };
    const m = parseFloat(st.manualRate);
    // Override applies only to the currency it was entered for.
    if (m > 0 && Number.isFinite(m) && st.home !== 'USD' && st.manualCurrency === st.home) r[st.home] = m;
    return r;
  }, [st.fx, st.manualRate, st.manualCurrency, st.home]);
  const manualActive = parseFloat(st.manualRate) > 0 && st.manualCurrency === st.home && st.home !== 'USD';
  const homeMinor = (minor: number, cur: L.Currency) => L.convertMinor(minor, cur, st.home, rates);
  const recons = useMemo(() => st.subs.map(s => L.reconcile(s, st.assigns, st.threshold, today)), [st, today]);
  const dupCats = L.duplicateCategories(st.subs);
  const realRecons = recons.filter(r => !r.sub.sample);
  const totalsRecons = realRecons.length ? realRecons : recons; // sample-only totals are labelled SAMPLE below
  const totalsAreSample = realRecons.length === 0 && recons.length > 0;
  const perCurrency = useMemo(() => L.totalsByCurrency(totalsRecons), [recons, st.home]); // eslint-disable-line
  const converted = useMemo(() => L.convertedTotals(totalsRecons, st.home, rates), [recons, rates, st.home]); // eslint-disable-line
  const totals = { spend: converted?.spendMinor ?? 0, waste: converted?.wasteMinor ?? 0, unknownFx: converted ? 0 : totalsRecons.length };
  const reclaimRows = useMemo(() => recons.flatMap(r => [
    ...r.leavers.map(a => ({ r, a, why: 'Left the company' })),
    ...r.ghost.map(a => ({ r, a, why: `Inactive since ${a.lastActive} (${L.daysBetween(a.lastActive, today)}d)` })),
  // Sorted by THIS seat's yearly value, not the tool's total waste.
  ]).sort((x, y) => (homeMinor(L.monthlyPerSeat(y.r.sub), y.r.sub.currency) ?? -1) - (homeMinor(L.monthlyPerSeat(x.r.sub), x.r.sub.currency) ?? -1)), [recons, rates]);

  async function fetchFx() {
    setFxMsg('Fetching live rates…');
    try {
      // Primary: Frankfurter v2 (v1 is deprecated). Fallback: v1. A payload
      // that fails validation never overwrites a good cache.
      let fx: L.FxPayload | null = null, source = 'Frankfurter v2';
      try {
        const res = await fetch('https://api.frankfurter.dev/v2/rates?base=USD&quotes=INR,EUR,GBP');
        if (res.ok) fx = L.parseFxV2(await res.json());
      } catch { /* fall through to v1 */ }
      if (!fx) {
        source = 'Frankfurter v1 (fallback)';
        const res = await fetch('https://api.frankfurter.dev/v1/latest?base=USD&symbols=INR,EUR,GBP');
        if (!res.ok) throw new Error('HTTP ' + res.status);
        fx = L.parseFxV1(await res.json());
      }
      if (!fx) throw new Error('unexpected FX response');
      const loaded = fx;
      setSt(s => ({ ...s, fx: { rates: loaded.rates, date: loaded.date, fetched: today, source, checkedAt: new Date().toISOString() } }));
      setFxMsg(`Live rates loaded — source ${source}, rate date ${loaded.date}, checked at ${new Date().toLocaleString()} (reference rates).`);
    } catch (e: any) {
      setFxMsg(st.fx ? `Offline — using cached rates dated ${st.fx.date}${L.isFxStale(st.fx.date, today) ? ' (stale)' : ''}.` : 'Could not fetch rates and none cached. Set a manual USD rate in Vault, or reconnect.');
    }
  }
  useEffect(() => { if (!st.fx || st.fx.fetched !== today) fetchFx(); /* once on open */ }, []); // eslint-disable-line

  function reclaim(r: L.Recon, a: L.Assign) {
    const monthly = homeMinor(L.monthlyPerSeat(r.sub), r.sub.currency);
    if (monthly === null) { setMsg(`No ${r.sub.currency}→${st.home} rate yet, so the saving can't be priced honestly. Refresh FX in Vault (or set a manual rate), then reclaim.`); return; }
    setSt(s => ({ ...s, assigns: s.assigns.map(x => x.id === a.id ? { ...x, reclaimed: today } : x),
      savings: [...s.savings, { id: L.uid(), tool: r.sub.tool, person: a.person, seats: 1, monthlyMinorHome: monthly, date: today, evidence: 'Marked reclaimed in SeatWarden', ...(a.sample || r.sub.sample ? { sample: true } : {}) }] }));
    setMsg(`Reclaimed ${a.person}'s ${r.sub.tool} seat — ${L.fmtMoney(monthly * 12, st.home)}/year added to savings ledger. Now actually remove it at the vendor before renewal.`);
  }
  function cutUnused(r: L.Recon) {
    const per = homeMinor(L.monthlyPerSeat(r.sub), r.sub.currency);
    if (per === null) { setMsg(`No ${r.sub.currency}→${st.home} rate yet, so the saving can't be priced honestly. Refresh FX in Vault (or set a manual rate), then cut.`); return; }
    if (!confirm(`Cut ${r.unused} unassigned ${r.sub.tool} seats? SeatWarden records the saving; you still reduce the seat count at the vendor.`)) return;
    const monthly = per * r.unused;
    setSt(s => ({ ...s, subs: s.subs.map(x => x.id === r.sub.id ? { ...x, seatsBought: x.seatsBought - r.unused } : x),
      savings: [...s.savings, { id: L.uid(), tool: r.sub.tool, person: `${r.unused} unassigned seats cut`, seats: r.unused, monthlyMinorHome: monthly, date: today, evidence: 'Seat count reduced in SeatWarden', ...(r.sub.sample ? { sample: true } : {}) }] }));
    setMsg(`Cut ${r.unused} unassigned ${r.sub.tool} seats — ${L.fmtMoney(monthly * 12, st.home)}/year. Confirm the reduction with the vendor before ${r.noticeBy || 'renewal'}.`);
  }
  function onFile(kind: 'subs' | 'assigns', f: File) {
    f.text().then(t => {
      const r = kind === 'subs' ? L.importSubs(t, st.subs) : L.importAssigns(t, st.assigns);
      setPreview({ kind, items: r.items, warnings: r.warnings, dupes: r.dupes, preset: (r as any).preset ? L.PRESET_LABEL[(r as any).preset as L.Preset] : undefined });
    });
  }
  function applyPreview() {
    if (!preview) return;
    // Re-dedupe against CURRENT state: the preview may be stale if data
    // changed (samples loaded, another import) while it sat open.
    let fresh: any[] = [], skipped = preview.dupes;
    if (preview.kind === 'subs') {
      const seen = new Set(st.subs.filter(x => !x.sample).map(x => L.norm(x.tool)));
      fresh = preview.items.filter((x: L.Sub) => !seen.has(L.norm(x.tool)));
    } else {
      const live = st.assigns.filter(a => !a.reclaimed && !a.sample);
      const eKeys = new Set(live.filter(a => a.email).map(a => L.norm(a.tool) + '|' + L.norm(a.email)));
      const pKeys = new Set(live.map(a => L.norm(a.tool) + '|' + L.norm(a.person)));
      fresh = preview.items.filter((x: L.Assign) =>
        !(x.email && eKeys.has(L.norm(x.tool) + '|' + L.norm(x.email))) && !pKeys.has(L.norm(x.tool) + '|' + L.norm(x.person)));
    }
    skipped += preview.items.length - fresh.length;
    if (fresh.length) {
      // First real import auto-clears SAMPLE so it never mixes into totals.
      setSt(s => preview.kind === 'subs'
        ? { ...s, subs: [...L.purgeSamples(s.subs), ...fresh], assigns: L.purgeSamples(s.assigns), savings: L.purgeSamples(s.savings) }
        : { ...s, subs: L.purgeSamples(s.subs), assigns: [...L.purgeSamples(s.assigns), ...fresh], savings: L.purgeSamples(s.savings) });
    }
    setMsg(`Imported ${fresh.length} ${preview.kind === 'subs' ? 'subscriptions' : 'assignments'}${preview.preset ? ` (${preview.preset})` : ''} (${skipped} duplicates skipped)${fresh.length && L.hasSamples(st.subs, st.assigns) ? ' — samples cleared' : ''}.`);
    setPreview(null); setTab('box');
  }
  function importLeavers(text: string) {
    const r = L.parseLeavers(text, st.leavers);
    if (r.items.length) setSt(s => ({ ...s, subs: L.purgeSamples(s.subs), assigns: L.purgeSamples(s.assigns),
      savings: L.purgeSamples(s.savings), leavers: [...s.leavers, ...r.items] }));
    const matches = L.matchLeavers(st.assigns.filter(a => !a.sample), [...st.leavers, ...r.items], st.subs.filter(x => !x.sample), today);
    setMsg(`HR leavers: ${r.items.length} added (${r.dupes} duplicates skipped). ${matches.length} seat(s) held by leavers — see Reclaim.${r.warnings.length ? ' ' + r.warnings.join(' ') : ''}`);
    if (r.items.length) setTab('reclaim');
  }
  function download(name: string, text: string, type = 'text/csv') {
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click();
  }
  function exportReport() {
    const lines = [['Tool','Sample','Category','Seats bought','Assigned','Active','Ghost','Leaver','Unknown (not waste)','Unused','Over-assigned','Reclaimable','Monthly waste (own currency)','Currency',`Monthly waste (${st.home})`,'FX source','FX rate date','FX checked at','Renewal','Notice by'].join(',')];
    for (const r of recons) { const hw = homeMinor(r.monthlyWasteMinor, r.sub.currency);
      lines.push([r.sub.tool, r.sub.sample ? 'SAMPLE' : '', r.sub.category, r.sub.seatsBought, r.assigned, r.activeUsers, r.ghost.length, r.leavers.length, r.unknown.length, r.unused, r.overAssigned, r.reclaimable, (r.monthlyWasteMinor / 100).toFixed(2), r.sub.currency, hw === null ? 'FX unknown' : (hw / 100).toFixed(2), manualActive ? 'manual override' : (st.fx?.source || (st.fx ? 'Frankfurter' : 'none')), manualActive ? '' : (st.fx?.date || ''), manualActive ? '' : (st.fx?.checkedAt || ''), r.sub.renewalDate, r.noticeBy].map(L.csvCell).join(',')); }
    download('seatwarden-report.csv', lines.join('\n'));
  }
  function exportIcs() {
    if (!recons.some(r => L.isValidISODate(r.sub.renewalDate))) { setMsg('No subscription has a valid renewal date yet — nothing to put in a calendar.'); return; }
    download('seatwarden-renewals.ics', L.buildRenewalIcs(recons), 'text/calendar');
    setMsg('Renewal .ics downloaded — import it into your calendar; each event alarms on its notice deadline.');
  }
  async function alerts() {
    const soon = recons.filter(r => r.renewalIn >= 0 && r.renewalIn <= 45);
    if (!soon.length) { setMsg('No renewals in the next 45 days.'); return; }
    const body = soon.map(r => `${r.sub.tool} renews in ${r.renewalIn}d — cut ${r.reclaimable} seats by ${r.noticeBy}`).join('\n');
    if (Capacitor.isNativePlatform()) {
      await LocalNotifications.requestPermissions();
      await LocalNotifications.schedule({ notifications: soon.map((r, i) => ({ id: 700000 + (Date.now() % 100000) + i, title: `SeatWarden: ${r.sub.tool} renewal`, body: `Renews in ${r.renewalIn} days. Notice deadline ${r.noticeBy}. ${r.reclaimable} reclaimable seats.`, schedule: { at: new Date(Date.now() + 60000) } })) });
      setMsg('Renewal alerts scheduled on this device.');
    } else if ('Notification' in window) { await Notification.requestPermission(); new Notification('SeatWarden renewals', { body }); setMsg(body); }
    else setMsg(body);
  }
  const unknownRows = recons.flatMap(r => r.unknown.map(a => ({ r, a })));
  const leaverMatches = useMemo(() => L.matchLeavers(st.assigns, st.leavers, st.subs, today), [st.assigns, st.leavers, st.subs, today]);
  const realized = L.realizedTotal(st.savings);

  return <div className="app">
    <header>
      <div className="brand"><span className="seat-ico">▣</span><div><h1>SEATWARDEN</h1><p>Which seats does nobody use — and what do they cost?</p></div></div>
      <nav>
        {(['box','reclaim','import','vault'] as const).map(t => <button key={t} aria-pressed={tab === t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{t === 'box' ? 'Box Office' : t === 'reclaim' ? `Reclaim (${reclaimRows.length})` : t === 'import' ? 'Import' : 'Vault'}</button>)}
        <button className="gold" onClick={() => setForm({ tool: '', vendor: '', category: '', seatsBought: 10, price: '15', cycle: 'monthly', currency: 'USD', renewalDate: '', noticeDays: 30, owner: '' })}>+ Subscription</button>
      </nav>
    </header>
    {msg && <div className="msg" role="status" onClick={() => setMsg('')}>{msg}</div>}
    <section className="totals">
      {converted ? <>
        <div><b>{L.fmtMoney(totals.spend, st.home)}/mo</b><span>Total seat spend{totalsAreSample ? ' — SAMPLE' : ''}</span></div>
        <div className="waste"><b>{L.fmtMoney(totals.waste, st.home)}/mo</b><span>Wasted on unused seats{totalsAreSample ? ' — SAMPLE' : ''}</span></div>
        <div><b>{L.fmtMoney(totals.waste * 12, st.home)}/yr</b><span>Reclaimable per year{totalsAreSample ? ' — SAMPLE' : ''}</span></div>
      </> : <>
        <div><b>{perCurrency.length ? perCurrency.map(t => `${L.fmtMoney(t.spendMinor, t.currency)}/mo`).join(' + ') : '—'}</b><span>Total seat spend per currency{totalsAreSample ? ' — SAMPLE' : ''} · FX unknown, no converted total</span></div>
        <div className="waste"><b>{perCurrency.length ? perCurrency.map(t => `${L.fmtMoney(t.wasteMinor, t.currency)}/mo`).join(' + ') : '—'}</b><span>Wasted per currency{totalsAreSample ? ' — SAMPLE' : ''} · FX unknown</span></div>
        <div><b>{perCurrency.length ? perCurrency.map(t => `${L.fmtMoney(t.wasteMinor * 12, t.currency)}/yr`).join(' + ') : '—'}</b><span>Reclaimable per year, per currency · FX unknown</span></div>
      </>}
      <div className="saved"><b>{L.fmtMoney(realized, st.home)}/yr</b><span>Realized savings ledger</span></div>
    </section>
    <p className="fxline">{manualActive
      ? <>Manual rate override: 1 USD = {rates[st.home]} {st.home} (set in Vault — totals use this, not live FX).</>
      : st.fx ? <>Rates: 1 USD = {st.home === 'USD' ? '1 USD' : `${(rates[st.home] || 0).toFixed(2)} ${st.home}`} · source {st.fx.source || 'Frankfurter'} · rate date {st.fx.date} ({L.fxAgeDays(st.fx.date, today)}d old){st.fx.checkedAt ? ` · checked at ${new Date(st.fx.checkedAt).toLocaleString()}` : ''}{L.isFxStale(st.fx.date, today) ? ' · STALE — refresh in Vault' : ''} · reference rates, not a transaction rate</>
      : 'FX unknown — no live rates fetched yet, so totals stay per-currency (refresh in Vault). No hardcoded rates are used.'}
      {!converted && totalsRecons.length > 0 && <> · Converted {st.home} total withheld until every currency has a real rate.</>}
      {' '}Annual prices normalized to monthly (rounded to the nearest paise/cent per seat). Every figure comes from your data — no industry averages.</p>
    {fxMsg && tab !== 'vault' && <p className="fxline" role="status">{fxMsg}</p>}

    {tab === 'box' && <>
      {st.subs.length === 0 && <div className="empty"><h2>The house is dark — let's find your wasted seats.</h2>
        <ol className="steps">
          <li><b>1. What you're billed for</b> — a CSV of tools, seats bought, price per seat and renewal date (or add one subscription by hand).</li>
          <li><b>2. Who actually uses it</b> — a CSV of people per tool with last-login date and active/left status.</li>
          <li><b>3. The reclaim list</b> — SeatWarden prices every unused, ghost and leaver seat and tells you the notice deadline to cut by.</li>
        </ol>
        <p>Nothing leaves this device and no login is needed. Not sure yet? Load the labelled samples — fictional people, dates relative to today — and clear them any time.</p>
        <div className="row center">
          <button className="gold" onClick={() => { const s = samples(); setSt(x => ({ ...x, subs: s.subs, assigns: s.assigns })); setMsg('Samples loaded: 5 fictional subscriptions. Notice the duplicate Chat category, Zoom\'s passed notice deadline, and Notion renewing soon. Clear them from the banner when you import your own data.'); }}>Load labelled samples</button>
          <button onClick={() => setTab('import')}>Import my CSVs</button>
        </div></div>}
      {st.subs.some(x => x.sample) && <div className="samplebar" role="note">
        <span><b>Samples on stage:</b> fictional people and prices, dates relative to the day you loaded them — not your data.</span>
        <button onClick={() => { if (confirm('Clear all sample subscriptions and people? Your own data stays.')) setSt(x => ({ ...x, subs: L.purgeSamples(x.subs), assigns: L.purgeSamples(x.assigns), savings: L.purgeSamples(x.savings), leavers: L.purgeSamples(x.leavers) })); }}>Clear samples</button>
        <button onClick={() => setTab('import')}>Import my data</button></div>}
      {Object.entries(dupCats).map(([c, tools]) => <div key={c} className="dup">Duplicate category “{c}”: {tools.join(' + ')} — paying for two tools that do the same job?</div>)}
      <div className="grid">{recons.map(r => <article key={r.sub.id} className="card">
        <div className="cardhead"><div><h3>{r.sub.tool}{r.sub.sample && <em> SAMPLE</em>}</h3><span>{r.sub.category || 'uncategorized'} · {r.sub.vendor}</span></div>
          <div className="wastebox"><b>{L.fmtMoney(homeMinor(r.monthlyWasteMinor, r.sub.currency) ?? r.monthlyWasteMinor, homeMinor(r.monthlyWasteMinor, r.sub.currency) === null ? r.sub.currency : st.home)}/mo</b><span>wasted</span></div></div>
        <SeatMap r={r} />
        <ul className="facts">
          <li>{r.sub.seatsBought} bought · {r.activeUsers} active · {r.ghost.length} ghost · {r.leavers.length} leaver · {r.unknown.length} unknown (no last-active evidence — not counted as waste) · {r.unused} unassigned</li>
          {r.overAssigned > 0 && <li className="bad">{r.assigned} people assigned to {r.sub.seatsBought} bought seats — {r.overAssigned} over. Waste is capped at what you actually pay; check for duplicate rows or a bigger plan.</li>}
          <li>{L.fmtMoney(r.sub.pricePerSeatMinor, r.sub.currency)}/seat/{r.sub.cycle === 'annual' ? 'yr' : 'mo'}{r.sub.cycle === 'annual' ? ` (= ${L.fmtMoney(L.monthlyPerSeat(r.sub), r.sub.currency)}/mo)` : ''}</li>
          {r.sub.renewalDate && <li className={r.noticePassed ? 'bad' : r.renewalIn <= 45 ? 'warn' : ''}>Renews {r.sub.renewalDate} ({r.renewalIn}d) · notice by {r.noticeBy}{r.noticePassed ? ' — PASSED' : ''}</li>}
          {r.reclaimable > 0 && <li className="act">Cut {r.reclaimable} seats before {r.noticeBy || 'renewal'} → save {(() => { const hw = homeMinor(r.monthlyWasteMinor, r.sub.currency); return hw === null ? `${L.fmtMoney(r.monthlyWasteMinor * 12, r.sub.currency)}/yr (no FX rate yet)` : `${L.fmtMoney(hw * 12, st.home)}/yr`; })()}</li>}
        </ul>
        <div className="row">
          {r.unused > 0 && <button onClick={() => cutUnused(r)}>Cut {r.unused} unassigned</button>}
          <button onClick={() => setTab('reclaim')}>Reclaim people</button>
          <button onClick={() => setForm({ id: r.sub.id, tool: r.sub.tool, vendor: r.sub.vendor, category: r.sub.category, seatsBought: r.sub.seatsBought, price: (r.sub.pricePerSeatMinor / 100).toString(), cycle: r.sub.cycle, currency: r.sub.currency, renewalDate: r.sub.renewalDate, noticeDays: r.sub.noticeDays, owner: r.sub.owner })}>Edit</button>
          <button className="ghostbtn" onClick={() => { if (confirm(`Remove ${r.sub.tool} and its ${r.assigned} assignments? Savings ledger entries stay.`)) setSt(s => ({ ...s, subs: s.subs.filter(x => x.id !== r.sub.id), assigns: s.assigns.filter(x => L.norm(x.tool) !== L.norm(r.sub.tool)) })); }}>Remove</button>
        </div>
      </article>)}</div>
      {st.subs.length > 0 && <div className="row"><button onClick={alerts}>Renewal alerts</button><button onClick={exportIcs}>Renewal .ics</button><button onClick={exportReport}>Export finance CSV</button><button onClick={() => window.print()}>Print report</button></div>}
    </>}

    {tab === 'reclaim' && <section className="panel"><h2>Reclaim list — sorted by money</h2>
      <p>Ghost = known inactivity over {st.threshold} days. No last-active evidence = unknown (listed separately, never priced as waste). SeatWarden prices the waste; you remove the seat at the vendor, then mark it here.</p>
      {reclaimRows.length === 0 && <p>No ghost or leaver seats. Empty chairs: none. 🎭</p>}
      {reclaimRows.map(({ r, a, why }) => <div key={a.id} className="reclaimrow">
        <div><b>{a.person}</b> — {r.sub.tool}<span>{why}{a.email ? ` · ${a.email}` : ''}</span></div>
        <div className="money">{(() => { const v = homeMinor(L.monthlyPerSeat(r.sub), r.sub.currency); return v === null ? `${L.fmtMoney(L.monthlyPerSeat(r.sub) * 12, r.sub.currency)}/yr · no FX` : `${L.fmtMoney(v * 12, st.home)}/yr`; })()}</div>
        <button onClick={() => setAssignForm({ ...a })}>Edit</button>
        <button className="gold" onClick={() => reclaim(r, a)}>Mark reclaimed</button></div>)}
      {leaverMatches.length > 0 && <><h3>HR leaver cross-match — {leaverMatches.length} seat(s) held by leavers</h3>
        {leaverMatches.map(m => { const r = recons.find(x => L.norm(x.sub.tool) === L.norm(m.tool)); return <div key={m.assign.id} className="reclaimrow">
          <div><b>{m.assign.person}</b> — {m.tool}<span>{m.upcoming ? `Leaving ${m.leaver.leaveDate} (upcoming)` : `Left ${m.leaver.leaveDate || '(date unknown)'}`}{m.assign.email ? ` · ${m.assign.email}` : ''}</span></div>
          <div className="money">{m.monthlyMinor === null || !m.currency ? 'no billed row — money unknown' : `${L.fmtMoney(m.monthlyMinor * 12, m.currency)}/yr`}</div>
          {r && <button className="gold" onClick={() => reclaim(r, m.assign)}>Mark reclaimed</button>}</div>; })}
        <p className="hint">Matched by exact email or exact name against your HR leaver list. Active employees not on that list are never flagged.</p></>}
      {unknownRows.length > 0 && <><h3>Unknown — {unknownRows.length} seat(s) with no last-active evidence</h3>
        <p className="hint">Not ghost, not waste, not in any total. Add a last-active date/status (Edit) or re-import a fresher export to classify them.</p>
        {unknownRows.map(({ r, a }) => <div key={a.id} className="reclaimrow">
          <div><b>{a.person}</b> — {r.sub.tool}<span>{a.lastActive ? `Last-active "${a.lastActive}" is not usable evidence` : 'No last-active date'} · status {a.status}{a.source ? ` · ${a.source}` : ''}{a.email ? ` · ${a.email}` : ''}</span></div>
          <button onClick={() => setAssignForm({ ...a })}>Edit</button></div>)}</>}
      {st.savings.length > 0 && <><h3>Savings ledger — {L.fmtMoney(realized, st.home)}/yr realized</h3>
        {st.savings.map(s => <div key={s.id} className="reclaimrow"><div><b>{s.tool}</b> — {s.person}<span>{s.date} · {s.evidence}</span></div><div className="money">{L.fmtMoney(s.monthlyMinorHome * 12, st.home)}/yr</div></div>)}</>}
    </section>}

    {tab === 'import' && <section className="panel"><h2>Import — preview before anything applies</h2>
      <p><b>1. Billed CSV</b> columns: tool, seats, price per seat, cycle, currency, renewal date, category, vendor, owner.</p>
      <input type="file" accept=".csv,text/csv" onChange={e => e.target.files?.[0] && onFile('subs', e.target.files[0])} />
      <p><b>2. Users CSV</b> columns: tool, person, email, last login, status (active/left), role. Dates day-first (DD/MM/YYYY) or ISO. <b>Presets auto-detected:</b> Google Workspace user export, Microsoft 365 user/license export, Okta app assignment/user export — drop the vendor file here as-is (people + last activity if present, else unknown; no price in those exports, so keep the billed row for money).</p>
      <input type="file" accept=".csv,text/csv" onChange={e => e.target.files?.[0] && onFile('assigns', e.target.files[0])} />
      <p><b>3. HR leaver list</b> — paste one leaver per line (email and/or name, optional leave date) or upload a CSV (email, name, leave date). Seats still held by leavers get flagged with money in Reclaim; active employees are never flagged.</p>
      <textarea value={leaverText} onChange={e => setLeaverText(e.target.value)} rows={4} placeholder={'asha@company.com, 2026-12-01\nRohan Patel'} style={{ display: 'block', width: 'min(560px,100%)', padding: 10, borderRadius: 8, border: '1px solid var(--gold)', background: '#1d0a22', color: 'var(--cream)', fontFamily: 'inherit' }} />
      <div className="row"><button className="gold" onClick={() => leaverText.trim() && importLeavers(leaverText)}>Cross-match leavers</button>
      <label className="filebtn">Leaver CSV<input type="file" accept=".csv,text/csv" hidden onChange={e => e.target.files?.[0]?.text().then(importLeavers)} /></label>
      {st.leavers.length > 0 && <button className="ghostbtn" onClick={() => { if (confirm(`Clear ${st.leavers.length} HR leaver record(s)?`)) setSt(s => ({ ...s, leavers: [] })); }}>Clear leaver list ({st.leavers.length})</button>}</div>
      <p className="hint">Example billed row: <code>Slack,50,15,monthly,USD,2027-01-15,Chat</code> · Example user row: <code>Slack,Asha,asha@co.com,2026-12-20,active</code></p>
      {preview && <div className="preview"><h3>Preview{preview.preset ? ` — ${preview.preset}` : ''}: {preview.items.length} new, {preview.dupes} duplicates skipped</h3>
        {preview.warnings.map((w, i) => <p key={i} className="warn">⚠ {w}</p>)}
        {preview.kind === 'assigns' && (() => { const known = new Set(st.subs.map(x => L.norm(x.tool)));
          const orphans = [...new Set(preview.items.map((x: L.Assign) => x.tool).filter(t => !known.has(L.norm(t))))];
          return orphans.length ? <p className="warn">⚠ No subscription yet for: {orphans.join(', ')} — these people won't appear on a seat map until that billed row exists (check spelling matches the billed CSV exactly).</p> : null; })()}
        <pre>{preview.items.slice(0, 8).map((x: any) => preview.kind === 'subs' ? `${x.tool} — ${x.seatsBought} seats × ${L.fmtMoney(x.pricePerSeatMinor, x.currency)}/${x.cycle}` : `${x.tool} — ${x.person} (${x.status}, last ${x.lastActive || 'unknown'})`).join('\n')}{preview.items.length > 8 ? `\n…and ${preview.items.length - 8} more` : ''}</pre>
        <div className="row"><button className="gold" onClick={applyPreview}>Apply import</button><button onClick={() => setPreview(null)}>Discard</button></div></div>}
    </section>}

    {tab === 'vault' && <section className="panel"><h2>Vault & settings</h2>
      <label>Home currency <select value={st.home} onChange={e => setSt(s => ({ ...s, home: e.target.value as L.Currency, manualRate: '', manualCurrency: '' }))}>{(['INR','USD','EUR','GBP'] as const).map(c => <option key={c}>{c}</option>)}</select></label>
      <label>Ghost threshold <select value={st.threshold} onChange={e => setSt(s => ({ ...s, threshold: +e.target.value }))}>{[30, 60, 90].map(d => <option key={d} value={d}>{d} days inactive</option>)}</select></label>
      <div className="row"><button onClick={fetchFx}>Refresh live FX rates</button></div>
      {fxMsg && <p>{fxMsg}</p>}
      {st.home === 'USD'
        ? <p className="hint">Home currency is USD, the FX base — no manual override needed; other currencies convert from live rates.</p>
        : <label>Manual USD→{st.home} rate override (blank = live; cleared when home currency changes) <input inputMode="decimal" value={st.manualCurrency === st.home ? st.manualRate : ''} onChange={e => setSt(s => ({ ...s, manualRate: e.target.value, manualCurrency: s.home }))} placeholder={st.fx?.rates[st.home]?.toString() || ''} /></label>}
      <div className="row">
        <button onClick={() => download('seatwarden-backup.json', L.serializeBackup(st), 'application/json')}>JSON backup</button>
        <label className="filebtn">Restore<input type="file" accept=".json" hidden onChange={e => e.target.files?.[0]?.text().then(t => { const j = L.parseBackup(t); if (!j) { setMsg('Restore failed: not a SeatWarden backup.'); return; } setSt({ ...blank, ...j }); setMsg(`Restored ${j.subs.length} subscriptions, ${j.assigns.length} assignments, ${j.leavers.length} leavers.`); })} /></label>
        <button onClick={exportReport}>Finance CSV</button><button onClick={exportIcs}>Renewal .ics</button>
        <button className="ghostbtn" onClick={() => { if (confirm('Clear samples?')) setSt(s => ({ ...s, subs: L.purgeSamples(s.subs), assigns: L.purgeSamples(s.assigns), savings: L.purgeSamples(s.savings), leavers: L.purgeSamples(s.leavers) })); }}>Clear samples</button>
        <button className="ghostbtn" onClick={() => { if (confirm('Erase everything on this device?')) setSt(blank); }}>Erase all</button>
      </div>
      <p className="hint">Privacy: everything stays on this device. Only FX rate requests leave it (no data sent). SeatWarden finds and prices waste — it does not connect to vendors or cancel anything. Savings are realized only when you actually cut the seat.</p>
    </section>}

    {form && <div className="modal"><div className="sheet"><h2>{form.id ? 'Edit subscription' : 'Add subscription'}</h2>
      {(['tool','vendor','category','owner'] as const).map(k => <label key={k}>{k}<input value={form[k]} onChange={e => setForm({ ...form, [k]: e.target.value })} /></label>)}
      <label>Seats bought<input type="number" value={form.seatsBought} onChange={e => setForm({ ...form, seatsBought: +e.target.value })} /></label>
      <label>Price per seat<input value={form.price} onChange={e => setForm({ ...form, price: e.target.value })} /></label>
      <label>Cycle<select value={form.cycle} onChange={e => setForm({ ...form, cycle: e.target.value })}><option>monthly</option><option>annual</option></select></label>
      <label>Currency<select value={form.currency} onChange={e => setForm({ ...form, currency: e.target.value })}>{(['USD','INR','EUR','GBP'] as const).map(c => <option key={c}>{c}</option>)}</select></label>
      <label>Renewal date<input type="date" value={form.renewalDate} onChange={e => setForm({ ...form, renewalDate: e.target.value })} /></label>
      <label>Notice days<input type="number" value={form.noticeDays} onChange={e => setForm({ ...form, noticeDays: +e.target.value })} /></label>
      <div className="row"><button className="gold" onClick={() => {
        const price = L.parseMoneyMinor(String(form.price || ''));
        if (!form.tool.trim()) { setMsg('Tool name required.'); return; }
        if (st.subs.some(x => x.id !== form.id && L.norm(x.tool) === L.norm(form.tool))) { setMsg(`"${form.tool.trim()}" already exists — one row per tool (give a second plan a distinct name).`); return; }
        if (!Number.isInteger(form.seatsBought) || form.seatsBought < 0) { setMsg('Seats bought must be a whole number, 0 or more.'); return; }
        if (price === null) { setMsg('Price per seat must be a non-negative amount like 15 or 15.50.'); return; }
        if (!Number.isInteger(form.noticeDays) || form.noticeDays < 0) { setMsg('Notice days must be a whole number, 0 or more.'); return; }
        if (form.id) {
          const old = st.subs.find(x => x.id === form.id);
          setSt(s => ({ ...s,
            subs: s.subs.map(x => x.id === form.id ? { ...x, tool: form.tool.trim(), vendor: form.vendor, category: form.category, seatsBought: form.seatsBought, pricePerSeatMinor: price, cycle: form.cycle, currency: form.currency, renewalDate: form.renewalDate, noticeDays: form.noticeDays, owner: form.owner } : x),
            assigns: old && L.norm(old.tool) !== L.norm(form.tool) ? s.assigns.map(a => L.norm(a.tool) === L.norm(old.tool) ? { ...a, tool: form.tool.trim() } : a) : s.assigns }));
          setMsg(`Saved ${form.tool.trim()}.`);
        } else {
          // First real add auto-clears SAMPLE.
          setSt(s => ({ ...s, subs: [...L.purgeSamples(s.subs), { id: L.uid(), tool: form.tool.trim(), vendor: form.vendor, category: form.category, seatsBought: form.seatsBought, pricePerSeatMinor: price, cycle: form.cycle, currency: form.currency, renewalDate: form.renewalDate, noticeDays: form.noticeDays, owner: form.owner, notes: '' }],
            assigns: L.purgeSamples(s.assigns), savings: L.purgeSamples(s.savings) }));
        }
        setForm(null);
      }}>Save</button><button onClick={() => setForm(null)}>Cancel</button></div>
    </div></div>}
    {assignForm && <div className="modal"><div className="sheet"><h2>Edit seat — {assignForm.tool}</h2>
      <label>Person<input value={assignForm.person} onChange={e => setAssignForm({ ...assignForm, person: e.target.value })} /></label>
      <label>Email<input value={assignForm.email} onChange={e => setAssignForm({ ...assignForm, email: e.target.value })} /></label>
      <label>Last active<input type="date" value={L.isValidISODate(assignForm.lastActive) ? assignForm.lastActive : ''} onChange={e => setAssignForm({ ...assignForm, lastActive: e.target.value })} /></label>
      <label>Status<select value={assignForm.status} onChange={e => setAssignForm({ ...assignForm, status: e.target.value })}><option value="active">active</option><option value="left">left</option><option value="unknown">unknown</option></select></label>
      <div className="row"><button className="gold" onClick={() => {
        if (!assignForm.person.trim()) { setMsg('Person name required.'); return; }
        setSt(s => ({ ...s, assigns: s.assigns.map(a => a.id === assignForm.id ? { ...a, person: assignForm.person.trim(), email: assignForm.email.trim(), lastActive: assignForm.lastActive, status: assignForm.status } : a) }));
        setAssignForm(null); setMsg('Seat updated.');
      }}>Save</button><button onClick={() => setAssignForm(null)}>Cancel</button></div>
    </div></div>}
    <footer>SeatWarden v0.3.0 · App #007 · local-first, no login · waste priced from your data only</footer>
  </div>;
}
function SeatMap({ r }: { r: L.Recon }) {
  // Cap high enough that ghost/leaver/unassigned seats are actually visible
  // on a 50-seat tool (a 30 cap showed only active seats + "+20").
  const cap = 60;
  const cells: string[] = [
    ...Array(r.activeUsers).fill('active'), ...Array(r.ghost.length).fill('ghost'),
    ...Array(r.leavers.length).fill('leaver'), ...Array(r.unknown.length).fill('unknown'),
    ...Array(r.unused).fill('unused')];
  const shown = cells.slice(0, cap);
  return <div className={`seatmap${cells.length > 30 ? ' dense' : ''}`} aria-label={`${r.activeUsers} active, ${r.ghost.length} ghost, ${r.leavers.length} leaver, ${r.unknown.length} unknown, ${r.unused} unassigned seats`}>
    {shown.map((c, i) => <span key={i} className={`seat ${c}`} style={{ animationDelay: `${Math.min(i * 10, 450)}ms` }} title={c}>{c === 'leaver' ? '✕' : c === 'unknown' ? '?' : ''}</span>)}
    {cells.length > cap && <span className="more">+{cells.length - cap}</span>}
    <div className="legend"><i className="seat active" /> active <i className="seat ghost" /> ghost <i className="seat leaver">✕</i> leaver <i className="seat unknown">?</i> unknown <i className="seat unused" /> unassigned</div>
  </div>;
}
