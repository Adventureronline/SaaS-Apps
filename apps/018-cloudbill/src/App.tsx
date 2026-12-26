import { useMemo, useRef, useState } from 'react';
import {
  FX_QUOTES, Row, Rates, STORAGE_KEYS, analyze, dedupeRows, makeSample,
  migrateStorage, parseCSVWithReport, parseFxV1, parseFxV2, sanitizeRates,
  toCSV,
} from './lib';

const HOME_CURRENCIES = ['USD', 'INR', 'EUR', 'GBP', 'JPY'];
// Frankfurter/ECB reference snapshot (2026-12-24), replaced by live fetch.
const SAMPLE_RATES: Rates = { USD: 1, EUR: 0.93502, GBP: 0.78278, INR: 92.89, JPY: 161.95 };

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
  if (Array.isArray(saved) && saved.length && !saved.every(r => r.sample)) return saved;
  if (Array.isArray(saved) && saved.length === 0 && load(STORAGE_KEYS.onboarded, false)) return [];
  return makeSample();
}

const money = (n: number, c: string) => {
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency: c, maximumFractionDigits: 0 }).format(n);
  } catch { return `${c} ${Math.round(n).toLocaleString()}`; }
};

export default function App() {
  const [rows, setRows] = useState<Row[]>(initialRows);
  const [home, setHome] = useState<string>(() => {
    const h = load(STORAGE_KEYS.home, 'USD');
    return HOME_CURRENCIES.includes(h) ? h : 'USD';
  });
  const [rates, setRates] = useState<Rates>(() => sanitizeRates(load(STORAGE_KEYS.rates, SAMPLE_RATES)));
  const [fxDate, setFxDate] = useState<string>(() => load(STORAGE_KEYS.fxDate, 'sample rates'));
  const [onboarded, setOnboarded] = useState<boolean>(() => load(STORAGE_KEYS.onboarded, false));
  const [tab, setTab] = useState('Sky');
  const [msg, setMsg] = useState('');
  const [filter, setFilter] = useState('');
  const [fxBusy, setFxBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);

  const save = (r: Row[]) => { setRows(r); store(STORAGE_KEYS.rows, r); };
  const finishOnboarding = () => { setOnboarded(true); store(STORAGE_KEYS.onboarded, true); };
  const a = useMemo(() => analyze(rows, home, rates), [rows, home, rates]);
  const isSample = rows.length > 0 && rows.every(r => r.sample);
  const hasSample = rows.some(r => r.sample);

  const fx = async () => {
    setFxBusy(true);
    try {
      // Primary: Frankfurter v2 (v1 is deprecated and lags by ECB business
      // days — re-checked 2026-12-26: v2 core date 2026-12-27 vs v1
      // 2026-12-24). Fallback: v1. A payload that fails validation never
      // overwrites a good cache.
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
      setRates(nr); setFxDate(payload.date);
      store(STORAGE_KEYS.rates, nr); store(STORAGE_KEYS.fxDate, payload.date);
      setMsg(`Live FX updated — ${source} reference date ${payload.date}`);
    } catch {
      setMsg(`FX fetch failed — cached rates kept, labelled “${fxDate}”`);
    } finally { setFxBusy(false); }
  };
  const imp = (f: File) => f.text().then(t => {
    const report = parseCSVWithReport(t);
    if (!report.rows.length) {
      setMsg('No bill rows parsed — need a header row like date,provider,service,resource,cost,currency,team,product,env');
      return;
    }
    const merged = dedupeRows([...rows.filter(x => !x.sample), ...report.rows]);
    save(merged.rows);
    finishOnboarding();
    const notes = [
      report.duplicates + merged.duplicates ? `${report.duplicates + merged.duplicates} duplicate line(s) dropped` : '',
      report.skipped ? `${report.skipped} invalid row(s) skipped (bad amount/date)` : '',
    ].filter(Boolean).join(' · ');
    setMsg(`Imported ${report.rows.length} bill rows${notes ? ' · ' + notes : ''}`);
    setTab('Sky');
  }).catch(() => setMsg('Could not read that file — try a plain .csv export'));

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

  return (
    <div className="wrap">
      <header>
        <div className="logo" aria-hidden>☁</div>
        <div>
          <h1>CLOUDBILL</h1>
          <p>Cloud bill → who owns every rupee/dollar. Untagged and idle waste, priced.</p>
        </div>
        <nav aria-label="Views">
          {['Sky', 'Allocation', 'Forecast', 'Data'].map(t => (
            <button key={t} className={tab === t ? 'on' : ''} aria-pressed={tab === t} onClick={() => setTab(t)}>{t}</button>
          ))}
        </nav>
      </header>

      <div className="ticker">
        ☁ {a.latest || 'no month'} · {rows.length} bill rows{hasSample ? ' · SAMPLE BILL' : ''} · FX {fxDate}
        {a.excluded ? ` · ${a.excluded} rows excluded (no FX rate)` : ''}
      </div>
      {msg && <div className="msg" role="status">{msg}</div>}

      <input ref={file} type="file" accept=".csv,text/csv" hidden
        onChange={e => { const f = e.target.files?.[0]; if (f) imp(f); e.target.value = ''; }} />

      {!onboarded && (
        <section className="card onboard" aria-label="Getting started">
          <h2>Start with your real bill — 3 steps</h2>
          <ol className="steps">
            <li><b>1 · Export</b><span>In AWS Cost Explorer, GCP Billing or Azure Cost Management, export last month as CSV.</span></li>
            <li><b>2 · Import</b><span>Drop it in here. AWS CUR, GCP billing export and Azure Cost Management CSVs are recognised by their real headers (or plain date, provider, service, resource, cost, currency, team, product, env) — tags like <code>team=core;env=prod</code> are parsed too. Duplicates and invalid rows are reported, never silently merged.</span></li>
            <li><b>3 · Fix the waste</b><span>CloudBill prices untagged and idle resources, allocates by team/product/env, and forecasts the next 6 months in your home currency.</span></li>
          </ol>
          <div className="actions">
            <button className="primary" onClick={() => file.current?.click()}>Import bill CSV</button>
            <button onClick={finishOnboarding}>Explore the sample bill</button>
            <button onClick={startBlank}>Start blank</button>
          </div>
          <p className="dim">The bill below is a labelled SAMPLE (last 3 months) — your first import replaces it. Everything stays on this device.</p>
        </section>
      )}

      {rows.length === 0 ? (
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
            <div className="stat"><b>{money(a.total, home)}</b><span>latest month cloud bill{a.latest ? ` (${a.latest})` : ''}</span></div>
            <div className="stat warn"><b>{money(a.untagged, home)}</b><span>untagged — no owner</span></div>
            <div className="stat warn"><b>{money(a.idleCost, home)}</b><span>idle &lt;10% utilisation</span></div>
            <div className="stat"><b>{a.growth >= 0 ? '+' : ''}{a.growth.toFixed(1)}%</b><span>month-on-month growth</span></div>
          </div>
          <section className="card">
            <h2>Findings — fix in this order</h2>
            {a.findings.length
              ? a.findings.map((f, i) => <p key={i} className={`find ${f.sev}`}><b>{f.sev}</b> {f.text}</p>)
              : <p>No waste findings. Every row tagged and used. 🎉</p>}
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
            <p className="dim">Forecast = latest month × capped growth ({a.growth.toFixed(1)}%/mo, capped −20%…+30%). Contract math, not a promise.</p>
            {[...a.monthly.map(m => ({ ...m, fc: false })), ...a.forecast.map(m => ({ ...m, fc: true }))].map(m => (
              <div key={m.month} className={`bar${m.fc ? ' forecast' : ''}`}>
                <span>{m.month}{m.fc ? ' (forecast)' : ''}</span>
                <div><i style={{ width: `${Math.min(100, (m.total / (a.total * 1.6 || 1)) * 100)}%` }} /></div>
                <b>{money(m.total, home)}</b>
              </div>
            ))}
          </section>
        )}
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
            {isSample ? ' SAMPLE rows are replaced on first import.' : ''}
          </p>
          <div className="actions">
            <button className="primary" onClick={() => file.current?.click()}>Import bill CSV</button>
            <button onClick={() => dl('cloudbill.csv', toCSV(rows))} disabled={!rows.length}>Export CSV</button>
            <button onClick={() => dl('cloudbill-backup.json', JSON.stringify(rows, null, 2))} disabled={!rows.length}>JSON backup</button>
            <button onClick={() => window.print()}>Print report</button>
            <button onClick={restoreSample}>Restore sample bill</button>
            <button onClick={() => { if (window.confirm('Remove all bill rows and start blank?')) startBlank(); }}>Start blank</button>
          </div>

          <h3>Home currency &amp; live FX</h3>
          <div className="actions">
            {HOME_CURRENCIES.map(c => (
              <button key={c} className={home === c ? 'on' : ''} aria-pressed={home === c}
                onClick={() => { setHome(c); store(STORAGE_KEYS.home, c); }}>{c}</button>
            ))}
            <button onClick={fx} disabled={fxBusy}>{fxBusy ? 'Fetching FX…' : 'Fetch live FX'}</button>
          </div>
          <p className="dim">Frankfurter reference rates (v2 primary, v1 fallback), oldest rate date {fxDate}. Currencies without a rate are excluded from totals, never guessed.</p>

          <h3>Rows ({visibleRows.length}{filter ? ` of ${rows.length}` : ''})</h3>
          <input className="search" type="search" placeholder="Filter by provider, resource, team…"
            value={filter} onChange={e => setFilter(e.target.value)} aria-label="Filter rows" />
          {visibleRows.map(r => (
            <p key={r.id} className="row">
              <span>
                {r.date} · {r.provider} {r.service} <b>{r.resource}</b> · {r.amount.toLocaleString()} {r.currency}
                {' '}· {r.team || 'untagged'}/{r.product || '-'}/{r.env || '-'}
                {r.utilization !== null ? ` · ${r.utilization}% used` : ''}
                {r.sample ? <em className="badge">SAMPLE</em> : null}
              </span>
              <button className="small" onClick={() => save(rows.filter(x => x.id !== r.id))}>Remove</button>
            </p>
          ))}
          {!visibleRows.length && <p className="dim">No rows match.</p>}
        </section>
      )}

      <footer>
        CloudBill v0.2.0 · local-first, no cloud account connection v1 — bill import only ·
        Backend: Python FastAPI + PostgreSQL in server/
      </footer>
    </div>
  );
}
