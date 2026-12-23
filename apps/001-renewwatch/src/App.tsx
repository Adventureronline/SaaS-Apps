import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BAND_LABEL, TYPE_LABEL, bandFor, daysRemaining, defaultChecklist, gaugePosition,
  itemsFromCsv, looksLikeSecret, renewItem, sampleItems, toCsv, uid,
  type Band, type ItemType, type WatchItem,
} from './lib';
import { probeDomain, type ProbeResult } from './live';

type Screen = 'horizon' | 'inventory' | 'probe' | 'vault';
const SCREENS: { id: Screen; label: string; stamp: string }[] = [
  { id: 'horizon', label: 'Horizon', stamp: '01 · TRIAGE' },
  { id: 'inventory', label: 'Inventory', stamp: '02 · LEDGER' },
  { id: 'probe', label: 'Live Probe', stamp: '03 · PROBE' },
  { id: 'vault', label: 'Data & Vault', stamp: '04 · VAULT' },
];
const STORE_KEY = 'renewwatch.v1';
interface Settings { notifications: boolean; defaultThresholds: string }
function load<T>(fallback: T): T {
  try { const raw = localStorage.getItem(STORE_KEY); return raw ? { ...fallback, ...JSON.parse(raw) } : fallback; }
  catch { return fallback; }
}
const fmtDays = (d: number) => d < 0 ? `${-d}d overdue` : d === 0 ? 'today' : `${d}d left`;

export function Gauge({ days, large }: { days: number; large?: boolean }) {
  const pos = gaugePosition(days);
  return (
    <div className={`gauge ${large ? 'gauge-lg' : ''}`} role="img" aria-label={`${fmtDays(days)} on a 90-day horizon`}>
      <div className="gauge-track">
        {Array.from({ length: 19 }).map((_, i) => <span key={i} className={`tick ${i % 6 === 0 ? 'tick-major' : ''}`} style={{ left: `${(i / 18) * 100}%` }} />)}
        <span className="gauge-zone zone-critical" /><span className="gauge-zone zone-warning" />
        <span className={`needle band-${bandFor(days)}`} style={{ left: `${pos * 100}%` }} />
      </div>
      <div className="gauge-labels mono"><span>0d</span><span style={{ left: '45%' }}>7d</span><span style={{ left: '75%' }}>30d</span><span style={{ left: '100%' }}>90d+</span></div>
    </div>
  );
}

