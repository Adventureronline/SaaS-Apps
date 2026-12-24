import React, { useEffect, useMemo, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import { CveIntel, DEFAULT_SLA, Finding, OPEN, SlaPolicy, Status, agingBucket, daysLeft, dueDate, findingsFromCsv, findingsToCsv, isOpen, isOverdue, normalizeCve, KEV_MIRROR_URL, kevCatalogMeta, mergeIntel, parseEpss, parseKevCatalog, parseNvd, parseOsv, priority, queueOrder, samples, severityOf, todayISO } from './lib';

const KEY = 'remedyqueue-v1';
type View = 'queue' | 'board' | 'lookup' | 'import' | 'vault';
interface State { findings: Finding[]; sla: SlaPolicy; kevChecked: string; kevIds: string[]; kevSource: string; kevEntries: Record<string, { dueDate: string; name: string }> }
const load = (): State => { try { const s = JSON.parse(localStorage.getItem(KEY) || ''); if (s.findings) return { kevSource: '', kevEntries: {}, ...s }; } catch {} return { findings: [], sla: DEFAULT_SLA, kevChecked: '', kevIds: [], kevSource: '', kevEntries: {} }; };
const blank = (): Finding => ({ id: 'f' + Math.random().toString(36).slice(2, 9), cve: '', title: '', asset: '', cvss: null, epss: null, kev: false, kevDue: '', exposure: 'internal', importance: 'normal', owner: '', status: 'new', discovered: todayISO(), dueOverride: '', fix: '', evidence: '', source: 'Manual', history: [{ at: todayISO(), what: 'Created' }] });
const download = (name: string, text: string, type = 'text/plain') => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); };

