import { useMemo, useRef, useState } from 'react';
import {
  APP_VERSION, AZURE_PRICE_SOURCE, AzurePrice, FX_QUOTES, Finding, Row, Rates,
  STORAGE_KEYS, SavingsAction, actionsToCSV, addRow, analyze,
  buildAzurePriceUrl, createActionFromFinding, makeBackup, makeSample,
  mergeImport, migrateStorage, parseAzurePrices, parseBackup,
  parseCSVWithReport, parseFxV1, parseFxV2, rightsizingSaving,
  sanitizeActions, sanitizeRates, savingsTotals, toCSV, updateAction, updateRow,
} from './lib';

const HOME_CURRENCIES = ['USD', 'INR', 'EUR', 'GBP', 'JPY'];
// Frankfurter/ECB reference snapshot (2026-12-24), replaced by live fetch.
// Always labelled SAMPLE until a live fetch succeeds — never silent.
const SAMPLE_RATES: Rates = { USD: 1, EUR: 0.93502, GBP: 0.78278, INR: 92.89, JPY: 161.95 };
const SAMPLE_FX_LABEL = 'SAMPLE rates (2026-12-24 snapshot, not live)';

function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch { return fallback; }
}
function store(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* in-memory only */ }
}

/** Initial rows: migrated user data wins; an all-sample (or missing) bill is
 *  regenerated relative to today so the demo months never go stale. */
function initialRows(): Row[] {
  migrateStorage(localStorage);
  const saved = load<Row[] | null>(STORAGE_KEYS.rows, null);
  if (Array.isArray(saved) && saved.length && !saved.every(r => r.sample)) {
    return saved.filter(r => !r.sample); // never mix sample into a real bill
  }
  if (Array.isArray(saved) && saved.length === 0 && load(STORAGE_KEYS.onboarded, false)) return [];
  return makeSample();
}

const money = (n: number, c: string) => {
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency: c, maximumFractionDigits: 0 }).format(n);
  } catch { return `${c} ${Math.round(n).toLocaleString()}`; }
};

const EMPTY_FORM = {
  date: new Date().toISOString().slice(0, 10), provider: 'AWS', service: '', resource: '',
  amount: '', currency: 'USD', team: '', product: '', env: '', utilization: '',
};