export default function App() {
  const initial = useMemo(() => load<{ items: WatchItem[]; settings: Settings; probeLog: ProbeResult[] }>(
    { items: [], settings: { notifications: true, defaultThresholds: '30|7|1' }, probeLog: [] }), []);
  const [items, setItems] = useState<WatchItem[]>(initial.items);
  const [settings, setSettings] = useState<Settings>(initial.settings);
  const [probeLog, setProbeLog] = useState<ProbeResult[]>(initial.probeLog);
  const [screen, setScreen] = useState<Screen>('horizon');
  const [prevScreen, setPrevScreen] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [bandFilter, setBandFilter] = useState<Band | 'all'>('all');
  const [typeFilter, setTypeFilter] = useState<ItemType | 'all'>('all');
  const [ownerFilter, setOwnerFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<'expiry' | 'name' | 'owner'>('expiry');
  const [editing, setEditing] = useState<WatchItem | null>(null);
  const [toast, setToast] = useState('');

  useEffect(() => { localStorage.setItem(STORE_KEY, JSON.stringify({ items, settings, probeLog })); }, [items, settings, probeLog]);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(''), 3600); return () => clearTimeout(t); }, [toast]);
  useEffect(() => { scheduleNotifications(items, settings.notifications); }, [items, settings.notifications]);

  const enriched = useMemo(() => items.map(i => ({ ...i, days: daysRemaining(i.expiresOn), band: bandFor(daysRemaining(i.expiresOn)) }))
    .sort((a, b) => a.days - b.days), [items]);
  const counts = useMemo(() => {
    const c: Record<Band, number> = { expired: 0, critical: 0, warning: 0, watch: 0, healthy: 0 };
    enriched.forEach(i => c[i.band]++); return c;
  }, [enriched]);
  const owners = useMemo(() => [...new Set(items.map(i => i.owner).filter(Boolean))].sort(), [items]);
  const selected = enriched.find(i => i.id === selectedId) || null;
  const visible = enriched.filter(i =>
    (bandFilter === 'all' || i.band === bandFilter) &&
    (typeFilter === 'all' || i.type === typeFilter) &&
    (ownerFilter === 'all' || i.owner === ownerFilter) &&
    (i.name + i.owner + TYPE_LABEL[i.type]).toLowerCase().includes(query.toLowerCase()))
    .sort((a, b) => sort === 'expiry' ? a.days - b.days : sort === 'name' ? a.name.localeCompare(b.name) : a.owner.localeCompare(b.owner));

  const go = (s: Screen) => { setPrevScreen(SCREENS.findIndex(x => x.id === screen)); setScreen(s); };
  const upsert = (item: WatchItem) => {
    setItems(prev => prev.some(p => p.id === item.id) ? prev.map(p => p.id === item.id ? item : p) : [item, ...prev]);
    setEditing(null); setSelectedId(item.id); setToast(`Logged: ${item.name}`);
  };
  const blankItem = (): WatchItem => ({
    id: uid(), type: 'tls', name: '', owner: owners[0] || '', expiresOn: new Date(Date.now() + 90 * 86400000).toISOString().slice(0, 10),
    cycleDays: 90, thresholds: settings.defaultThresholds.split('|').map(v => parseInt(v)).filter(v => v >= 0),
    notes: '', checklist: defaultChecklist(), audit: [], source: 'manual',
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  });

  return (
    <div className="shell">
      <aside className="rail">
        <div className="brand"><img src="./icon.svg" alt="" /><div><strong>RenewWatch</strong><span className="stamp">EXPIRATION LEDGER</span></div></div>
        <nav>{SCREENS.map(s => (
          <button key={s.id} className={screen === s.id ? 'nav active' : 'nav'} onClick={() => go(s.id)}>
            <span className="stamp">{s.stamp}</span>{s.label}
          </button>))}
        </nav>
        <div className="rail-foot">
          <p className="stamp">LOCAL-FIRST · NO LOGIN</p>
          <p>Metadata &amp; dates only.<br />Secret values are never stored.</p>
          <button className="btn btn-ink" onClick={() => setEditing(blankItem())}>+ Log item</button>
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <div><span className="stamp">{SCREENS.find(s => s.id === screen)?.stamp}</span>
            <h1>{SCREENS.find(s => s.id === screen)?.label}</h1></div>
          <div className="topbar-meta mono">{new Date().toISOString().slice(0, 10)} UTC · {items.length} records</div>
          <button className="btn btn-ink mobile-only" onClick={() => setEditing(blankItem())}>+ Log</button>
        </header>

        <div key={screen} className={`screen ${SCREENS.findIndex(s => s.id === screen) >= prevScreen ? 'slide-fwd' : 'slide-back'}`}>
          {screen === 'horizon' && (
            items.length === 0
              ? <EmptyState onLog={() => setEditing(blankItem())} onProbe={() => go('probe')} onVault={() => go('vault')}
                  onSample={() => { setItems(sampleItems()); setToast('Sample records added — clear them in Data & Vault'); }} />
              : <>
                <section className="band-row" aria-label="Urgency bands">
                  {(Object.keys(BAND_LABEL) as Band[]).map(b => (
                    <button key={b} className={`band-card band-${b} ${bandFilter === b ? 'on' : ''}`}
                      onClick={() => setBandFilter(bandFilter === b ? 'all' : b)}>
                      <span className="stamp">{BAND_LABEL[b]}</span><strong className="mono">{counts[b]}</strong>
                    </button>))}
                </section>
                {owners.length > 0 && <div className="chip-row">
                  <button className={`chip ${ownerFilter === 'all' ? 'on' : ''}`} onClick={() => setOwnerFilter('all')}>All owners</button>
                  {owners.map(o => <button key={o} className={`chip ${ownerFilter === o ? 'on' : ''}`} onClick={() => setOwnerFilter(o)}>{o}</button>)}
                </div>}
                <h2 className="section-stamp stamp">RENEWAL QUEUE — SOONEST FIRST</h2>
                <ItemList items={visible} onSelect={setSelectedId} selectedId={selectedId} />
              </>
          )}
          {screen === 'inventory' && <>
            <div className="toolbar">
              <input className="search" placeholder="Search name, owner, type…" value={query} onChange={e => setQuery(e.target.value)} aria-label="Search" />
              <select value={typeFilter} onChange={e => setTypeFilter(e.target.value as any)} aria-label="Type filter">
                <option value="all">All types</option>
                {(Object.keys(TYPE_LABEL) as ItemType[]).map(t => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
              </select>
              <select value={sort} onChange={e => setSort(e.target.value as any)} aria-label="Sort">
                <option value="expiry">Sort: expiry</option><option value="name">Sort: name</option><option value="owner">Sort: owner</option>
              </select>
            </div>
            {visible.length ? <ItemList items={visible} onSelect={setSelectedId} selectedId={selectedId} dense />
              : <p className="muted pad">No records match. Log an item, run a live probe, or import a CSV from Data &amp; Vault.</p>}
          </>}
          {screen === 'probe' && <ProbeScreen items={enriched} log={probeLog}
            onResult={r => setProbeLog(prev => [r, ...prev].slice(0, 20))}
            onAdd={(item) => { upsert(item); go('horizon'); }} blankItem={blankItem} />}
          {screen === 'vault' && <VaultScreen items={items} settings={settings} setSettings={setSettings}
            onImport={newItems => { setItems(prev => [...newItems, ...prev]); setToast(`Imported ${newItems.length} records`); }}
            onRestore={restored => { setItems(restored); setToast('Backup restored'); }}
            onSample={() => { setItems(prev => [...sampleItems(), ...prev]); setToast('Sample records added'); }}
            onClearSamples={() => { setItems(prev => prev.filter(i => i.source !== 'sample')); setToast('Samples cleared'); }}
            owners={owners} />}
        </div>
      </main>

      {selected && <Inspector item={selected} onClose={() => setSelectedId(null)}
        onEdit={() => setEditing(selected)}
        onRenew={() => { setItems(prev => prev.map(p => p.id === selected.id ? renewItem(p) : p)); setToast(`Renewed: ${selected.name}`); }}
        onToggleStep={stepId => setItems(prev => prev.map(p => p.id === selected.id
          ? { ...p, checklist: p.checklist.map(s => s.id === stepId ? { ...s, done: !s.done } : s) } : p))}
        onDelete={() => { setItems(prev => prev.filter(p => p.id !== selected.id)); setSelectedId(null); setToast('Record deleted'); }} />}
      {editing && <ItemForm item={editing} owners={owners} onCancel={() => setEditing(null)} onSave={upsert} />}
      {toast && <div className="toast mono" role="status">{toast}</div>}

      <nav className="tabbar">
        {SCREENS.map(s => <button key={s.id} className={screen === s.id ? 'tab active' : 'tab'} onClick={() => go(s.id)}>{s.label}</button>)}
        <button className="tab" onClick={() => setEditing(blankItem())}>+ Log</button>
      </nav>
    </div>
  );
}

function EmptyState(p: { onLog: () => void; onProbe: () => void; onVault: () => void; onSample: () => void }) {
  return <section className="empty">
    <span className="cross tl" /><span className="cross tr" /><span className="cross bl" /><span className="cross br" />
    <p className="stamp big-stamp">NO RECORDS LOGGED</p>
    <h2>Blank calibration sheet.</h2>
    <p className="muted">Track TLS certificates, secret-rotation dates, domains and licences before they lapse.
      RenewWatch stores names, owners and dates only — never secret values. Everything stays on this device.</p>
    <div className="empty-actions">
      <button className="btn btn-ink" onClick={p.onLog}>Log first item</button>
      <button className="btn" onClick={p.onProbe}>Run live domain probe</button>
      <button className="btn" onClick={p.onVault}>Import CSV</button>
      <button className="btn btn-ghost" onClick={p.onSample}>Add sample records</button>
    </div>
  </section>;
}

function ItemList({ items, onSelect, selectedId, dense }: { items: (WatchItem & { days: number; band: Band })[]; onSelect: (id: string) => void; selectedId: string | null; dense?: boolean }) {
  return <div className={`ledger ${dense ? 'dense' : ''}`}>
    {items.map(i => (
      <button key={i.id} className={`row band-edge-${i.band} ${selectedId === i.id ? 'on' : ''}`} onClick={() => onSelect(i.id)}>
        <span className="row-main">
          <span className="row-name">{i.name}</span>
          <span className="row-sub stamp">{TYPE_LABEL[i.type]}{i.owner ? ` · ${i.owner}` : ''}{i.source === 'sample' ? ' · SAMPLE' : ''}</span>
          <Gauge days={i.days} />
        </span>
        <span className="row-days">
          <strong className={`mono days band-text-${i.band}`}>{fmtDays(i.days)}</strong>
          <span className="mono muted">{i.expiresOn}</span>
        </span>
      </button>))}
  </div>;
}

function Inspector(p: { item: WatchItem & { days: number; band: Band }; onClose: () => void; onEdit: () => void; onRenew: () => void; onToggleStep: (id: string) => void; onDelete: () => void }) {
  const i = p.item;
  return <div className="scrim" onClick={p.onClose}><aside className="inspector" onClick={e => e.stopPropagation()} aria-label="Record inspector">
    <div className="insp-head"><span className="stamp">{TYPE_LABEL[i.type].toUpperCase()} · {BAND_LABEL[i.band].toUpperCase()}</span>
      <button className="icon-btn" onClick={p.onClose} aria-label="Close">×</button></div>
    <h2>{i.name}</h2>
    <p className={`mono big-days band-text-${i.band}`}>{fmtDays(i.days)}</p>
    <Gauge days={i.days} large />
    <dl className="meta mono">
      <div><dt>Expires (UTC)</dt><dd>{i.expiresOn}</dd></div>
      <div><dt>Owner</dt><dd>{i.owner || '—'}</dd></div>
      <div><dt>Renewal cycle</dt><dd>{i.cycleDays} days</dd></div>
      <div><dt>Alert thresholds</dt><dd>{i.thresholds.map(t => `${t}d`).join(' · ') || '—'}</dd></div>
      <div><dt>Source</dt><dd>{i.source}</dd></div>
    </dl>
    {i.notes && <p className="notes">{i.notes}</p>}
    <h3 className="stamp">RENEWAL CHECKLIST</h3>
    <ul className="checklist">{i.checklist.map(s => (
      <li key={s.id}><label><input type="checkbox" checked={s.done} onChange={() => p.onToggleStep(s.id)} />
        <span className={s.done ? 'done' : ''}>{s.label}</span></label></li>))}</ul>
    <div className="insp-actions">
      <button className="btn btn-ink" onClick={p.onRenew}>Mark renewed (+{i.cycleDays}d)</button>
      <button className="btn" onClick={p.onEdit}>Edit</button>
      <button className="btn btn-danger" onClick={() => { if (confirm(`Delete “${i.name}”?`)) p.onDelete(); }}>Delete</button>
    </div>
    <h3 className="stamp">AUDIT LOG</h3>
    <ul className="audit mono">{i.audit.map((a, idx) => <li key={idx}><span>{a.at.slice(0, 10)}</span>{a.action}</li>)}</ul>
  </aside></div>;
}

function ItemForm(p: { item: WatchItem; owners: string[]; onCancel: () => void; onSave: (i: WatchItem) => void }) {
  const [f, setF] = useState(p.item);
  const secretHit = looksLikeSecret(f.name) || looksLikeSecret(f.notes);
  const set = (patch: Partial<WatchItem>) => setF(prev => ({ ...prev, ...patch }));
  return <div className="scrim" onClick={p.onCancel}><form className="inspector" onClick={e => e.stopPropagation()}
    onSubmit={e => { e.preventDefault(); if (!secretHit && f.name.trim()) p.onSave({ ...f, name: f.name.trim(), updatedAt: new Date().toISOString(),
      audit: f.audit.length ? f.audit : [{ at: new Date().toISOString(), action: 'Record logged' }] }); }}>
    <div className="insp-head"><span className="stamp">LOG RECORD — METADATA ONLY</span>
      <button type="button" className="icon-btn" onClick={p.onCancel} aria-label="Close">×</button></div>
    <p className="guard">⚠ Never paste a secret value, private key or token here. Log its <em>name</em> and rotation date only.</p>
    <label>Type<select value={f.type} onChange={e => set({ type: e.target.value as ItemType })}>
      {(Object.keys(TYPE_LABEL) as ItemType[]).map(t => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}</select></label>
    <label>Name<input required value={f.name} onChange={e => set({ name: e.target.value })} placeholder="e.g. api.example.com certificate" /></label>
    <label>Owner<input value={f.owner} onChange={e => set({ owner: e.target.value })} list="owners" placeholder="Team or person" />
      <datalist id="owners">{p.owners.map(o => <option key={o} value={o} />)}</datalist></label>
    <div className="form-grid">
      <label>Expires / rotate by<input required type="date" value={f.expiresOn} onChange={e => set({ expiresOn: e.target.value })} /></label>
      <label>Cycle (days)<input type="number" min={1} value={f.cycleDays} onChange={e => set({ cycleDays: Math.max(1, parseInt(e.target.value) || 90) })} /></label>
    </div>
    <label>Alert thresholds (days before, | separated)<input value={f.thresholds.join('|')}
      onChange={e => set({ thresholds: e.target.value.split('|').map(v => parseInt(v)).filter(v => v >= 0) })} /></label>
    <label>Notes (no secret values)<textarea rows={3} value={f.notes} onChange={e => set({ notes: e.target.value })}
      placeholder="Where it lives, who to call, renewal link…" /></label>
    {secretHit && <p className="guard guard-red">{secretHit} — remove it before saving. RenewWatch will not store secret values.</p>}
    <div className="insp-actions">
      <button className="btn btn-ink" disabled={!!secretHit || !f.name.trim()}>Save record</button>
      <button type="button" className="btn" onClick={p.onCancel}>Cancel</button>
    </div>
  </form></div>;
}

function ProbeScreen(p: { items: (WatchItem & { days: number })[]; log: ProbeResult[]; onResult: (r: ProbeResult) => void; onAdd: (i: WatchItem) => void; blankItem: () => WatchItem }) {
  const [host, setHost] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ProbeResult | null>(null);
  const [error, setError] = useState('');
  const run = async () => {
    setBusy(true); setError(''); setResult(null);
    try { const r = await probeDomain(host); setResult(r); p.onResult(r); }
    catch (e: any) { setError(e.message); }
    setBusy(false);
  };
  const stored = result ? p.items.filter(i => i.name.toLowerCase().includes(result.hostname)) : [];
  const addRecord = (kind: 'tls' | 'domain') => {
    if (!result) return;
    const src = kind === 'tls' ? result.certificate : result.domain;
    if (!src) return;
    p.onAdd({ ...p.blankItem(), type: kind, source: 'live-probe',
      name: kind === 'tls' ? `${result.hostname} certificate` : `${result.hostname} domain`,
      expiresOn: src.expiresOn, cycleDays: kind === 'tls' ? 90 : 365,
      notes: `Live probe ${result.checkedAt.slice(0, 10)} · ${src.source}`,
      audit: [{ at: new Date().toISOString(), action: `Added from live probe (${src.source})` }] });
  };
  return <>
    <section className="panel">
      <h2>Probe a real domain</h2>
      <p className="muted">Fetches live public data from this device: domain registration expiry from the registry
        (RDAP) and the latest publicly-logged TLS certificate (Certificate Transparency logs).
        CT evidence shows what was <em>issued and logged</em> — strong evidence, not proof of what the server presents right now.</p>
      <div className="probe-row">
        <input className="mono" value={host} onChange={e => setHost(e.target.value)} placeholder="example.com"
          onKeyDown={e => e.key === 'Enter' && run()} aria-label="Hostname" />
        <button className="btn btn-probe" disabled={busy || !host.trim()} onClick={run}>{busy ? 'Probing…' : 'Run probe'}</button>
      </div>
      {error && <p className="guard guard-red">{error}</p>}
      {result && <div className="ticket mono">
        <p className="stamp">DIAGNOSTIC TICKET · {result.hostname} · {result.checkedAt.replace('T', ' ').slice(0, 19)} UTC</p>
        {result.certificate
          ? <div className="ticket-row"><span>TLS certificate (CT log)</span><strong>{result.certificate.expiresOn} · {fmtDays(daysRemaining(result.certificate.expiresOn))}</strong>
              <small>Issuer {result.certificate.issuer} · issued {result.certificate.notBefore} · {result.certificate.source}</small>
              <button className="btn" onClick={() => addRecord('tls')}>Add / update cert record</button></div>
          : <p className="guard">Certificate: {result.certificateError}</p>}
        {result.domain
          ? <div className="ticket-row"><span>Domain registration (RDAP)</span><strong>{result.domain.expiresOn} · {fmtDays(daysRemaining(result.domain.expiresOn))}</strong>
              <small>{result.domain.registrar ? `Registrar ${result.domain.registrar} · ` : ''}{result.domain.source}</small>
              <button className="btn" onClick={() => addRecord('domain')}>Add / update domain record</button></div>
          : <p className="guard">Domain: {result.domainError}</p>}
        {stored.length > 0 && <p className="muted">Stored records matching this host: {stored.map(s => `${s.name} (${s.expiresOn})`).join('; ')}</p>}
      </div>}
    </section>
    {p.log.length > 0 && <><h2 className="section-stamp stamp">PROBE LOG</h2>
      <ul className="probe-log mono">{p.log.map((r, i) => <li key={i}><span>{r.checkedAt.slice(0, 10)}</span>{r.hostname}
        <em>{r.certificate ? `cert ${r.certificate.expiresOn}` : 'cert —'} · {r.domain ? `domain ${r.domain.expiresOn}` : 'domain —'}</em></li>)}</ul></>}
  </>;
}

function VaultScreen(p: { items: WatchItem[]; settings: Settings; setSettings: (s: Settings) => void;
  onImport: (i: WatchItem[]) => void; onRestore: (i: WatchItem[]) => void; onSample: () => void; onClearSamples: () => void; owners: string[] }) {
  const [preview, setPreview] = useState<ReturnType<typeof itemsFromCsv> | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const restoreRef = useRef<HTMLInputElement>(null);
  const download = (name: string, text: string, type = 'text/plain') => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click();
    URL.revokeObjectURL(a.href);
  };
  return <div className="vault-grid">
    <section className="panel"><h2>Import CSV</h2>
      <p className="muted">Dry-run preview first. Rows that look like secret values are skipped and reported.</p>
      <p className="mono small">type,name,owner,expires_on,cycle_days,thresholds,notes</p>
      <div className="insp-actions">
        <button className="btn" onClick={() => fileRef.current?.click()}>Choose CSV…</button>
        <button className="btn btn-ghost" onClick={() => download('renewwatch-template.csv',
          'type,name,owner,expires_on,cycle_days,thresholds,notes\ntls,api.example.com certificate,Platform,2027-01-15,90,30|7|1,Renew via ACME\nsecret,Payments API key rotation,Backend,2027-02-01,90,30|7|1,Name and date only — never the value\n')}>Download template</button>
      </div>
      <input ref={fileRef} type="file" accept=".csv,text/csv" hidden onChange={async e => {
        const f = e.target.files?.[0]; if (f) setPreview(itemsFromCsv(await f.text())); e.target.value = '';
      }} />
      {preview && <div className="ticket">
        <p className="mono">{preview.items.length} rows ready · {preview.errors.length} errors · {preview.secretWarnings.length} secret rows blocked</p>
        {preview.errors.map((e, i) => <p key={i} className="guard">{e}</p>)}
        {preview.secretWarnings.map((e, i) => <p key={i} className="guard guard-red">{e}</p>)}
        <button className="btn btn-ink" disabled={!preview.items.length}
          onClick={() => { p.onImport(preview.items); setPreview(null); }}>Import {preview.items.length} records</button>
      </div>}
    </section>
    <section className="panel"><h2>Export &amp; backup</h2>
      <p className="muted">Your ledger lives only on this device. Export before switching phones or PCs.</p>
      <div className="insp-actions">
        <button className="btn" onClick={() => download('renewwatch.csv', toCsv(p.items), 'text/csv')}>Export CSV</button>
        <button className="btn" onClick={() => download('renewwatch-backup.json', JSON.stringify({ app: 'RenewWatch', version: 1, exportedAt: new Date().toISOString(), items: p.items }, null, 2), 'application/json')}>Backup JSON</button>
        <button className="btn" onClick={() => restoreRef.current?.click()}>Restore JSON…</button>
      </div>
      <input ref={restoreRef} type="file" accept=".json,application/json" hidden onChange={async e => {
        const f = e.target.files?.[0]; if (!f) return;
        try { const j = JSON.parse(await f.text()); if (Array.isArray(j.items)) p.onRestore(j.items); } catch { alert('That file is not a RenewWatch backup.'); }
        e.target.value = '';
      }} />
      <div className="insp-actions">
        <button className="btn btn-ghost" onClick={p.onSample}>Add sample records</button>
        <button className="btn btn-ghost" onClick={p.onClearSamples}>Clear samples</button>
      </div>
    </section>
    <section className="panel"><h2>Settings</h2>
      <label className="switch-row"><span>Expiry notifications on this device</span>
        <input type="checkbox" checked={p.settings.notifications}
          onChange={e => p.setSettings({ ...p.settings, notifications: e.target.checked })} /></label>
      <label>Default alert thresholds (days before, | separated)
        <input value={p.settings.defaultThresholds} onChange={e => p.setSettings({ ...p.settings, defaultThresholds: e.target.value })} /></label>
      <p className="muted">Owners in ledger: {p.owners.join(', ') || 'none yet'}.</p>
    </section>
    <section className="panel"><h2>Privacy</h2>
      <p className="muted">Offline-first, zero telemetry, no account, no RenewWatch server. Records are stored in this
        app's local storage. The only network calls are the live probe's public RDAP / CT-log lookups for hostnames
        you type. Secret values are refused by design — RenewWatch tracks names and dates only.</p>
    </section>
  </div>;
}

async function scheduleNotifications(items: WatchItem[], enabled: boolean) {
  try {
    const { Capacitor } = await import('@capacitor/core');
    if (Capacitor.isNativePlatform()) {
      const { LocalNotifications } = await import('@capacitor/local-notifications');
      const pending = await LocalNotifications.getPending();
      if (pending.notifications.length) await LocalNotifications.cancel({ notifications: pending.notifications });
      if (!enabled) return;
      await LocalNotifications.requestPermissions();
      const now = Date.now();
      const notifications = items.flatMap(item => item.thresholds.map(t => {
        const at = new Date(item.expiresOn + 'T09:00:00'); at.setDate(at.getDate() - t);
        return { id: Math.abs([...(item.id + t)].reduce((a, c) => a * 31 + c.charCodeAt(0), 7)) % 2000000000,
          title: `RenewWatch: ${item.name}`, body: t === 0 ? `Expires today (${item.expiresOn})` : `Expires in ${t} days (${item.expiresOn})`,
          schedule: { at } };
      })).filter(n => n.schedule.at.getTime() > now);
      if (notifications.length) await LocalNotifications.schedule({ notifications });
      return;
    }
  } catch { /* web fallback below */ }
  if (enabled && 'Notification' in window && Notification.permission === 'granted') {
    const due = items.filter(i => { const d = daysRemaining(i.expiresOn); return d <= 7; });
    if (due.length) new Notification('RenewWatch', { body: `${due.length} record(s) expire within 7 days. Soonest: ${due[0].name} (${due[0].expiresOn}).` });
  }
}