export default function App() {
  const [st, setSt] = useState<State>(load);
  const [view, setView] = useState<View>('queue');
  const [edit, setEdit] = useState<Finding | null>(null);
  const [query, setQuery] = useState('');
  const [msg, setMsg] = useState('');
  const { findings, sla } = st;
  useEffect(() => { localStorage.setItem(KEY, JSON.stringify(st)); }, [st]);
  const set = (p: Partial<State>) => setSt(s => ({ ...s, ...p }));
  const today = todayISO();
  const open = findings.filter(isOpen);
  const overdue = findings.filter(f => isOverdue(f, sla, today));
  const ordered = useMemo(() => queueOrder(findings.filter(f => f.status !== 'false-positive'), sla, today), [findings, sla]);
  const shown = ordered.filter(f => !query || `${f.cve} ${f.title} ${f.asset} ${f.owner}`.toLowerCase().includes(query.toLowerCase()));
  const closed = findings.filter(f => !isOpen(f) && f.status !== 'false-positive');
  const slaPct = findings.length ? Math.round(100 * (1 - overdue.length / Math.max(1, open.length + closed.length))) : 100;

  const save = (f: Finding) => {
    const exists = findings.some(x => x.id === f.id);
    const withHist = exists ? { ...f, history: [...f.history, { at: today, what: `Updated - status ${f.status}` }] } : f;
    set({ findings: exists ? findings.map(x => x.id === f.id ? withHist : x) : [withHist, ...findings] });
    setEdit(null); setMsg('Saved.');
  };
  const alert = async () => {
    const due = open.filter(f => { const d = daysLeft(f, sla, today); return d != null && d <= 7; });
    if (!due.length) { setMsg('Nothing due within 7 days. No alerts needed.'); return; }
    if (Capacitor.isNativePlatform()) {
      await LocalNotifications.requestPermissions();
      await LocalNotifications.schedule({ notifications: due.slice(0, 20).map((f, i) => ({ id: 5000 + i, title: `RemedyQueue: ${f.cve}`, body: `${f.asset} - ${priority(f, sla, today).band}, due ${dueDate(f, sla)}`, schedule: { at: new Date(Date.now() + 60000 + i * 1000) } })) });
      setMsg(`Scheduled ${Math.min(20, due.length)} Android notifications.`);
    } else if ('Notification' in window) {
      const p = await Notification.requestPermission();
      if (p === 'granted') due.slice(0, 5).forEach(f => new Notification(`RemedyQueue: ${f.cve}`, { body: `${f.asset} due ${dueDate(f, sla)}` }));
      setMsg(p === 'granted' ? 'Alerts shown.' : 'Notification permission denied by browser.');
    } else setMsg('Notifications not available here; overdue list is on the Queue screen.');
  };

  const card = (f: Finding) => {
    const p = priority(f, sla, today); const dl = daysLeft(f, sla, today);
    return <button key={f.id} className={`card ${severityOf(f.cvss)}`} onClick={() => setEdit({ ...f })}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <span className="cve">{f.cve || 'NO-CVE'}</span>
        <span><span className="score">{p.band} · {p.score}</span></span>
      </div>
      <h4>{f.title || f.cve}</h4>
      <div className="heat"><i style={{ width: p.score + '%' }} /></div>
      <div className="meta"><span>{f.asset}</span><span>CVSS {f.cvss ?? '?'}</span>
        {f.epss != null && <span>EPSS {(f.epss * 100).toFixed(1)}%</span>}
        <span>{f.exposure}</span><span>{f.owner || 'unassigned'}</span></div>
      <div className="row" style={{ marginTop: 8 }}>
        {f.kev && <span className="tag kev">KEV exploited</span>}
        {isOpen(f) && dl != null && dl < 0 && <span className="tag over">Overdue {-dl}d</span>}
        {isOpen(f) && dl != null && dl >= 0 && dl <= 7 && <span className="tag due">Due in {dl}d</span>}
        {!isOpen(f) && <span className="tag ok">{f.status}</span>}
        {f.sample && <span className="tag smp">Sample</span>}
      </div>
    </button>;
  };

  return <div>
    <header className="top">
      <div className="logo"><img src="./icon.svg" alt="" /><div>
        <h1>Remedy<span>Queue</span></h1><p>What to fix first · who owns it · what's overdue</p></div></div>
      <nav>{(['queue', 'board', 'lookup', 'import', 'vault'] as View[]).map(v =>
        <button key={v} className={view === v ? 'on' : ''} onClick={() => setView(v)}>{v === 'vault' ? 'Vault' : v}</button>)}
        <button className="on" onClick={() => setEdit(blank())}>+ Finding</button></nav>
    </header>
    <main className="wrap">
      {msg && <p className="panel small" role="status">{msg} <button className="btn plain" style={{ float: 'right', padding: '2px 10px' }} onClick={() => setMsg('')}>OK</button></p>}

      {view === 'queue' && <>
        <div className="strip">
          <div className="stat"><b>{open.length}</b><span>Open findings</span></div>
          <div className="stat hot"><b>{overdue.length}</b><span>Overdue</span></div>
          <div className="stat"><b>{open.filter(f => priority(f, sla, today).band === 'P1').length}</b><span>P1 - fix now</span></div>
          <div className="stat"><b>{open.filter(f => f.kev).length}</b><span>KEV exploited</span></div>
          <div className="stat"><b>{slaPct}%</b><span>Inside SLA</span></div>
        </div>
        <div className="row noprint" style={{ marginBottom: 14 }}>
          <input style={{ maxWidth: 340 }} placeholder="Search CVE, asset, owner..." value={query} onChange={e => setQuery(e.target.value)} />
          <button className="btn ghost" onClick={alert}>Alert me (due ≤7d)</button>
          <button className="btn plain" onClick={() => window.print()}>Print report</button>
        </div>
        {findings.length === 0 ? <div className="empty">
          <h2>Queue is empty</h2>
          <p>Scanner found 500 holes? Import the CSV, or look up one CVE live - RemedyQueue ranks what to fix first, who owns it, and what is past deadline.</p>
          <div className="row" style={{ justifyContent: 'center' }}>
            <button className="btn" onClick={() => setView('lookup')}>Look up a CVE</button>
            <button className="btn ghost" onClick={() => setView('import')}>Import scanner CSV</button>
            <button className="btn plain" onClick={() => set({ findings: samples() })}>Load labelled samples</button>
          </div></div>
        : <div className="panel"><h2>Priority queue</h2>
            <p className="mut small">Ranked by transparent 100-point heuristic (CVSS + EPSS + KEV + exposure + asset importance). KEV is always P1. False-positives are excluded here but kept in history. Tap a card for the score breakdown.</p>
            {shown.map(card)}{shown.length === 0 && <p className="mut">No matches.</p>}
          </div>}
      </>}

      {view === 'board' && <Board findings={findings} sla={sla} today={today} card={card} />}
      {view === 'lookup' && <Lookup kevIds={st.kevIds} kevChecked={st.kevChecked} kevSource={st.kevSource} kevEntries={st.kevEntries}
        onKev={(ids, when, source, entries) => set({ kevIds: ids, kevChecked: when, kevSource: source, kevEntries: entries })}
        onAdd={(f) => { setEdit(f); }} />}
      {view === 'import' && <Import findings={findings} onImport={rows => { set({ findings: [...rows, ...findings] }); setView('queue'); }} />}
      {view === 'vault' && <Vault st={st} set={set} setMsg={setMsg} />}
      <p className="mut small" style={{ textAlign: 'center' }}>RemedyQueue v0.1.1 · App #005 of the SaaS 200 campaign · local-first, no login · priority score is a heuristic, not a risk verdict</p>
    </main>
    <div className="bottomnav">{(['queue', 'board', 'lookup', 'import', 'vault'] as View[]).map(v =>
      <button key={v} className={view === v ? 'on' : ''} onClick={() => setView(v)}>{v}</button>)}
      <button onClick={() => setEdit(blank())}>+ New</button></div>
    {edit && <Editor f={edit} sla={sla} today={today} onClose={() => setEdit(null)} onSave={save}
      onDelete={id => { set({ findings: findings.filter(x => x.id !== id) }); setEdit(null); }} />}
  </div>;
}

