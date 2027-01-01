import { useEffect, useMemo, useRef, useState } from 'react';
import { AZURE_PRICES_URL, FRANKFURTER_URL, OPENROUTER_MODELS_URL, addOrUpdateEntry, anomalies, breakdown,
  budgetIcs, budgetStatus, convertTotalsPartial, exportCsv, exportReport, fmtMoney, futureCount, grossNet,
  hasSample, importText, localToday, makeBackup, mergeBackup, parseAzurePrices, parseBackup, parseFrankfurter,
  parseOpenRouterPrices, periodCompare, previewImport, projection, purgeSample, purgeSampleBudgets, real,
  reconcile, sampleBudget, sampleEntries, topMovers, totalsByCurrency, trend, unitCostChanges, untagged,
  validateBudget, type Budget, type CostEntry, type FxRates, type ImportPreset, type ImportPreview, type ListPrice } from './lib';

const KEY = 'costwatcher-v2';
interface State { entries: CostEntry[]; budgets: Budget[]; acked: string[]; fx: FxRates | null }
function load(): State {
  try {
    const d = JSON.parse(localStorage.getItem(KEY) ?? localStorage.getItem('costwatcher-v1') ?? 'null');
    if (d?.entries) return { entries: d.entries, budgets: d.budgets ?? [], acked: d.acked ?? [], fx: d.fx ?? null };
  } catch { /* fresh */ }
  return { entries: sampleEntries(), budgets: [sampleBudget()], acked: [], fx: null };
}
const download = (name: string, text: string, type = 'text/plain') => {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); URL.revokeObjectURL(a.href);
};
const PRESETS: { id: ImportPreset; label: string }[] = [
  { id: 'auto', label: 'Auto-detect' }, { id: 'generic', label: 'Generic CSV/JSON' },
  { id: 'aws-cur', label: 'AWS CUR' }, { id: 'cost-explorer', label: 'AWS Cost Explorer' },
  { id: 'azure', label: 'Azure cost export' }, { id: 'gcp', label: 'GCP billing export' },
  { id: 'focus', label: 'FOCUS' }, { id: 'openai', label: 'OpenAI usage/costs' }, { id: 'anthropic', label: 'Anthropic usage' },
];