export default function App() {
  const [rows, setRows] = useState<Row[]>(initialRows);
  const [actions, setActions] = useState<SavingsAction[]>(() => sanitizeActions(load(STORAGE_KEYS.actions, [])));
  const [home, setHome] = useState<string>(() => {
    const h = load(STORAGE_KEYS.home, 'USD');
    return HOME_CURRENCIES.includes(h) ? h : 'USD';
  });
  const [rates, setRates] = useState<Rates>(() => sanitizeRates(load(STORAGE_KEYS.rates, SAMPLE_RATES)));
  const [fxDate, setFxDate] = useState<string>(() => load(STORAGE_KEYS.fxDate, SAMPLE_FX_LABEL));
  const [fxSource, setFxSource] = useState<string>(() => load(STORAGE_KEYS.fxSource, 'sample snapshot'));
  const [onboarded, setOnboarded] = useState<boolean>(() => load(STORAGE_KEYS.onboarded, false));
  const [tab, setTab] = useState('Sky');
  const [msg, setMsg] = useState('');
  const [filter, setFilter] = useState('');
  const [fxBusy, setFxBusy] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [azureSku, setAzureSku] = useState('Standard_D2s_v3');
  const [azureRegion, setAzureRegion] = useState('eastus');
  const [azureCurrency, setAzureCurrency] = useState('USD');
  const [azureCurrent, setAzureCurrent] = useState('');
  const [azurePrices, setAzurePrices] = useState<AzurePrice[]>([]);
  const [azureBusy, setAzureBusy] = useState(false);
  const [azureNote, setAzureNote] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const backupFile = useRef<HTMLInputElement>(null);

  const save = (r: Row[]) => { setRows(r); store(STORAGE_KEYS.rows, r); };
  const saveActions = (a: SavingsAction[]) => { setActions(a); store(STORAGE_KEYS.actions, a); };
  const finishOnboarding = () => { setOnboarded(true); store(STORAGE_KEYS.onboarded, true); };
  const a = useMemo(() => analyze(rows, home, rates), [rows, home, rates]);
  const totals = useMemo(() => savingsTotals(actions), [actions]);
  const isSample = rows.length > 0 && rows.every(r => r.sample);
  const hasSample = rows.some(r => r.sample);

  const fx = async () => {
    setFxBusy(true);
    try {
      // Primary: Frankfurter v2 (v1 is deprecated and lags by ECB business
      // days). Fallback: v1. A payload that fails validation never
      // overwrites a good cache; failure keeps the old label visible.
      let payload = null as ReturnType<typeof parseFxV2>;
      let source = 'Frankfurter v2';
      try {
        const r = await fetch(`https://api.frankfurter.dev/v2/rates?base=USD&quotes=${FX_QUOTES.join(',')}`);
        if (r.ok) payload = parseFxV2(await r.json());
      } catch { /* fall through to v1 */ }
      if (!payload) {
        source = 'Frankfurter v1 (fallback)';
        const r = await fetch('https://api.frankfurter.dev/v1/latest?base=USD');
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        payload = parseFxV1(await r.json());
      }
      if (!payload) throw new Error('bad FX payload');
      const nr = { ...rates, ...payload.rates }; // merge: never lose a cached currency
      setRates(nr); setFxDate(payload.date); setFxSource(source);
      store(STORAGE_KEYS.rates, nr); store(STORAGE_KEYS.fxDate, payload.date);
      store(STORAGE_KEYS.fxSource, source);
      setMsg(`Live FX updated — ${source}, oldest rate date ${payload.date}, checked ${new Date().toLocaleString()}`);
    } catch {
      setMsg(`FX fetch failed — rate freshness unknown; keeping rates labelled “${fxDate}” (${fxSource})`);
    } finally { setFxBusy(false); }
  };

  const imp = (f: File) => f.text().then(t => {
    const report = parseCSVWithReport(t);
    if (!report.rows.length) {
      setMsg('No bill rows parsed — need a header row like date,provider,service,resource,cost,currency,team,product,env');
      return;
    }
    const merged = mergeImport(rows, report.rows);
    save(merged.rows);
    finishOnboarding();
    const notes = [
      merged.clearedSample ? 'sample bill cleared' : '',
      report.duplicates + merged.duplicates ? `${report.duplicates + merged.duplicates} duplicate line(s) dropped (re-import does not double totals)` : '',
      report.skipped ? `${report.skipped} invalid row(s) skipped (bad amount/date)` : '',
      merged.droppedSample ? `${merged.droppedSample} sample-labelled row(s) not merged into your real bill` : '',
    ].filter(Boolean).join(' · ');
    setMsg(`Imported ${merged.added} new bill rows${notes ? ' · ' + notes : ''}`);
    setTab('Sky');
  }).catch(() => setMsg('Could not read that file — try a plain .csv export'));

  const restoreBackup = (f: File) => f.text().then(t => {
    const data = parseBackup(t);
    if (!data) { setMsg('That is not a CloudBill backup JSON — nothing changed'); return; }
    save(data.rows);
    saveActions(data.actions);
    setHome(data.home); store(STORAGE_KEYS.home, data.home);
    finishOnboarding();
    const notes = [
      data.droppedSample ? `${data.droppedSample} sample row(s) dropped (real bill present)` : '',
      data.skipped ? `${data.skipped} invalid row(s) skipped` : '',
      data.fx ? `backup FX provenance: ${data.fx.source} ${data.fx.date}` : '',
    ].filter(Boolean).join(' · ');
    setMsg(`Backup restored: ${data.rows.length} rows, ${data.actions.length} savings actions${notes ? ' · ' + notes : ''}`);
    setTab('Sky');
  }).catch(() => setMsg('Could not read that backup file'));

  const startBlank = () => {
    save([]);
    finishOnboarding();
    setTab('Data');
    setMsg('Blank slate — import your first cloud bill CSV below');
  };
  const restoreSample = () => {
    save(makeSample());
    finishOnboarding();
    setTab('Sky');
    setMsg('Sample bill restored (labelled SAMPLE, last 3 months)');
  };

  const dl = (name: string, text: string) => {
    const u = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const l = document.createElement('a');
    l.href = u; l.download = name; l.click();
    URL.revokeObjectURL(u);
  };

  const submitForm = () => {
    const input = {
      ...form,
      amount: Number(form.amount),
      utilization: form.utilization === '' ? null : Number(form.utilization),
    };
    if (editingId) {
      const res = updateRow(rows, editingId, input);
      if (!res.ok) { setMsg(`Edit rejected: ${res.error}`); return; }
      save(res.rows);
      setEditingId(null); setForm(EMPTY_FORM);
      setMsg('Record updated');
      return;
    }
    const res = addRow(rows, input);
    if (!res.added) {
      setMsg(res.duplicate ? 'That exact record already exists — not added twice'
        : 'Check the record: valid date, positive amount and 3-letter currency required');
      return;
    }
    save(res.rows);
    finishOnboarding();
    setForm(EMPTY_FORM);
    setMsg(res.clearedSample ? 'Record added — sample bill cleared' : 'Record added');
  };

  const startEdit = (r: Row) => {
    setEditingId(r.id);
    setForm({
      date: r.date, provider: r.provider, service: r.service, resource: r.resource,
      amount: String(r.amount), currency: r.currency, team: r.team, product: r.product,
      env: r.env, utilization: r.utilization === null ? '' : String(r.utilization),
    });
    setTab('Data');
  };

  const trackFinding = (f: Finding) => {
    if (actions.some(x => x.findingKey === f.key && x.status === 'open')) {
      setMsg('Already tracked as an open savings action');
      setTab('Savings');
      return;
    }
    saveActions([createActionFromFinding(f), ...actions]);
    setMsg(`Tracked: expected ≈${money(Math.round(f.monthlyEquivalent), home)}/mo — set an owner in Savings`);
    setTab('Savings');
  };

  const azureLookup = async () => {
    const url = buildAzurePriceUrl(azureSku, azureRegion, azureCurrency);
    if (!url) {
      setAzureNote('Invalid SKU/region/currency — SKU like Standard_D2s_v3, region like eastus. Price unknown.');
      return;
    }
    setAzureBusy(true);
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const checkedAt = new Date().toISOString();
      const prices = parseAzurePrices(await r.json(), checkedAt, azureCurrency);
      setAzurePrices(prices);
      setAzureNote(prices.length
        ? `${prices.length} live meter(s) — ${AZURE_PRICE_SOURCE}, checked ${new Date(checkedAt).toLocaleString()}`
        : `No Consumption meter found for that SKU/region — price unknown, no saving invented. (${AZURE_PRICE_SOURCE}, checked ${new Date(checkedAt).toLocaleString()})`);
    } catch {
      setAzureNote(`Azure price lookup failed — price unknown${azurePrices.length ? '; previous results below keep their checked-at time' : ''}.`);
    } finally { setAzureBusy(false); }
  };

  const Bars = ({ title, data }: { title: string; data: { name: string; amount: number; pct: number }[] }) => (
    <section className="card">
      <h2>{title}</h2>
      {data.length ? data.map(d => (
        <div key={d.name} className="bar">
          <span title={d.name}>{d.name}</span>
          <div><i style={{ width: `${Math.min(100, Math.max(0, d.pct))}%` }} /></div>
          <b>{money(d.amount, home)} · {d.pct.toFixed(0)}%</b>
        </div>
      )) : <p className="dim">No rows in the latest month yet.</p>}
    </section>
  );

  const visibleRows = rows.filter(r =>
    !filter || `${r.date} ${r.provider} ${r.service} ${r.resource} ${r.team} ${r.product} ${r.env}`
      .toLowerCase().includes(filter.toLowerCase()));

  const growthLabel = a.growth === null ? 'unknown'
    : `${a.growth >= 0 ? '+' : ''}${a.growth.toFixed(1)}%`;
  const cheapestAzure = azurePrices.find(p => p.monthlyEstimate !== null) ?? null;
  const azureSaving = rightsizingSaving(
    azureCurrent === '' ? null : Number(azureCurrent),
    cheapestAzure?.monthlyEstimate ?? null);

  return (
    <div className="wrap">
      <header>
        <div className="logo" aria-hidden>☁</div>
        <div>
          <h1>CLOUDBILL</h1>
          <p>Cloud bill → who owns every rupee/dollar. Untagged and idle waste, priced.</p>
        </div>
        <nav aria-label="Views">
          {['Sky', 'Allocation', 'Forecast', 'Savings', 'Data'].map(t => (
            <button key={t} className={tab === t ? 'on' : ''} aria-pressed={tab === t} onClick={() => setTab(t)}>{t}</button>
          ))}
        </nav>
      </header>

      <div className="ticker">
        ☁ {a.latest || 'no month'}{a.coverage.partial ? ` (partial: ${a.coverage.coveredDays} of ${a.coverage.daysInMonth} days covered)` : ''}
        {' '}· {rows.length} bill rows{hasSample ? ' · SAMPLE BILL' : ''} · FX {fxDate} ({fxSource})
        {a.excluded ? ` · ${a.excluded} rows excluded (no FX rate — unknown, not guessed)` : ''}
      </div>
      {msg && <div className="msg" role="status">{msg}</div>}

      <input ref={file} type="file" accept=".csv,text/csv" hidden
        onChange={e => { const f = e.target.files?.[0]; if (f) imp(f); e.target.value = ''; }} />
      <input ref={backupFile} type="file" accept=".json,application/json" hidden
        onChange={e => { const f = e.target.files?.[0]; if (f) restoreBackup(f); e.target.value = ''; }} />

      {!onboarded && (
        <section className="card onboard" aria-label="Getting started">
          <h2>Start with your real bill — 3 steps</h2>
          <ol className="steps">
            <li><b>1 · Export</b><span>In AWS Cost Explorer, GCP Billing or Azure Cost Management, export last month as CSV.</span></li>
            <li><b>2 · Import</b><span>Drop it in here. AWS CUR, GCP billing export and Azure Cost Management CSVs are recognised by their real headers (or plain date, provider, service, resource, cost, currency, team, product, env) — tags like <code>team=core;env=prod</code> are parsed too. Duplicates and invalid rows are reported, never silently merged.</span></li>
            <li><b>3 · Fix the waste</b><span>CloudBill prices untagged and idle resources, allocates by team/product/env, tracks savings actions, and forecasts the next 6 months in your home currency.</span></li>
          </ol>
          <div className="actions">
            <button className="primary" onClick={() => file.current?.click()}>Import bill CSV</button>
            <button onClick={finishOnboarding}>Explore the sample bill</button>
            <button onClick={startBlank}>Start blank</button>
          </div>
          <p className="dim">The bill below is a labelled SAMPLE (last 3 months) — your first import or manual record replaces it. Everything stays on this device.</p>
        </section>
      )}

      {rows.length === 0 && tab !== 'Data' && tab !== 'Savings' ? (
        <section className="card empty">
          <h2>No bill yet</h2>
          <p className="dim">Import a cloud bill CSV to see who owns every dollar — or load the labelled sample bill to look around first.</p>
          <div className="actions">
            <button className="primary" onClick={() => file.current?.click()}>Import bill CSV</button>
            <button onClick={restoreSample}>Load sample bill</button>
          </div>
        </section>
      ) : (<>
        {tab === 'Sky' && (<>
          <div className="grid4">
            <div className="stat"><b>{money(a.total, home)}</b><span>
              {a.coverage.partial
                ? `${a.latest} so far (${a.coverage.coveredDays} days) · ≈${money(a.projectedMonth, home)} projected full month`
                : `latest month cloud bill${a.latest ? ` (${a.latest})` : ''}`}
            </span></div>
            <div className="stat warn"><b>{money(a.untagged, home)}</b><span>untagged — no owner{a.coverage.partial ? ` (over ${a.coverage.coveredDays} days)` : ''}</span></div>
            <div className="stat warn"><b>{money(a.idleCost, home)}</b><span>idle &lt;10% utilisation{a.coverage.partial ? ` (over ${a.coverage.coveredDays} days)` : ''}</span></div>
            <div className="stat"><b>{growthLabel}</b><span>
              month-on-month daily run-rate{a.growth === null ? ' (no previous month to compare)' : ''} · {a.confidence} confidence
            </span></div>
          </div>
          <section className="card">
            <h2>Findings — fix in this order</h2>
            <p className="dim">Line items are grouped by resource first, so hourly CUR rows make one finding priced over the covered period{a.coverage.partial ? ` (${a.coverage.coveredDays} days, with a run-rate monthly equivalent)` : ''}.</p>
            {a.findings.length
              ? a.findings.map(f => (
                <p key={f.key} className={`find ${f.sev}`}>
                  <b>{f.sev}</b> {f.text}{f.lines > 1 ? ` (${f.lines} line items grouped)` : ''}{' '}
                  <button className="small" onClick={() => trackFinding(f)}>Track saving</button>
                </p>
              ))
              : <p>No waste findings. Every row tagged and used. 🎉</p>}
          </section>
          <section className="card">
            <h2>Month-over-month anomalies</h2>
            <p className="dim">Per-resource daily run-rate vs the previous month; spike = ≥50% rise and ≥{money(50, home)}/mo run-rate increase.</p>
            {a.spikes.length
              ? a.spikes.map(x => (
                <p key={x.key} className="find HIGH"><b>SPIKE</b> {x.resource} ({x.provider} {x.service}) daily rate {x.pct !== null ? `+${x.pct.toFixed(0)}%` : ''} — ≈{money(x.deltaMonthly ?? 0, home)}/mo more than last month</p>
              ))
              : <p>No spikes against the previous month.</p>}
            {a.anomalyUnknown > 0 && (
              <p className="dim">{a.anomalyUnknown} resource(s) have no prior-month data — anomaly status unknown, not “ok”.</p>
            )}
          </section>
          <div className="grid2">
            <Bars title="By provider" data={a.byProvider} />
            <Bars title="By environment" data={a.byEnv} />
          </div>
        </>)}

        {tab === 'Allocation' && (
          <div className="grid2">
            <Bars title="By team" data={a.byTeam} />
            <Bars title="By product" data={a.byProduct} />
            <Bars title="By service" data={a.byService} />
            <Bars title="By provider" data={a.byProvider} />
          </div>
        )}

        {tab === 'Forecast' && (
          <section className="card">
            <h2>History &amp; 6-month forecast</h2>
            <p className="dim">
              Like-for-like maths: growth compares <b>daily run-rates</b>, never a partial month against a full one.
              {a.coverage.partial && a.comparablePrevious !== null
                ? ` ${a.latest} covers ${a.coverage.coveredDays} days at ${money(a.total, home)} vs ${money(a.comparablePrevious, home)} for the same covered days last month; projected full month ≈${money(a.projectedMonth, home)}.`
                : ''}
              {a.growth === null
                ? ' Only one month of data, so growth is unknown and the forecast is a flat run-rate (low confidence).'
                : ` Growth ${growthLabel}/mo, capped −20%…+30% (${a.cappedGrowth.toFixed(1)}% used), ${a.confidence} confidence.`}
              {' '}Contract math, not a promise.
            </p>
            {[...a.monthly.map(m => ({ month: m.month, total: m.total, fc: false, note: m.partial ? `partial, ${m.coveredDays}/${m.daysInMonth} days · ≈${money(m.monthlyEquivalent, home)} full-month run-rate` : '' })),
              ...a.forecast.map(m => ({ month: m.month, total: m.total, fc: true, note: '' }))].map(m => (
              <div key={m.month + String(m.fc)} className={`bar${m.fc ? ' forecast' : ''}`}>
                <span>{m.month}{m.fc ? ' (forecast)' : ''}</span>
                <div><i style={{ width: `${Math.min(100, (m.total / ((a.projectedMonth || a.total) * 1.6 || 1)) * 100)}%` }} /></div>
                <b>{money(m.total, home)}{m.note ? <span className="dim"> {m.note}</span> : null}</b>
              </div>
            ))}
          </section>
        )}

        {tab === 'Savings' && (<>
          <div className="grid4">
            <div className="stat"><b>{money(totals.expectedOpenMonthly, home)}/mo</b><span>expected saving, {totals.openCount} open action(s)</span></div>
            <div className="stat"><b>{money(totals.realisedMonthly, home)}/mo</b><span>realised saving, {totals.doneCount} done{totals.realisedUnknown ? ` (${totals.realisedUnknown} done with realised unknown)` : ''}</span></div>
            <div className="stat"><b>{money(totals.expectedDoneMonthly, home)}/mo</b><span>expected on done actions (compare with realised)</span></div>
            <div className="stat"><b>{totals.dismissedCount}</b><span>dismissed</span></div>
          </div>
          <section className="card">
            <h2>Savings tracker</h2>
            <p className="dim">Track a finding from the Sky tab, give it an owner, mark it done and enter the realised saving. Blank realised = unknown, never counted as 0 in the unknown count above.</p>
            {actions.length ? actions.map(x => (
              <div key={x.id} className="action-row">
                <span className="action-title">{x.title}</span>
                <label>Owner <input value={x.owner} placeholder="who fixes it"
                  onChange={e => saveActions(updateAction(actions, x.id, { owner: e.target.value }))} /></label>
                <label>Status <select value={x.status}
                  onChange={e => saveActions(updateAction(actions, x.id, { status: e.target.value as SavingsAction['status'] }))}>
                  <option value="open">open</option><option value="done">done</option><option value="dismissed">dismissed</option>
                </select></label>
                <label>Expected {home}/mo <input type="number" min="0" value={x.expectedMonthly}
                  onChange={e => saveActions(updateAction(actions, x.id, { expectedMonthly: Number(e.target.value) }))} /></label>
                <label>Realised {home}/mo <input type="number" min="0" value={x.realisedMonthly ?? ''} placeholder="unknown"
                  onChange={e => saveActions(updateAction(actions, x.id, { realisedMonthly: e.target.value === '' ? null : Number(e.target.value) }))} /></label>
                <button className="small" onClick={() => saveActions(actions.filter(y => y.id !== x.id))}>Remove</button>
              </div>
            )) : <p className="dim">No savings actions yet — use “Track saving” on a finding.</p>}
            <div className="actions">
              <button onClick={() => dl('cloudbill-savings.csv', actionsToCSV(actions))} disabled={!actions.length}>Export savings CSV</button>
            </div>
          </section>
          <section className="card">
            <h2>Rightsizing price check — Azure (live)</h2>
            <p className="dim">
              Live retail price from the {AZURE_PRICE_SOURCE} (no key). Monthly estimate = hourly price × 730h.
              AWS Price List is bulk-file / signed-API only, so no AWS price is invented here — a failed or empty
              lookup means the price is unknown.
            </p>
            <div className="form-grid">
              <label>Azure SKU<input value={azureSku} onChange={e => setAzureSku(e.target.value)} placeholder="Standard_D2s_v3" /></label>
              <label>Region<input value={azureRegion} onChange={e => setAzureRegion(e.target.value)} placeholder="eastus" /></label>
              <label>Currency<select value={azureCurrency} onChange={e => setAzureCurrency(e.target.value)}>
                {HOME_CURRENCIES.map(c => <option key={c} value={c}>{c}</option>)}
              </select></label>
              <label>Your current cost {azureCurrency}/mo (optional)<input type="number" min="0" value={azureCurrent}
                onChange={e => setAzureCurrent(e.target.value)} placeholder="e.g. 420" /></label>
            </div>
            <div className="actions">
              <button className="primary" onClick={azureLookup} disabled={azureBusy}>{azureBusy ? 'Checking live price…' : 'Check live Azure price'}</button>
            </div>
            {azureNote && <p className="dim" role="status">{azureNote}</p>}
            {azurePrices.map((p, i) => (
              <p key={i} className="row"><span>
                <b>{p.sku}</b> · {p.region} · {p.meterName || p.productName} · {p.retailPrice} {p.currencyCode} / {p.unitOfMeasure}
                {' '}· {p.monthlyEstimate !== null ? `≈${money(p.monthlyEstimate, p.currencyCode)}/mo` : 'monthly equivalent unknown (non-time unit)'}
                {p.effectiveStartDate ? ` · effective ${p.effectiveStartDate}` : ''}
                {' '}· source {p.source}, checked {new Date(p.checkedAt).toLocaleString()}
              </span></p>
            ))}
            {cheapestAzure && (
              <p>{azureSaving === null
                ? 'Enter your current monthly cost to see the rightsizing saving — unknown until then.'
                : azureSaving > 0
                  ? `Cheapest meter ≈${money(cheapestAzure.monthlyEstimate ?? 0, cheapestAzure.currencyCode)}/mo → saving ≈${money(azureSaving, cheapestAzure.currencyCode)}/mo vs your current cost.`
                  : `Cheapest meter ≈${money(cheapestAzure.monthlyEstimate ?? 0, cheapestAzure.currencyCode)}/mo — no saving vs your current cost.`}</p>
            )}
          </section>
        </>)}
      </>)}

      {tab === 'Data' && (
        <section className="card">
          <h2>Import cloud bill CSV</h2>
          <p className="dim">
            Real exports recognised: AWS CUR (lineItem/UnblendedCost, resourceTags/user:team…),
            GCP BigQuery billing export (service.description, invoice.month, credits netted),
            Azure Cost Management (CostInBillingCurrency, MeterCategory, JSON Tags), FOCUS,
            or plain date,provider,service,resource,cost,currency,team,product,env,utilization,tags.
            Quoted fields, $1,240.50 amounts, decimal commas and ; delimiters are handled;
            exact duplicates are dropped and invalid amounts/dates skipped — both counted in the import message.
            Re-importing the same file does not double totals.
            {isSample ? ' SAMPLE rows are replaced on first import or manual record.' : ''}
          </p>
          <div className="actions">
            <button className="primary" onClick={() => file.current?.click()}>Import bill CSV</button>
            <button onClick={() => dl('cloudbill.csv', toCSV(rows))} disabled={!rows.length}>Export CSV{hasSample ? ' (sample-labelled)' : ''}</button>
            <button onClick={() => dl('cloudbill-backup.json', makeBackup(rows, actions, home, { source: fxSource, date: fxDate }))}>JSON backup</button>
            <button onClick={() => backupFile.current?.click()}>Restore backup</button>
            <button onClick={() => window.print()}>Print report</button>
            <button onClick={restoreSample}>Restore sample bill</button>
            <button onClick={() => { if (window.confirm('Remove all bill rows and start blank?')) startBlank(); }}>Start blank</button>
          </div>

          <h3>{editingId ? 'Edit record' : 'Add a record manually'}</h3>
          <p className="dim">{editingId ? 'Saving updates the record in place.' : 'First real record clears the sample bill.'}</p>
          <div className="form-grid">
            {([
              ['date', 'Date', 'date'], ['provider', 'Provider', 'text'], ['service', 'Service', 'text'],
              ['resource', 'Resource', 'text'], ['amount', 'Amount', 'number'], ['currency', 'Currency', 'text'],
              ['team', 'Team', 'text'], ['product', 'Product', 'text'], ['env', 'Env', 'text'],
              ['utilization', 'Utilisation % (blank = unknown)', 'number'],
            ] as const).map(([k, label, type]) => (
              <label key={k}>{label}<input type={type} value={form[k]}
                onChange={e => setForm({ ...form, [k]: e.target.value })} /></label>
            ))}
          </div>
          <div className="actions">
            <button className="primary" onClick={submitForm}>{editingId ? 'Save changes' : 'Add record'}</button>
            {editingId && <button onClick={() => { setEditingId(null); setForm(EMPTY_FORM); }}>Cancel edit</button>}
          </div>

          <h3>Home currency &amp; live FX</h3>
          <div className="actions">
            {HOME_CURRENCIES.map(c => (
              <button key={c} className={home === c ? 'on' : ''} aria-pressed={home === c}
                onClick={() => { setHome(c); store(STORAGE_KEYS.home, c); }}>{c}</button>
            ))}
            <button onClick={fx} disabled={fxBusy}>{fxBusy ? 'Fetching FX…' : 'Fetch live FX'}</button>
          </div>
          <p className="dim">Frankfurter reference rates (v2 primary, v1 fallback). Current label: {fxDate} — source {fxSource}. Currencies without a rate are excluded from totals, never guessed; a failed fetch keeps the labelled rates and says freshness is unknown.</p>

          <h3>Rows ({visibleRows.length}{filter ? ` of ${rows.length}` : ''})</h3>
          <input className="search" type="search" placeholder="Filter by provider, resource, team…"
            value={filter} onChange={e => setFilter(e.target.value)} aria-label="Filter rows" />
          {visibleRows.map(r => (
            <p key={r.id} className="row">
              <span>
                {r.date} · {r.provider} {r.service} <b>{r.resource}</b> · {r.amount.toLocaleString()} {r.currency}
                {' '}· {r.team || 'untagged'}/{r.product || '-'}/{r.env || '-'}
                {r.utilization !== null ? ` · ${r.utilization}% used` : ' · utilisation unknown'}
                {r.sample ? <em className="badge">SAMPLE</em> : null}
              </span>
              <span className="row-btns">
                <button className="small" onClick={() => startEdit(r)}>Edit</button>
                <button className="small" onClick={() => save(rows.filter(x => x.id !== r.id))}>Remove</button>
              </span>
            </p>
          ))}
          {!visibleRows.length && <p className="dim">No rows match.</p>}
        </section>
      )}

      <footer>
        CloudBill v{APP_VERSION} · local-first, no cloud account connection — bill import only ·
        Backend: Python FastAPI + PostgreSQL in server/
      </footer>
    </div>
  );
}