function Board({ findings, sla, today, card }: { findings: Finding[]; sla: SlaPolicy; today: string; card: (f: Finding) => React.ReactNode }) {
  const lanes: [string, Status[]][] = [['New', ['new']], ['Triaged', ['triaged']], ['In progress', ['in-progress']], ['Done / accepted', ['fixed', 'verified', 'risk-accepted']]];
  const open = findings.filter(isOpen);
  const bySev = ['critical', 'high', 'medium', 'low'].map(s => [s, open.filter((f: Finding) => severityOf(f.cvss) === s).length] as const);
  const owners = [...new Set(open.map((f: Finding) => f.owner || 'unassigned'))].map((o): readonly [string, number] => [o, open.filter((f: Finding) => (f.owner || 'unassigned') === o).length]).sort((a, b) => b[1] - a[1]);
  const aging = ['0-7d', '8-30d', '31-90d', '90d+'].map(b => [b, open.filter((f: Finding) => agingBucket(f, today) === b).length] as const);
  const bars = (rows: readonly (readonly [string, number])[], color: string) => rows.map(([k, n]) =>
    <div className="bar-row" key={k}><span style={{ textTransform: 'capitalize' }}>{k}</span>
      <div className="bar"><i style={{ width: (open.length ? 100 * n / open.length : 0) + '%', background: color }} /></div><b>{n}</b></div>);
  return <>
    <div className="panel"><h2>Ops board</h2><div className="grid2">
      <div><h3>Open by severity</h3>{bars(bySev, 'var(--org)')}<h3>Aging (open)</h3>{bars(aging, 'var(--amb)')}</div>
      <div><h3>Owner workload (open)</h3>{owners.length ? bars(owners, 'var(--cyn)') : <p className="mut">No open findings.</p>}</div>
    </div></div>
    <div className="lanes">{lanes.map(([name, sts]) => {
      const rows = queueOrder(findings.filter((f: Finding) => sts.includes(f.status)), sla, today);
      return <section className="lane" key={name}><h3>{name} <i>{rows.length}</i></h3>{rows.map(card)}{!rows.length && <p className="mut small">Empty lane</p>}</section>;
    })}</div>
  </>;
}