export default function App() {
  const [state, setStateRaw] = useState<State>(load);
  const undoStack = useRef<State[]>([]);
  const [paste, setPaste] = useState('');
  const [msg, setMsg] = useState('');
  const [gran, setGran] = useState<'day' | 'week'>('day');
  const [editId, setEditId] = useState<string | null>(null);
  const [editBudgetId, setEditBudgetId] = useState<string | null>(null);
  const [preset, setPreset] = useState<ImportPreset>('auto');
  const [defaultProvider, setDefaultProvider] = useState('');
  const [defaultCurrency, setDefaultCurrency] = useState('USD');
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [period, setPeriod] = useState<7 | 30 | 'month'>(30);
  const [search, setSearch] = useState('');
  const [dim, setDim] = useState<'provider' | 'service' | 'owner' | 'tag'>('service');
  const [ratio, setRatio] = useState('2');
  const [minExcess, setMinExcess] = useState('1');
  const [invoice, setInvoice] = useState({ provider: '', currency: 'USD', total: '' });
  const [priceQuery, setPriceQuery] = useState('');
  const [listPrices, setListPrices] = useState<ListPrice[] | null>(null);
  const [priceNote, setPriceNote] = useState('');
  const [form, setForm] = useState({ date: localToday(), provider: '', service: '', quantity: '', unit: '', cost: '', currency: 'USD', owner: '', tag: '' });
  const [budgetForm, setBudgetForm] = useState({ provider: '', service: '', monthlyLimit: '', currency: 'USD', alertPct: '80' });
  const { entries, budgets, acked, fx } = state;
  const today = localToday();

  const setState = (next: State | ((s: State) => State), undoable = false) => {
    setStateRaw(s => {
      if (undoable) undoStack.current = [...undoStack.current.slice(-19), s];
      return typeof next === 'function' ? (next as (s: State) => State)(s) : next;
    });
  };
  useEffect(() => {
    try { localStorage.setItem(KEY, JSON.stringify(state)); }
    catch { setMsg('Storage full/unavailable — export a backup now; latest change may not persist.'); }
  }, [state]);

  const totals = useMemo(() => totalsByCurrency(entries, today), [entries, today]);
  const gn = useMemo(() => grossNet(entries, today), [entries, today]);
  const an = useMemo(() => anomalies(entries, Number(ratio) || 2, { today, minExcess: Number(minExcess) || 0 })
    .filter(a => !acked.includes(a.key)), [entries, ratio, minExcess, acked, today]);
  const mv = useMemo(() => topMovers(entries, today), [entries, today]);
  const uc = useMemo(() => unitCostChanges(entries), [entries]);
  const un = useMemo(() => untagged(entries, today), [entries, today]);
  const points = useMemo(() => trend(entries, gran, today).slice(-21), [entries, gran, today]);
  const maxPoint = Math.max(1, ...points.map(p => Math.abs(p.cost)));
  const sample = hasSample(entries);
  const converted = convertTotalsPartial(totals, fx?.rates ?? null, fx?.base ?? 'USD');
  const periodRange = period === 'month'
    ? { start: today.slice(0, 8) + '01', end: today }
    : { start: new Date(Date.parse(today) - (period - 1) * 864e5).toISOString().slice(0, 10), end: today };
  const pc = useMemo(() => periodCompare(entries, periodRange.start, periodRange.end), [entries, periodRange.start, periodRange.end]);
  const bd = useMemo(() => breakdown(entries, dim, today, search), [entries, dim, today, search]);
  const importOpts = { preset, defaultProvider: defaultProvider || undefined, defaultCurrency: defaultCurrency || undefined };

  const doPreview = (text: string, source: string) => {
    setPreview(previewImport(text, entries, source, importOpts));
    setPaste(text);
  };
  const confirmImport = () => {
    if (!preview) return;
    const r = importText(paste, entries, 'import', new Date(), importOpts);
    if (r.added > 0) setState(s => ({ ...s, entries: [...purgeSample(s.entries), ...r.entries],
      budgets: purgeSampleBudgets(s.budgets) }), true);
    setMsg(`Import (${r.preset}): ${r.added} added, ${r.duplicates} duplicates, ${r.aggregated} aggregated sub-rows, ${r.skipped} skipped ${JSON.stringify(r.skipReasons)}${r.secretFieldsDropped ? `, ${r.secretFieldsDropped} secret fields dropped` : ''}.${r.nearDuplicates.length ? ` Near-duplicates kept: ${r.nearDuplicates.slice(0, 3).join('; ')}` : ''}`);
    setPreview(null);
  };
  const submitEntry = () => {
    const entry: CostEntry = { id: editId ?? `manual-${Date.now()}`, date: form.date, provider: form.provider.trim(),
      service: form.service.trim(), quantity: form.quantity === '' ? null : Number(form.quantity), unit: form.unit,
      cost: form.cost === '' ? NaN : Number(form.cost), currency: form.currency.toUpperCase() || 'UNKNOWN',
      owner: form.owner, tag: form.tag, source: editId ? 'manual edit' : 'manual', checkedAt: new Date().toISOString() };
    const r = addOrUpdateEntry(entries, entry, editId);
    if (r.error) { setMsg(r.error); return; }
    setState(s => ({ ...s, entries: r.entries, budgets: editId ? s.budgets : purgeSampleBudgets(s.budgets) }), true);
    setEditId(null); setForm({ ...form, provider: '', service: '', cost: '', quantity: '' });
    setMsg(editId ? 'Entry updated.' : 'Entry added (sample cleared).');
  };
  const submitBudget = () => {
    const b: Budget = { id: editBudgetId ?? `b-${Date.now()}`, provider: budgetForm.provider.trim(),
      service: budgetForm.service.trim(), monthlyLimit: budgetForm.monthlyLimit === '' ? NaN : Number(budgetForm.monthlyLimit),
      currency: budgetForm.currency.toUpperCase(), alertPct: Number(budgetForm.alertPct) };
    const err = validateBudget(b); if (err) { setMsg(err); return; }
    setState(s => ({ ...s, budgets: editBudgetId
      ? s.budgets.map(x => x.id === editBudgetId ? b : x)
      : [...purgeSampleBudgets(s.budgets), b] }), true);
    setEditBudgetId(null); setMsg(editBudgetId ? 'Budget updated.' : 'Budget added (sample budget cleared).');
  };
  const fetchFx = async () => {
    try {
      const r = await fetch(FRANKFURTER_URL('USD'));
      if (!r.ok) throw new Error(String(r.status));
      const parsed = parseFrankfurter(await r.json(), 'USD');
      if (!parsed) throw new Error('bad payload');
      setState(s => ({ ...s, fx: parsed }));
      setMsg(`FX: Frankfurter v1 (ECB) base ${parsed.base}, rate date ${parsed.date}, checked ${new Date(parsed.checkedAt).toLocaleString()}.`);
    } catch { setMsg('FX fetch failed — conversion unknown, per-currency totals shown.'); }
  };
  const fetchPrices = async (kind: 'azure' | 'openrouter') => {
    try {
      const url = kind === 'azure' ? AZURE_PRICES_URL(priceQuery || 'Virtual Machines') : OPENROUTER_MODELS_URL;
      const r = await fetch(url); if (!r.ok) throw new Error(String(r.status));
      const parsed = kind === 'azure' ? parseAzurePrices(await r.json()) : parseOpenRouterPrices(await r.json(), priceQuery);
      if (!parsed) throw new Error('bad payload');
      setListPrices(parsed);
      setPriceNote(`${kind === 'azure' ? 'Azure Retail Prices' : 'OpenRouter'} list prices checked ${new Date().toLocaleString()} — list ≠ billed (discounts/credits differ).`);
    } catch { setListPrices(null); setPriceNote('List-price fetch failed — unknown, not zero.'); }
  };
  const undo = () => {
    const prev = undoStack.current.pop();
    if (prev) { setStateRaw(prev); setMsg('Undid last change.'); } else setMsg('Nothing to undo.');
  };
  const invoiceResult = invoice.provider && invoice.total !== ''
    ? reconcile(entries, { provider: invoice.provider, currency: invoice.currency, start: today.slice(0, 8) + '01',
        end: today, total: Number(invoice.total) }) : null;

  return <main>
    <header>
      <div className="tower" aria-hidden="true"><span className="beam left" /><span className="beam right" /><span className="lamp" /></div>
      <div><h1>CostWatcher</h1><p>API &amp; cloud spend watchtower — see the spike before the bill shocks. Zero AI calls, local-first.</p></div>
    </header>
    {sample && <div className="banner">SAMPLE data shown for layout only — excluded from every total, export and backup below. First real import or entry clears it (sample budget too).</div>}
    {futureCount(entries, today) > 0 && <div className="banner">{futureCount(entries, today)} future-dated entr(ies) excluded from totals.</div>}
    {msg && <div className="msg" role="status">{msg}</div>}
    <div className="row"><button onClick={undo}>Undo last change</button></div>

    <section className="cards">
      {gn.length === 0 && <article className="card"><h2>No real cost data yet</h2><p>Import a bill or add an entry. Empty reads as unknown, never zero.</p></article>}
      {gn.map(g => { const p = projection(entries, g.currency, today); return <article className="card" key={g.currency}>
        <h2>{g.currency} net {fmtMoney(g.net)}</h2>
        <p className="dim">gross {fmtMoney(g.gross)} · credits {fmtMoney(g.credits)}</p>
        <p>Month-to-date {fmtMoney(p.monthToDate)} · projected month-end <strong>{p.projected == null ? 'unknown' : fmtMoney(p.projected)}</strong></p>
        <p className="dim">{p.coveredDays} distinct days covered · {p.confidence} confidence
          {p.stale ? ' · stale data' : ''}{p.monthlyRow ? ' · monthly row' : ''}
          {p.excludedFromRunRate ? ` · ${fmtMoney(p.excludedFromRunRate)} one-off/credit excluded from run-rate` : ''}
          {p.futureDated ? ` · ${p.futureDated} future-dated excluded` : ''}</p>
      </article>; })}
      <article className="card"><h2>Converted ({fx?.base ?? 'USD'})</h2>
        <p>{converted.converted == null ? 'unknown — fetch FX or single-currency data needed' : fmtMoney(converted.converted)}
          {converted.unconverted.length ? ` + unconverted ${converted.unconverted.map(u => `${fmtMoney(u.amount)} ${u.currency}`).join(', ')} (unknown rate)` : ''}</p>
        <button onClick={fetchFx}>Fetch live FX (Frankfurter, no key)</button>
        {fx && <p className="dim">Rates: base {fx.base}, rate date {fx.date}, checked {new Date(fx.checkedAt).toLocaleString()}</p>}
      </article>
    </section>

    <section><h2>Period compare</h2>
      <div className="row">{([7, 30, 'month'] as const).map(p =>
        <button key={String(p)} onClick={() => setPeriod(p)} aria-pressed={period === p}>{p === 'month' ? 'This month' : `Last ${p}d`}</button>)}</div>
      {pc.length === 0 ? <p className="dim">No real data yet.</p> : <ul>{pc.map(c =>
        <li key={c.currency}>{c.currency}: {fmtMoney(c.previous)} → {fmtMoney(c.current)} ({c.pct == null ? 'unknown base' : `${fmtMoney(c.pct)}%`})</li>)}</ul>}
    </section>

    <section><h2>Spend trend <button onClick={() => setGran(gran === 'day' ? 'week' : 'day')}>{gran === 'day' ? 'weekly' : 'daily'}</button></h2>
      {points.length === 0 ? <p className="dim">No real data yet.</p> : <div className="bars">{points.map((p, i) =>
        <div className="bar" key={i} title={`${p.period} ${p.currency} ${fmtMoney(p.cost)}`}>
          <span className={p.cost < 0 ? 'neg' : ''} style={{ height: `${Math.max(4, (Math.abs(p.cost) / maxPoint) * 100)}%` }} /><label>{p.period.slice(5)}</label></div>)}</div>}
    </section>

    <section><h2>Breakdown</h2>
      <div className="row">
        <select value={dim} onChange={e => setDim(e.target.value as typeof dim)}>
          <option value="service">Service</option><option value="provider">Provider</option>
          <option value="owner">Owner</option><option value="tag">Tag</option></select>
        <input placeholder="Search breakdown…" value={search} onChange={e => setSearch(e.target.value)} />
      </div>
      {bd.length === 0 ? <p className="dim">No matching real data.</p> : <ul>{bd.slice(0, 15).map((b, i) =>
        <li key={i}><button onClick={() => setSearch(b.key.split(' / ').pop() ?? b.key)}>{b.key}</button> {fmtMoney(b.cost)} {b.currency} ({b.entries} entries)</li>)}</ul>}
    </section>

    <section className="grid">
      <article><h2>⚠ Anomalies</h2>
        <div className="row"><label>Ratio ≥ <input type="number" step="0.1" value={ratio} onChange={e => setRatio(e.target.value)} /></label>
        <label>Min excess <input type="number" value={minExcess} onChange={e => setMinExcess(e.target.value)} /></label></div>
        {an.length === 0 ? <p className="dim">None detected / all acknowledged (needs 5+ calendar days per service).</p> :
        <ul>{an.map(a => <li key={a.key}><strong>{a.date}</strong> {a.provider}/{a.service}: {fmtMoney(a.cost)} {a.currency} vs median {a.baselineMedian == null ? 'unknown' : fmtMoney(a.baselineMedian)}
          {a.kind === 'drop-to-zero' ? ' (drop to zero)' : a.ratio ? ` (${fmtMoney(a.ratio)}×)` : ' (new spend)'}
          {a.priceEffect != null && <span className="dim"> — price effect {fmtMoney(a.priceEffect)}, quantity effect {a.quantityEffect == null ? 'unknown' : fmtMoney(a.quantityEffect)}; {a.entryIds.length} linked row(s)</span>}
          <button onClick={() => setState(s => ({ ...s, acked: [...s.acked, a.key] }))}>acknowledge</button></li>)}</ul>}</article>
      <article><h2>Top movers 7d</h2>{mv.length === 0 ? <p className="dim">No real data yet.</p> :
        <ul>{mv.slice(0, 8).map((m, i) => <li key={i}>{m.provider}/{m.service}: {fmtMoney(m.prior7)} → {fmtMoney(m.last7)} {m.currency} ({m.pct == null ? 'new/unknown base' : `${fmtMoney(m.pct)}%`})</li>)}</ul>}</article>
      <article><h2>Unit-cost changes</h2>{uc.length === 0 ? <p className="dim">None above 20%.</p> :
        <ul>{uc.map((u, i) => <li key={i}>{u.provider}/{u.service} per {u.unit}: {u.earlyUnitCost} → {u.lateUnitCost} {u.currency} ({fmtMoney(u.pct)}%)</li>)}</ul>}</article>
      <article><h2>Untagged / unowned</h2>{un.length === 0 ? <p className="dim">No real data yet.</p> :
        <ul>{un.map(u => <li key={u.currency}>{u.currency}: {fmtMoney(u.untaggedCost)} of gross {fmtMoney(u.gross)} ({u.pct == null ? 'unknown' : `${fmtMoney(u.pct)}%`})</li>)}</ul>}</article>
    </section>

    <section><h2>Budgets</h2>
      <ul>{budgets.map(b => { const s = budgetStatus(entries, b, today); return <li key={b.id} className={`budget ${s.status}`}>
        <strong>{b.provider}{b.service ? ` / ${b.service}` : ''}{b.sample ? ' (SAMPLE)' : ''}</strong> {fmtMoney(s.spent)} / {fmtMoney(b.monthlyLimit)} {b.currency} ({s.pct == null ? 'unknown' : `${fmtMoney(s.pct)}%`}) — {s.status}{s.reason ? ` (${s.reason})` : ''}, projected {s.projected == null ? 'unknown' : fmtMoney(s.projected)}
        <span className="meter"><span style={{ width: `${Math.min(100, Math.max(0, s.pct ?? 0))}%` }} /></span>
        <button onClick={() => { setEditBudgetId(b.id); setBudgetForm({ provider: b.provider, service: b.service, monthlyLimit: String(b.monthlyLimit), currency: b.currency, alertPct: String(b.alertPct) }); }}>edit</button>
        <button onClick={() => { if (confirm(`Delete budget ${b.provider}?`)) setState(st => ({ ...st, budgets: st.budgets.filter(x => x.id !== b.id) }), true); }}>delete</button></li>; })}</ul>
      <div className="row">
        <input placeholder="Provider" value={budgetForm.provider} onChange={e => setBudgetForm({ ...budgetForm, provider: e.target.value })} />
        <input placeholder="Service (blank = all)" value={budgetForm.service} onChange={e => setBudgetForm({ ...budgetForm, service: e.target.value })} />
        <input placeholder="Monthly limit" type="number" value={budgetForm.monthlyLimit} onChange={e => setBudgetForm({ ...budgetForm, monthlyLimit: e.target.value })} />
        <input placeholder="Currency" value={budgetForm.currency} onChange={e => setBudgetForm({ ...budgetForm, currency: e.target.value })} />
        <input placeholder="Alert %" type="number" value={budgetForm.alertPct} onChange={e => setBudgetForm({ ...budgetForm, alertPct: e.target.value })} />
        <button onClick={submitBudget}>{editBudgetId ? 'Save budget' : 'Add budget'}</button>
        {editBudgetId && <button onClick={() => setEditBudgetId(null)}>Cancel</button>}
        <button onClick={() => download('costwatcher-budget-review.ics', budgetIcs(budgets, today), 'text/calendar')}>Budget review .ics</button>
      </div>
    </section>

    <section><h2>Reconcile vs invoice (this month)</h2><div className="row">
      <input placeholder="Provider" value={invoice.provider} onChange={e => setInvoice({ ...invoice, provider: e.target.value })} />
      <input placeholder="Currency" value={invoice.currency} onChange={e => setInvoice({ ...invoice, currency: e.target.value })} />
      <input placeholder="Invoice total" type="number" value={invoice.total} onChange={e => setInvoice({ ...invoice, total: e.target.value })} />
      {invoiceResult && <span>computed {fmtMoney(invoiceResult.computed)} vs invoice {fmtMoney(invoiceResult.invoiceTotal)} — diff {fmtMoney(invoiceResult.diff)} ({invoiceResult.status})</span>}
    </div></section>

    <section><h2>Live list-price check</h2>
      <p className="dim">List price ≠ billed price. Failure reads unknown.</p>
      <div className="row">
        <input placeholder="Azure service / OpenRouter model search" value={priceQuery} onChange={e => setPriceQuery(e.target.value)} />
        <button onClick={() => fetchPrices('azure')}>Azure Retail Prices</button>
        <button onClick={() => fetchPrices('openrouter')}>OpenRouter models</button>
      </div>
      {priceNote && <p className="dim">{priceNote}</p>}
      {listPrices && <ul>{listPrices.map((p, i) => <li key={i}>{p.name}: {p.price} {p.currency} / {p.unit} <span className="dim">({p.source})</span></li>)}</ul>}
    </section>

    <section><h2>Import bill / API usage</h2>
      <p className="dim">CSV or JSON with preview first. Hourly/per-resource rows aggregate; same bill twice never double-counts.</p>
      <div className="row">
        <select value={preset} onChange={e => setPreset(e.target.value as ImportPreset)}>
          {PRESETS.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}</select>
        <input placeholder="Default provider (if file has none)" value={defaultProvider} onChange={e => setDefaultProvider(e.target.value)} />
        <input placeholder="Default currency" value={defaultCurrency} onChange={e => setDefaultCurrency(e.target.value)} />
      </div>
      <textarea rows={5} placeholder="Paste CSV/JSON here…" value={paste} onChange={e => { setPaste(e.target.value); setPreview(null); }} />
      <div className="row">
        <button onClick={() => doPreview(paste, 'paste')}>Preview import</button>
        <label className="file">Preview file<input type="file" accept=".csv,.json,.txt" onChange={async e => { const f = e.target.files?.[0]; if (f) doPreview(await f.text(), f.name); }} /></label>
      </div>
      {preview && <div className="preview">
        <p>Preset <strong>{preview.preset}</strong> · {preview.added} to add · {preview.duplicates} duplicates · {preview.aggregated} aggregated · {preview.skipped} skipped {JSON.stringify(preview.skipReasons)}</p>
        <p className="dim">Column mapping: {Object.entries(preview.mapping).map(([k, v]) => `${k}←${v}`).join(', ') || 'none recognised'}</p>
        {preview.nearDuplicates.length > 0 && <p className="dim">Near-duplicates (kept both): {preview.nearDuplicates.slice(0, 3).join('; ')}</p>}
        <ul>{preview.entries.slice(0, 5).map(e => <li key={e.id}>{e.date} {e.provider}/{e.service} {fmtMoney(e.cost)} {e.currency}{e.estimate ? ' (ESTIMATE)' : ''}</li>)}</ul>
        <div className="row"><button onClick={confirmImport}>Confirm import</button>
        <button onClick={() => setPreview(null)}>Cancel</button></div>
      </div>}
    </section>

    <section><h2>{editId ? 'Edit entry' : 'Add entry'}</h2><div className="row">
      <input type="date" value={form.date} onChange={e => setForm({ ...form, date: e.target.value })} />
      <input placeholder="Provider" value={form.provider} onChange={e => setForm({ ...form, provider: e.target.value })} />
      <input placeholder="Service / model" value={form.service} onChange={e => setForm({ ...form, service: e.target.value })} />
      <input placeholder="Quantity" type="number" value={form.quantity} onChange={e => setForm({ ...form, quantity: e.target.value })} />
      <input placeholder="Unit" value={form.unit} onChange={e => setForm({ ...form, unit: e.target.value })} />
      <input placeholder="Cost" type="number" step="any" value={form.cost} onChange={e => setForm({ ...form, cost: e.target.value })} />
      <input placeholder="Currency" value={form.currency} onChange={e => setForm({ ...form, currency: e.target.value })} />
      <input placeholder="Owner" value={form.owner} onChange={e => setForm({ ...form, owner: e.target.value })} />
      <input placeholder="Tag" value={form.tag} onChange={e => setForm({ ...form, tag: e.target.value })} />
      <button onClick={submitEntry}>{editId ? 'Save edit' : 'Add'}</button>
      {editId && <button onClick={() => setEditId(null)}>Cancel</button>}
    </div></section>

    <section><h2>Entries ({real(entries).length} real{sample ? `, ${entries.length - real(entries).length} SAMPLE` : ''})</h2>
      <div className="tableWrap"><table><thead><tr><th>Date</th><th>Provider</th><th>Service</th><th>Qty</th><th>Cost</th><th>Owner/tag</th><th>Source</th><th /></tr></thead>
      <tbody>{[...entries].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 100).map(e => <tr key={e.id} className={e.sample ? 'sampleRow' : ''}>
        <td>{e.date}</td><td>{e.provider}{e.sample ? ' (SAMPLE)' : ''}</td><td>{e.service}{e.estimate ? ' (ESTIMATE)' : ''}</td>
        <td>{e.quantity ?? 'unknown'} {e.unit}</td><td>{fmtMoney(e.cost)} {e.currency}</td>
        <td>{e.owner || '—'}/{e.tag || '—'}</td><td className="dim">{e.source ?? ''}</td>
        <td>{!e.sample && <button onClick={() => { setEditId(e.id); setForm({ date: e.date, provider: e.provider, service: e.service, quantity: e.quantity == null ? '' : String(e.quantity), unit: e.unit, cost: String(e.cost), currency: e.currency, owner: e.owner, tag: e.tag }); }}>edit</button>}
        <button onClick={() => { if (confirm(`Delete ${e.date} ${e.provider}/${e.service} entry?`)) setState(s => ({ ...s, entries: s.entries.filter(x => x.id !== e.id) }), true); }}>delete</button></td></tr>)}</tbody></table></div>
    </section>

    <section className="row">
      <button onClick={() => download('costwatcher-report.md', exportReport(entries, budgets, today))}>Export report .md</button>
      <button onClick={() => download('costwatcher-entries.csv', exportCsv(entries), 'text/csv')}>Export CSV (real only)</button>
      <button onClick={() => download('costwatcher-backup.json', makeBackup(entries, budgets), 'application/json')}>Backup JSON</button>
      <label className="file">Restore (replace)<input type="file" accept=".json" onChange={async e => { const f = e.target.files?.[0]; if (!f) return;
        const back = parseBackup(await f.text()); if (!back) { setMsg('Not a CostWatcher backup.'); return; }
        if (!confirm(`Replace current data with backup (${back.entries.length} entries)? Undo available after.`)) return;
        setState(s => ({ ...s, entries: back.entries, budgets: back.budgets }), true);
        setMsg(`Restored ${back.entries.length} entries, ${back.budgets.length} budgets.`); }} /></label>
      <label className="file">Restore (merge)<input type="file" accept=".json" onChange={async e => { const f = e.target.files?.[0]; if (!f) return;
        const back = parseBackup(await f.text()); if (!back) { setMsg('Not a CostWatcher backup.'); return; }
        const merged = mergeBackup(entries, budgets, back);
        setState(s => ({ ...s, entries: merged.entries, budgets: merged.budgets }), true);
        setMsg(`Merged +${merged.addedEntries} entries, +${merged.addedBudgets} budgets (duplicates skipped).`); }} /></label>
      <button onClick={() => { if (confirm('Reload SAMPLE data? Real entries will be replaced (undo available).')) setState(s => ({ ...s, entries: sampleEntries(), budgets: [sampleBudget()] }), true); }}>Reload SAMPLE</button>
      <button onClick={() => { if (confirm('Clear ALL entries and budgets? Undo available after.')) setState(s => ({ ...s, entries: [], budgets: [], acked: [] }), true); }}>Clear all</button>
    </section>
    <footer>Local-first · zero AI calls · no keys stored · FX/list-price fetches only when you tap, failure = unknown.</footer>
  </main>;
}
