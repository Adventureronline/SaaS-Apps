import { useEffect, useMemo, useState } from 'react';
import { anomalies, budgetIcs, budgetStatus, convertTotals, exportCsv, exportReport, hasSample, importText, makeBackup, parseBackup, projection, purgeSample, real, sampleEntries, topMovers, totalsByCurrency, trend, unitCostChanges, untagged, type Budget, type CostEntry } from './lib';

const KEY = 'costwatcher-v1';
const today = () => new Date().toISOString().slice(0, 10);
function load(): { entries: CostEntry[]; budgets: Budget[] } {
  try { const d = JSON.parse(localStorage.getItem(KEY) ?? 'null'); if (d?.entries) return d; } catch { /* fresh */ }
  return { entries: sampleEntries(), budgets: [{ id: 'sample-budget', provider: 'AWS', service: '', monthlyLimit: 500, currency: 'USD', alertPct: 80 }] };
}
const download = (name: string, text: string, type = 'text/plain') => {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); URL.revokeObjectURL(a.href);
};

export default function App() {
  const [state, setState] = useState(load);
  const [paste, setPaste] = useState('');
  const [msg, setMsg] = useState('');
  const [gran, setGran] = useState<'day' | 'week'>('day');
  const [rates, setRates] = useState<Record<string, number> | null>(null);
  const [fxNote, setFxNote] = useState('');
  const [editId, setEditId] = useState<string | null>(null);
  const [form, setForm] = useState({ date: today(), provider: '', service: '', quantity: '', unit: '', cost: '', currency: 'USD', owner: '', tag: '' });
  const [budgetForm, setBudgetForm] = useState({ provider: '', service: '', monthlyLimit: '', currency: 'USD', alertPct: '80' });
  const { entries, budgets } = state;
  useEffect(() => { localStorage.setItem(KEY, JSON.stringify(state)); }, [state]);

  const totals = useMemo(() => totalsByCurrency(entries), [entries]);
  const an = useMemo(() => anomalies(entries), [entries]);
  const mv = useMemo(() => topMovers(entries, today()), [entries]);
  const uc = useMemo(() => unitCostChanges(entries), [entries]);
  const un = useMemo(() => untagged(entries), [entries]);
  const points = useMemo(() => trend(entries, gran).slice(-21), [entries, gran]);
  const maxPoint = Math.max(1, ...points.map(p => p.cost));
  const sample = hasSample(entries);
  const converted = convertTotals(totals, rates, 'USD');

  const doImport = (text: string, source: string) => {
    const r = importText(text, entries, source);
    if (r.added > 0) setState(s => ({ ...s, entries: [...purgeSample(s.entries), ...r.entries] }));
    setMsg(`Import: ${r.added} added, ${r.duplicates} duplicates skipped, ${r.skipped} bad rows${r.secretFieldsDropped ? `, ${r.secretFieldsDropped} secret fields dropped` : ''}.`);
  };
  const submitEntry = () => {
    const cost = Number(form.cost);
    if (!form.provider || !form.service || !Number.isFinite(cost)) { setMsg('Provider, service and numeric cost required.'); return; }
    const entry: CostEntry = { id: editId ?? `manual-${Date.now()}`, date: form.date, provider: form.provider, service: form.service,
      quantity: form.quantity === '' ? null : Number(form.quantity), unit: form.unit, cost, currency: form.currency.toUpperCase() || 'UNKNOWN',
      owner: form.owner, tag: form.tag, source: editId ? 'manual edit' : 'manual', checkedAt: new Date().toISOString() };
    setState(s => ({ ...s, entries: editId ? s.entries.map(e => e.id === editId ? entry : e) : [...purgeSample(s.entries), entry] }));
    setEditId(null); setForm({ ...form, provider: '', service: '', cost: '', quantity: '' });
    setMsg(editId ? 'Entry updated.' : 'Entry added (sample cleared).');
  };
  const fetchFx = async () => {
    try {
      const r = await fetch('https://api.frankfurter.app/latest?from=USD');
      if (!r.ok) throw new Error(String(r.status));
      const d = await r.json();
      setRates(d.rates ?? null); setFxNote(`FX: Frankfurter (ECB) ${d.date ?? ''}, checked ${new Date().toLocaleString()}`);
    } catch { setRates(null); setFxNote('FX fetch failed — conversion unknown, per-currency totals shown.'); }
  };

  return <main>
    <header>
      <div className="tower" aria-hidden="true"><span className="beam left" /><span className="beam right" /><span className="lamp" /></div>
      <div><h1>CostWatcher</h1><p>API &amp; cloud spend watchtower — see the spike before the bill shocks. Zero AI calls, local-first.</p></div>
    </header>
    {sample && <div className="banner">SAMPLE data shown for layout only — excluded from every total below. First real import or entry clears it.</div>}
    {msg && <div className="msg" role="status">{msg}</div>}

    <section className="cards">
      {Object.keys(totals).length === 0 && <article className="card"><h2>No real cost data yet</h2><p>Import a bill or add an entry. Empty reads as unknown, never zero.</p></article>}
      {Object.entries(totals).map(([cur, total]) => { const p = projection(entries, cur, today()); return <article className="card" key={cur}>
        <h2>{cur} total {total.toLocaleString()}</h2>
        <p>Month-to-date {p.monthToDate.toLocaleString()} · projected month-end <strong>{p.projected?.toLocaleString() ?? 'unknown'}</strong></p>
        <p className="dim">{p.coveredDays}/{p.daysInMonth} days covered · {p.confidence} confidence{p.futureDated ? ` · ${p.futureDated} future-dated excluded` : ''}</p>
      </article>; })}
      <article className="card"><h2>Converted (USD)</h2>
        <p>{converted == null ? 'unknown — fetch FX or single-currency data needed' : converted.toLocaleString()}</p>
        <button onClick={fetchFx}>Fetch live FX (Frankfurter, no key)</button>{fxNote && <p className="dim">{fxNote}</p>}
      </article>
    </section>

    <section><h2>Spend trend <button onClick={() => setGran(gran === 'day' ? 'week' : 'day')}>{gran === 'day' ? 'weekly' : 'daily'}</button></h2>
      {points.length === 0 ? <p className="dim">No real data yet.</p> : <div className="bars">{points.map((p, i) =>
        <div className="bar" key={i} title={`${p.period} ${p.currency} ${p.cost}`}><span style={{ height: `${Math.max(4, (p.cost / maxPoint) * 100)}%` }} /><label>{p.period.slice(5)}</label></div>)}</div>}
    </section>

    <section className="grid">
      <article><h2>⚠ Anomalies</h2>{an.length === 0 ? <p className="dim">None detected (needs 5+ prior days per service).</p> :
        <ul>{an.map((a, i) => <li key={i}><strong>{a.date}</strong> {a.provider}/{a.service}: {a.cost} {a.currency} vs median {a.baselineMedian ?? 'unknown'}{a.ratio ? ` (${a.ratio}×)` : ' (new spend)'}</li>)}</ul>}</article>
      <article><h2>Top movers 7d</h2>{mv.length === 0 ? <p className="dim">No real data yet.</p> :
        <ul>{mv.slice(0, 8).map((m, i) => <li key={i}>{m.provider}/{m.service}: {m.prior7} → {m.last7} {m.currency} ({m.pct == null ? 'new' : `${m.pct}%`})</li>)}</ul>}</article>
      <article><h2>Unit-cost changes</h2>{uc.length === 0 ? <p className="dim">None above 20%.</p> :
        <ul>{uc.map((u, i) => <li key={i}>{u.provider}/{u.service} per {u.unit}: {u.earlyUnitCost} → {u.lateUnitCost} {u.currency} ({u.pct}%)</li>)}</ul>}</article>
      <article><h2>Untagged / unowned</h2>{un.length === 0 ? <p className="dim">No real data yet.</p> :
        <ul>{un.map(u => <li key={u.currency}>{u.currency}: {u.untaggedCost} of {u.total} ({u.pct ?? 'unknown'}%)</li>)}</ul>}</article>
    </section>

    <section><h2>Budgets</h2>
      <ul>{budgets.map(b => { const s = budgetStatus(entries, b, today()); return <li key={b.id} className={`budget ${s.status}`}>
        <strong>{b.provider}{b.service ? ` / ${b.service}` : ''}</strong> {s.spent} / {b.monthlyLimit} {b.currency} ({s.pct ?? 'unknown'}%) — {s.status}, projected {s.projected ?? 'unknown'}
        <span className="meter"><span style={{ width: `${Math.min(100, s.pct ?? 0)}%` }} /></span>
        <button onClick={() => setState(st => ({ ...st, budgets: st.budgets.filter(x => x.id !== b.id) }))}>delete</button></li>; })}</ul>
      <div className="row">
        <input placeholder="Provider" value={budgetForm.provider} onChange={e => setBudgetForm({ ...budgetForm, provider: e.target.value })} />
        <input placeholder="Service (blank = all)" value={budgetForm.service} onChange={e => setBudgetForm({ ...budgetForm, service: e.target.value })} />
        <input placeholder="Monthly limit" type="number" value={budgetForm.monthlyLimit} onChange={e => setBudgetForm({ ...budgetForm, monthlyLimit: e.target.value })} />
        <input placeholder="Currency" value={budgetForm.currency} onChange={e => setBudgetForm({ ...budgetForm, currency: e.target.value })} />
        <input placeholder="Alert %" type="number" value={budgetForm.alertPct} onChange={e => setBudgetForm({ ...budgetForm, alertPct: e.target.value })} />
        <button onClick={() => { if (!budgetForm.provider || !(Number(budgetForm.monthlyLimit) > 0)) { setMsg('Budget needs provider + positive limit.'); return; }
          setState(s => ({ ...s, budgets: [...s.budgets.filter(b => b.id !== 'sample-budget'), { id: `b-${Date.now()}`, provider: budgetForm.provider, service: budgetForm.service, monthlyLimit: Number(budgetForm.monthlyLimit), currency: budgetForm.currency.toUpperCase(), alertPct: Number(budgetForm.alertPct) || 80 }] })); }}>Add budget</button>
        <button onClick={() => download('costwatcher-budget-review.ics', budgetIcs(budgets, today()), 'text/calendar')}>Budget review .ics</button>
      </div>
    </section>

    <section><h2>Import bill / API usage</h2>
      <p className="dim">CSV or JSON — AWS/Azure/GCP/FOCUS columns and API-provider usage aliases recognised. Same bill twice never double-counts.</p>
      <textarea rows={5} placeholder="Paste CSV/JSON here…" value={paste} onChange={e => setPaste(e.target.value)} />
      <div className="row"><button onClick={() => doImport(paste, 'paste')}>Import pasted</button>
        <label className="file">Import file<input type="file" accept=".csv,.json,.txt" onChange={async e => { const f = e.target.files?.[0]; if (f) doImport(await f.text(), f.name); }} /></label></div>
    </section>

    <section><h2>{editId ? 'Edit entry' : 'Add entry'}</h2><div className="row">
      <input type="date" value={form.date} onChange={e => setForm({ ...form, date: e.target.value })} />
      <input placeholder="Provider" value={form.provider} onChange={e => setForm({ ...form, provider: e.target.value })} />
      <input placeholder="Service / model" value={form.service} onChange={e => setForm({ ...form, service: e.target.value })} />
      <input placeholder="Quantity" type="number" value={form.quantity} onChange={e => setForm({ ...form, quantity: e.target.value })} />
      <input placeholder="Unit" value={form.unit} onChange={e => setForm({ ...form, unit: e.target.value })} />
      <input placeholder="Cost" type="number" value={form.cost} onChange={e => setForm({ ...form, cost: e.target.value })} />
      <input placeholder="Currency" value={form.currency} onChange={e => setForm({ ...form, currency: e.target.value })} />
      <input placeholder="Owner" value={form.owner} onChange={e => setForm({ ...form, owner: e.target.value })} />
      <input placeholder="Tag" value={form.tag} onChange={e => setForm({ ...form, tag: e.target.value })} />
      <button onClick={submitEntry}>{editId ? 'Save edit' : 'Add'}</button>
      {editId && <button onClick={() => setEditId(null)}>Cancel</button>}
    </div></section>

    <section><h2>Entries ({real(entries).length} real{sample ? `, ${entries.length - real(entries).length} SAMPLE` : ''})</h2>
      <div className="tableWrap"><table><thead><tr><th>Date</th><th>Provider</th><th>Service</th><th>Qty</th><th>Cost</th><th>Owner/tag</th><th>Source</th><th /></tr></thead>
      <tbody>{[...entries].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 100).map(e => <tr key={e.id} className={e.sample ? 'sampleRow' : ''}>
        <td>{e.date}</td><td>{e.provider}{e.sample ? ' (SAMPLE)' : ''}</td><td>{e.service}</td><td>{e.quantity ?? 'unknown'} {e.unit}</td>
        <td>{e.cost} {e.currency}</td><td>{e.owner || '—'}/{e.tag || '—'}</td><td className="dim">{e.source ?? ''}</td>
        <td><button onClick={() => { setEditId(e.id); setForm({ date: e.date, provider: e.provider, service: e.service, quantity: e.quantity == null ? '' : String(e.quantity), unit: e.unit, cost: String(e.cost), currency: e.currency, owner: e.owner, tag: e.tag }); }}>edit</button>
        <button onClick={() => setState(s => ({ ...s, entries: s.entries.filter(x => x.id !== e.id) }))}>delete</button></td></tr>)}</tbody></table></div>
    </section>

    <section className="row">
      <button onClick={() => download('costwatcher-report.md', exportReport(entries, budgets, today()))}>Export report .md</button>
      <button onClick={() => download('costwatcher-entries.csv', exportCsv(entries), 'text/csv')}>Export CSV</button>
      <button onClick={() => download('costwatcher-backup.json', makeBackup(entries, budgets), 'application/json')}>Backup JSON</button>
      <label className="file">Restore backup<input type="file" accept=".json" onChange={async e => { const f = e.target.files?.[0]; if (!f) return;
        const back = parseBackup(await f.text()); if (!back) { setMsg('Not a CostWatcher backup.'); return; }
        setState(back); setMsg(`Restored ${back.entries.length} entries, ${back.budgets.length} budgets.`); }} /></label>
      <button onClick={() => setState({ entries: sampleEntries(), budgets })}>Reload SAMPLE</button>
      <button onClick={() => setState({ entries: [], budgets: [] })}>Clear all</button>
    </section>
    <footer>Local-first · zero AI calls · no keys stored · FX via Frankfurter (ECB) on demand, failure = unknown conversion.</footer>
  </main>;
}