function Lookup({ kevIds, kevChecked, kevSource, kevEntries, onKev, onAdd }: { kevIds: string[]; kevChecked: string; kevSource: string; kevEntries: Record<string, { dueDate: string; name: string }>; onKev: (ids: string[], when: string, source: string, entries: Record<string, { dueDate: string; name: string }>) => void; onAdd: (f: Finding) => void }) {
  const [input, setInput] = useState('CVE-2026-138442');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [intel, setIntel] = useState<CveIntel | null>(null);
  const CACHE = 'remedyqueue-intel-cache-v1';
  const fetchKev = async (force = false) => {
    if (!force && kevIds.length && kevChecked >= todayISO()) return { ids: kevIds, entries: kevEntries, when: kevChecked, source: kevSource };
    const r = await fetch(KEV_MIRROR_URL);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const json = await r.json();
    const m = parseKevCatalog(json); const meta = kevCatalogMeta(json);
    const entries: Record<string, { dueDate: string; name: string }> = {};
    m.forEach((v, k) => { entries[k] = { dueDate: v.dueDate, name: v.name }; });
    const when = meta.dateReleased || todayISO();
    const source = `CISA KEV via cisagov GitHub mirror (catalog ${meta.catalogVersion || when})`;
    onKev([...m.keys()], when, source, entries);
    return { ids: [...m.keys()], entries, when, source };
  };
  const run = async (force = false) => {
    const cve = normalizeCve(input);
    if (!cve) { setErr('Enter a CVE ID like CVE-2026-138442.'); return; }
    if (!force) {
      try {
        const cache = JSON.parse(localStorage.getItem(CACHE) || '{}');
        const hit = cache[cve];
        if (hit && Date.now() - hit.at < 86400000) { setIntel(hit.intel); setErr(`Cached result from ${new Date(hit.at).toLocaleString()} (under 24h old). Use Re-check live for fresh data.`); return; }
      } catch {}
    }
    setBusy(true); setErr(''); setIntel(null);
    const notes: string[] = [];
    let nvd: Partial<CveIntel> | null = null, osv: Partial<CveIntel> | null = null;
    try {
      const r = await fetch(`https://services.nvd.nist.gov/rest/json/cves/2.0?cveId=${cve}`);
      if (r.status === 403 || r.status === 429) notes.push('NVD rate limit hit (no API key: 5 requests / 30s). Wait ~30 seconds and re-check.');
      else if (!r.ok) notes.push(`NVD returned HTTP ${r.status}.`);
      else { nvd = parseNvd(await r.json(), cve); if (!nvd) notes.push('NVD has no record for this CVE yet (may be very new or reserved).'); }
    } catch { notes.push('NVD unreachable (offline?).'); }
    if (!nvd || nvd.cvss == null || !nvd.summary) {
      try {
        const r = await fetch(`https://api.osv.dev/v1/vulns/${cve}`);
        if (r.ok) osv = parseOsv(await r.json(), cve);
        else if (r.status !== 404) notes.push(`OSV.dev returned HTTP ${r.status}.`);
      } catch { notes.push('OSV.dev unreachable.'); }
    }
    const out = mergeIntel(cve, nvd, osv);
    try {
      const r = await fetch(`https://api.first.org/data/v1/epss?cve=${cve}`);
      if (r.ok) { const e = parseEpss(await r.json(), cve); out.epss = e.epss; out.epssPercentile = e.percentile; if (e.epss != null) out.sources.push('FIRST EPSS'); }
    } catch { notes.push('EPSS unreachable.'); }
    try {
      const kev = await fetchKev();
      out.kev = kev.ids.includes(cve);
      if (out.kev) { out.kevDue = kev.entries[cve]?.dueDate ?? ''; out.kevName = kev.entries[cve]?.name ?? ''; }
      out.sources.push(kev.source);
    } catch {
      if (kevIds.length) { out.kev = kevIds.includes(cve); out.kevDue = kevEntries[cve]?.dueDate ?? ''; out.kevName = kevEntries[cve]?.name ?? ''; notes.push(`KEV mirror unreachable; using cached catalog (${kevChecked}).`); }
      else notes.push('CISA KEV catalog could not be fetched. Import the KEV JSON below to check locally - KEV status shown as unknown, never guessed.');
    }
    try { const cache = JSON.parse(localStorage.getItem(CACHE) || '{}'); cache[cve] = { at: Date.now(), intel: out }; localStorage.setItem(CACHE, JSON.stringify(cache)); } catch {}
    setIntel(out); setErr(notes.join(' ')); setBusy(false);
  };
  const importKev = async (file: File) => {
    try {
      const json = JSON.parse(await file.text());
      const m = parseKevCatalog(json);
      if (!m.size) { setErr('That file has no KEV vulnerabilities list.'); return; }
      const entries: Record<string, { dueDate: string; name: string }> = {};
      m.forEach((v, k) => { entries[k] = { dueDate: v.dueDate, name: v.name }; });
      onKev([...m.keys()], kevCatalogMeta(json).dateReleased || todayISO(), 'CISA KEV (manual import)', entries);
      setErr(`KEV catalog imported: ${m.size} known-exploited CVEs. Re-run lookup to apply.`);
    } catch { setErr('Could not parse that KEV JSON file.'); }
  };
  return <div className="panel"><h2>Live CVE lookup</h2>
    <p className="mut small">Real public data, no key: NVD (summary + CVSS, all CVEs) first, OSV.dev fills gaps for open-source packages, FIRST EPSS (exploit probability), CISA KEV via cisagov GitHub mirror (known exploited). Nothing is invented - unknown stays unknown.</p>
    <div className="row"><input style={{ maxWidth: 320 }} value={input} onChange={e => setInput(e.target.value)} placeholder="CVE-2026-138442" />
      <button className="btn" disabled={busy} onClick={() => run()}>{busy ? 'Checking...' : 'Look up'}</button>
      <button className="btn ghost" disabled={busy} onClick={() => run(true)}>Re-check live</button></div>
    {err && <p className="small" style={{ color: 'var(--amb)' }}>{err}</p>}
    {intel && <div style={{ marginTop: 14 }}>
      <h3 style={{ margin: '0 0 4px' }}>{intel.cve} {intel.kev && <span className="tag kev">KEV exploited</span>} {intel.kev === false && <span className="tag ok">Not in KEV</span>} {intel.kev === null && <span className="tag due">KEV unknown</span>}</h3>
      <p><b>{intel.kevName || intel.title || 'No summary found in NVD/OSV'}</b></p>
      <p className="mut small">{intel.summary}</p>
      <table><tbody>
        <tr><th>CVSS</th><td>{intel.cvss ?? 'unknown'} {intel.cvssSeverity && <b>{intel.cvssSeverity}</b>} {intel.vector && <span className="mut small">({intel.vector})</span>}</td></tr>
        <tr><th>EPSS</th><td>{intel.epss != null ? `${(intel.epss * 100).toFixed(2)}% probability of exploitation in next 30 days (percentile ${intel.epssPercentile != null ? (intel.epssPercentile * 100).toFixed(1) : '?'})` : 'unknown'}</td></tr>
        <tr><th>KEV due</th><td>{intel.kev ? (intel.kevDue || 'listed, no due date in catalog') : intel.kev === false ? 'not listed' : 'unknown'}</td></tr>
        <tr><th>Published</th><td>{intel.published || 'unknown'}</td></tr>
        {intel.references.length > 0 && <tr><th>References</th><td className="small">{intel.references.slice(0, 3).map(u => <div key={u}><a href={u} target="_blank" rel="noreferrer">{u}</a></div>)}</td></tr>}
        <tr><th>Intel source</th><td className="small">{intel.sources.join(' + ') || 'none'} · checked {todayISO()}</td></tr>
      </tbody></table>
      <p style={{ marginTop: 14 }}><button className="btn" onClick={() => onAdd({ ...blank(), cve: intel.cve, title: intel.kevName || intel.title || intel.cve, cvss: intel.cvss, epss: intel.epss, kev: !!intel.kev, kevDue: intel.kevDue, source: `Live lookup ${intel.sources.join('/')} ${todayISO()}`, evidence: intel.summary })}>Add to queue</button></p>
    </div>}
    <label>CISA KEV catalog</label>
    <p className="mut small">{kevIds.length ? `${kevSource || 'CISA KEV'} · ${kevIds.length} CVEs · catalog date ${kevChecked}` : 'Not fetched yet - first lookup downloads it (~2 MB) and caches on-device.'} <button className="btn ghost" onClick={async () => { try { const k = await fetchKev(true); setErr(`KEV catalog refreshed: ${k.ids.length} CVEs, catalog date ${k.when}.`); } catch { setErr('KEV mirror unreachable (offline?). Cached/imported catalog still usable.'); } }}>Refresh KEV catalog</button></p>
    <label>Or import CISA KEV catalog JSON manually (fallback)</label>
    <input type="file" accept=".json" onChange={e => e.target.files?.[0] && importKev(e.target.files[0])} />
  </div>;
}

function Import({ findings, onImport }: { findings: Finding[]; onImport: (rows: Finding[]) => void }) {
  const [text, setText] = useState('');
  const [preview, setPreview] = useState<{ rows: Finding[]; skipped: string[] } | null>(null);
  return <div className="panel"><h2>Import scanner CSV</h2>
    <p className="mut small">Paste a scanner export (columns like CVE, Host, CVSS, Owner, First Seen, Status are auto-mapped). Dry-run first; duplicates (same CVE + asset) are skipped, history preserved. Enrichment never overwrites your manual values.</p>
    <textarea rows={8} value={text} onChange={e => setText(e.target.value)} placeholder={'CVE,Host,CVSS,Owner,First Seen,Status\nCVE-2021-44228,web-prod-01,10.0,Platform,2026-12-20,open'} />
    <div className="row" style={{ marginTop: 12 }}>
      <button className="btn ghost" onClick={() => setPreview(findingsFromCsv(text, findings))}>Dry-run preview</button>
      <input type="file" accept=".csv,.txt" style={{ maxWidth: 260 }} onChange={async e => { const f = e.target.files?.[0]; if (f) setText(await f.text()); }} />
    </div>
    {preview && <div style={{ marginTop: 14 }}>
      <p><b>{preview.rows.length}</b> new findings, <b>{preview.skipped.length}</b> skipped.</p>
      {preview.skipped.slice(0, 8).map((s, i) => <p key={i} className="mut small">{s}</p>)}
      {preview.rows.slice(0, 8).map(f => <p key={f.id} className="small">{f.cve} · {f.asset} · CVSS {f.cvss ?? '?'} · {f.owner || 'unassigned'}</p>)}
      {preview.rows.length > 0 && <button className="btn" onClick={() => onImport(preview.rows)}>Import {preview.rows.length} findings</button>}
    </div>}
  </div>;
}

function Vault({ st, set, setMsg }: { st: State; set: (p: Partial<State>) => void; setMsg: (s: string) => void }) {
  const { findings, sla } = st;
  const num = (k: keyof SlaPolicy) => <input type="number" min={1} value={sla[k]} onChange={e => set({ sla: { ...sla, [k]: Math.max(1, Number(e.target.value) || 1) } })} />;
  return <>
    <div className="panel"><h2>SLA policy (calendar days from discovery)</h2>
      <p className="mut small">Recommended defaults - Critical 7, High 14, Medium 30, Low 90; KEV findings target 3 days. Not a compliance standard. Changing policy recalculates due dates; enrichment never silently moves them.</p>
      <div className="grid2">
        <div><label>Critical</label>{num('critical')}</div><div><label>High</label>{num('high')}</div>
        <div><label>Medium</label>{num('medium')}</div><div><label>Low</label>{num('low')}</div>
      </div></div>
    <div className="panel"><h2>Data vault</h2>
      <p className="mut small">Everything stays on this device. No login, no cloud, no scanning - RemedyQueue tracks remediation, it does not find vulnerabilities.</p>
      <div className="row">
        <button className="btn ghost" onClick={() => download('remedyqueue-backup.json', JSON.stringify(st, null, 2), 'application/json')}>JSON backup</button>
        <button className="btn ghost" onClick={() => download('remedyqueue-findings.csv', findingsToCsv(queueOrder(findings, sla), sla), 'text/csv')}>CSV export</button>
        <button className="btn plain" onClick={() => window.print()}>Printable report (overdue first)</button>
      </div>
      <label>Restore JSON backup</label>
      <input type="file" accept=".json" onChange={async e => { const f = e.target.files?.[0]; if (!f) return;
        try { const s = JSON.parse(await f.text()); if (!Array.isArray(s.findings)) throw 0; set({ findings: s.findings, sla: s.sla ?? DEFAULT_SLA }); setMsg('Backup restored.'); }
        catch { setMsg('That is not a RemedyQueue backup.'); } }} />
      <div className="row" style={{ marginTop: 16 }}>
        <button className="btn plain" onClick={() => set({ findings: [...samples(), ...findings] })}>Add labelled samples</button>
        <button className="btn plain" onClick={() => set({ findings: findings.filter(f => !f.sample) })}>Clear samples</button>
        <button className="btn plain" onClick={() => { if (confirm('Delete ALL findings on this device?')) set({ findings: [] }); }}>Clear everything</button>
      </div>
      <p className="mut small">Privacy: CVE lookups send only the CVE ID to NVD / OSV.dev / FIRST, and fetch the CISA KEV catalog via the cisagov GitHub mirror. Asset names, owners and notes never leave the device.</p>
    </div>
  </>;
}

function Editor({ f, sla, today, onClose, onSave, onDelete }: { f: Finding; sla: SlaPolicy; today: string; onClose: () => void; onSave: (f: Finding) => void; onDelete: (id: string) => void }) {
  const [d, setD] = useState(f);
  const up = (p: Partial<Finding>) => setD(x => ({ ...x, ...p }));
  const p = priority(d, sla, today); const dl = daysLeft(d, sla, today);
  return <div className="drawer" onClick={onClose}><div className="sheet" onClick={e => e.stopPropagation()}>
    <div className="row" style={{ justifyContent: 'space-between' }}>
      <h2 style={{ fontFamily: 'var(--cond)', textTransform: 'uppercase', letterSpacing: '.08em', margin: 0 }}>{d.cve || 'New finding'}</h2>
      <button className="btn plain" onClick={onClose}>Close</button></div>
    <div className="panel" style={{ marginTop: 14 }}>
      <b className="score">{p.band} · {p.score}/100</b> <span className="mut small">why urgent: {p.why}</span>
      {p.parts.map(x => <div className="bar-row" key={x.label}><span className="small">{x.label}</span>
        <div className="bar"><i style={{ width: (x.points * 4) + '%', background: 'var(--org)' }} /></div><b>+{x.points}</b></div>)}
      <p className="small">Due <b>{dueDate(d, sla) || '-'}</b>{dl != null && isOpen(d) ? dl < 0 ? <span className="err"> - overdue {-dl}d</span> : ` - ${dl}d left` : ''} · source: {d.source}</p>
    </div>
    <div className="grid2">
      <div><label>CVE ID</label><input value={d.cve} onChange={e => up({ cve: e.target.value.toUpperCase() })} placeholder="CVE-2021-44228" /></div>
      <div><label>Asset / host</label><input value={d.asset} onChange={e => up({ asset: e.target.value })} placeholder="web-prod-01" /></div>
    </div>
    <label>Title</label><input value={d.title} onChange={e => up({ title: e.target.value })} />
    <div className="grid2">
      <div><label>CVSS (blank = unknown)</label><input type="number" step="0.1" min={0} max={10} value={d.cvss ?? ''} onChange={e => up({ cvss: e.target.value === '' ? null : Number(e.target.value) })} /></div>
      <div><label>EPSS 0-1 (blank = unknown)</label><input type="number" step="0.01" min={0} max={1} value={d.epss ?? ''} onChange={e => up({ epss: e.target.value === '' ? null : Number(e.target.value) })} /></div>
      <div><label>Exposure</label><select value={d.exposure} onChange={e => up({ exposure: e.target.value as Finding['exposure'] })}>
        <option value="internet">Internet-facing</option><option value="internal">Internal</option><option value="isolated">Isolated</option></select></div>
      <div><label>Asset importance</label><select value={d.importance} onChange={e => up({ importance: e.target.value as Finding['importance'] })}>
        <option value="critical">Critical</option><option value="high">High</option><option value="normal">Normal</option></select></div>
      <div><label>Owner</label><input value={d.owner} onChange={e => up({ owner: e.target.value })} placeholder="Platform team" /></div>
      <div><label>Status</label><select value={d.status} onChange={e => up({ status: e.target.value as Status })}>
        {['new', 'triaged', 'in-progress', 'fixed', 'verified', 'risk-accepted', 'false-positive'].map(s => <option key={s} value={s}>{s}</option>)}</select></div>
      <div><label>Discovered</label><input type="date" value={d.discovered} onChange={e => up({ discovered: e.target.value })} /></div>
      <div><label>Due override (blank = SLA policy)</label><input type="date" value={d.dueOverride} onChange={e => up({ dueOverride: e.target.value })} /></div>
    </div>
    <label><input type="checkbox" style={{ width: 'auto' }} checked={d.kev} onChange={e => up({ kev: e.target.checked })} /> In CISA KEV (known exploited)</label>
    <label>Fix / version</label><input value={d.fix} onChange={e => up({ fix: e.target.value })} placeholder="Upgrade log4j-core to 2.17.1+" />
    <label>Evidence / notes</label><textarea rows={3} value={d.evidence} onChange={e => up({ evidence: e.target.value })} />
    <div className="row" style={{ marginTop: 18 }}>
      <button className="btn" onClick={() => onSave(d)}>Save finding</button>
      <button className="btn plain" onClick={() => { if (confirm('Delete this finding?')) onDelete(d.id); }}>Delete</button>
    </div>
    {d.history.length > 0 && <><label>History</label>{[...d.history].reverse().map((h, i) => <p key={i} className="mut small">{h.at} - {h.what}</p>)}</>}
  </div></div>;
}
