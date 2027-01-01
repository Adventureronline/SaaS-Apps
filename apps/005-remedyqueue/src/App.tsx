import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import { CveIntel, DEFAULT_SLA, Finding, SlaPolicy, Status, agingBucket, applyIntel, bulkRefreshPlan, daysLeft, dueDate, effectiveStatus, findingsFromImport, findingsToCsv, isOpen, isOverdue, mergeRealFindings, normalizeCve, KEV_MIRROR_URL, kevCatalogMeta, mergeIntel, parseBackup, parseEpss, parseKevCatalog, parseNvd, parseOsv, priority, queueOrder, queueStats, riskAcceptanceState, samples, sanitizeFinding, serializeBackup, severityBand, isValidDate, todayISO } from './lib';

const KEY = 'remedyqueue-v1';
type View = 'queue' | 'board' | 'lookup' | 'import' | 'vault';
interface State { findings: Finding[]; sla: SlaPolicy; kevChecked: string; kevFetched: string; kevIds: string[]; kevSource: string; kevEntries: Record<string, { dueDate: string; name: string }> }
const emptyState = (): State => ({ findings: [], sla: DEFAULT_SLA, kevChecked: '', kevFetched: '', kevIds: [], kevSource: '', kevEntries: {} });
const saneSla = (v: any): SlaPolicy => ({ ...DEFAULT_SLA, ...(v && typeof v === 'object' ? Object.fromEntries(
  Object.entries(v).filter(([k, n]) => k in DEFAULT_SLA && typeof n === 'number' && n >= 1 && n <= 3650)) : {}) });
const load = (): State => {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || '');
    if (Array.isArray(s?.findings)) return { ...emptyState(), findings: s.findings.map(sanitizeFinding).filter((f: Finding | null): f is Finding => !!f),
      sla: saneSla(s.sla), kevChecked: String(s.kevChecked ?? ''), kevFetched: String(s.kevFetched ?? ''),
      kevIds: Array.isArray(s.kevIds) ? s.kevIds.filter((x: any) => typeof x === 'string') : [],
      kevSource: String(s.kevSource ?? ''), kevEntries: s.kevEntries && typeof s.kevEntries === 'object' ? s.kevEntries : {} };
  } catch {}
  return emptyState();
};
const fetchT = (url: string, ms = 20000) => fetch(url, { signal: AbortSignal.timeout(ms) });
const blank = (): Finding => ({ id: 'f' + Math.random().toString(36).slice(2, 9), cve: '', title: '', asset: '', cvss: null, epss: null, kev: false, kevDue: '', exposure: 'internal', importance: 'normal', owner: '', status: 'new', discovered: todayISO(), dueOverride: '', fix: '', evidence: '', source: 'Manual', history: [{ at: todayISO(), what: 'Created' }] });
const download = (name: string, text: string, type = 'text/plain') => { const a = document.createElement('a'); const u = URL.createObjectURL(new Blob([text], { type })); a.href = u; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(u), 4000); };
const INTEL_CACHE = 'remedyqueue-intel-cache-v1';
interface KevCtx { ids: string[]; entries: Record<string, { dueDate: string; name: string }>; checked: string; fetched: string; source: string }
async function ensureKev(ctx: KevCtx, force = false): Promise<KevCtx> {
  if (!force && ctx.ids.length && ctx.fetched >= todayISO()) return ctx;
  const r = await fetchT(KEV_MIRROR_URL, 30000);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const json = await r.json();
  const m = parseKevCatalog(json); const meta = kevCatalogMeta(json);
  const entries: Record<string, { dueDate: string; name: string }> = {};
  m.forEach((v, k) => { entries[k] = { dueDate: v.dueDate, name: v.name }; });
  const when = meta.dateReleased || todayISO();
  return { ids: [...m.keys()], entries, checked: when, fetched: todayISO(),
    source: `CISA KEV via cisagov GitHub mirror (catalog ${meta.catalogVersion || when})` };
}
// Existing live lookup, shared by single Lookup and bulk refresh:
// NVD first, OSV fills gaps, FIRST EPSS, CISA KEV. Unknown stays unknown.
async function fetchIntel(cve: string, kevIn: KevCtx): Promise<{ intel: CveIntel; notes: string[]; kev: KevCtx }> {
  const notes: string[] = [];
  let nvd: Partial<CveIntel> | null = null, osv: Partial<CveIntel> | null = null;
  try {
    const r = await fetchT(`https://services.nvd.nist.gov/rest/json/cves/2.0?cveId=${cve}`);
    if (r.status === 403 || r.status === 429) notes.push('NVD rate limit hit (no API key: 5 requests / 30s). Wait ~30 seconds and re-check.');
    else if (!r.ok) notes.push(`NVD returned HTTP ${r.status}.`);
    else { nvd = parseNvd(await r.json(), cve); if (!nvd) notes.push('NVD has no record for this CVE yet (may be very new or reserved).'); }
  } catch { notes.push('NVD unreachable (offline?).'); }
  if (!nvd || nvd.cvss == null || !nvd.summary) {
    try {
      const r = await fetchT(`https://api.osv.dev/v1/vulns/${cve}`);
      if (r.ok) osv = parseOsv(await r.json(), cve);
      else if (r.status !== 404) notes.push(`OSV.dev returned HTTP ${r.status}.`);
    } catch { notes.push('OSV.dev unreachable.'); }
  }
  const out = mergeIntel(cve, nvd, osv);
  try {
    const r = await fetchT(`https://api.first.org/data/v1/epss?cve=${cve}`);
    if (r.ok) { const e = parseEpss(await r.json(), cve); out.epss = e.epss; out.epssPercentile = e.percentile;
      if (e.epss != null) out.sources.push('FIRST EPSS'); else notes.push('EPSS has no score for this CVE yet (shown unknown).'); }
    else notes.push(`EPSS returned HTTP ${r.status} (shown unknown).`);
  } catch { notes.push('EPSS unreachable.'); }
  let kev = kevIn;
  try {
    kev = await ensureKev(kevIn);
    out.kev = kev.ids.includes(cve);
    if (out.kev) { out.kevDue = kev.entries[cve]?.dueDate ?? ''; out.kevName = kev.entries[cve]?.name ?? ''; }
    out.sources.push(kev.source);
  } catch {
    if (kevIn.ids.length) { out.kev = kevIn.ids.includes(cve); out.kevDue = kevIn.entries[cve]?.dueDate ?? ''; out.kevName = kevIn.entries[cve]?.name ?? ''; notes.push(`KEV mirror unreachable; using cached catalog (${kevIn.checked}).`); }
    else notes.push('CISA KEV catalog could not be fetched. Import the KEV JSON below to check locally - KEV status shown as unknown, never guessed.');
  }
  return { intel: out, notes, kev };
}
const cachedIntel = (cve: string): CveIntel | null => {
  try { const hit = JSON.parse(localStorage.getItem(INTEL_CACHE) || '{}')[cve];
    return hit && Date.now() - hit.at < 86400000 ? hit.intel : null; } catch { return null; }
};
const cacheIntel = (intel: CveIntel) => {
  if (!(intel.summary || intel.cvss != null || intel.epss != null || intel.kev != null)) return;
  try { const cache = JSON.parse(localStorage.getItem(INTEL_CACHE) || '{}');
    cache[intel.cve] = { at: Date.now(), intel }; localStorage.setItem(INTEL_CACHE, JSON.stringify(cache)); } catch {}
};

export default function App() {
  const [st, setSt] = useState<State>(load);
  const [view, setView] = useState<View>('queue');
  const [edit, setEdit] = useState<Finding | null>(null);
  const [query, setQuery] = useState('');
  const [msg, setMsg] = useState('');
  const { findings, sla } = st;
  useEffect(() => { try { localStorage.setItem(KEY, JSON.stringify(st)); } catch { setMsg('Could not save on this device (storage full?). Export a JSON backup from Vault now.'); } }, [st]);
  const set = (p: Partial<State>) => setSt(s => ({ ...s, ...p }));
  const today = todayISO();
  const stats = queueStats(findings, sla, today); // real findings only - samples never in totals
  const open = findings.filter(f => !f.sample && isOpen(f, today));
  const overdue = findings.filter(f => !f.sample && isOverdue(f, sla, today));
  const ordered = useMemo(() => queueOrder(findings.filter(f => f.status !== 'false-positive'), sla, today), [findings, sla]);
  const shown = ordered.filter(f => !query || `${f.cve} ${f.title} ${f.asset} ${f.owner} ${f.package ?? ''}`.toLowerCase().includes(query.toLowerCase()));
  const slaPct = stats.slaPct;
  const [refreshing, setRefreshing] = useState('');
  const cancelRefresh = useRef(false);

  const save = (f: Finding) => {
    const exists = findings.some(x => x.id === f.id);
    const withHist = exists ? { ...f, history: [...f.history, { at: today, what: `Updated - status ${f.status}` }] } : f;
    const cleared = !exists && !f.sample && findings.some(x => x.sample);
    set({ findings: exists ? findings.map(x => x.id === f.id ? withHist : x) : mergeRealFindings(findings, [withHist]) });
    setEdit(null); setMsg(cleared ? 'Saved. SAMPLE data cleared - this is your real queue now.' : 'Saved.');
  };
  const bulkRefresh = async () => {
    const plan = bulkRefreshPlan(findings);
    if (!plan.cves.length) { setMsg('No real findings with a CVE ID to refresh. Samples are never refreshed.'); return; }
    cancelRefresh.current = false;
    if (findings.some(f => f.sample)) set({ findings: findings.filter(f => !f.sample) }); // first real live-check clears SAMPLE
    let kev: KevCtx = { ids: st.kevIds, entries: st.kevEntries, checked: st.kevChecked, fetched: st.kevFetched, source: st.kevSource };
    let updated = 0, unknown = 0, firstLive = true;
    for (let i = 0; i < plan.cves.length; i++) {
      if (cancelRefresh.current) break;
      const cve = plan.cves[i];
      setRefreshing(`Refreshing intel ${i + 1}/${plan.cves.length}: ${cve} (NVD rate limit - spaced out, cached results reused)`);
      let intel = cachedIntel(cve);
      if (!intel) {
        if (!firstLive) await new Promise(r => setTimeout(r, 6500)); // NVD no-key: 5 req / 30s
        firstLive = false;
        const res = await fetchIntel(cve, kev); intel = res.intel; kev = res.kev; cacheIntel(intel);
      }
      let touched = 0;
      setSt(prev => ({ ...prev, kevIds: kev.ids, kevEntries: kev.entries, kevChecked: kev.checked,
        kevFetched: kev.fetched, kevSource: kev.source,
        findings: prev.findings.map(f => { const u = applyIntel(f, intel!, today); if (u) touched++; return u ?? f; }) }));
      if (touched) updated += touched; else unknown++;
    }
    setRefreshing('');
    setMsg(`Bulk intel refresh ${cancelRefresh.current ? 'cancelled' : 'done'}: ${updated} finding(s) updated with source + checked date, ${unknown} CVE(s) returned no usable intel (left unchanged, unknown stays unknown)${plan.remaining ? `, ${plan.remaining} more CVE(s) beyond the 50-per-run cap - run again` : ''}.`);
  };
  const alert = async () => {
    const due = open.filter(f => { const d = daysLeft(f, sla, today); return d != null && d <= 7; });
    if (!due.length) { setMsg('Nothing due within 7 days. No alerts needed.'); return; }
    if (Capacitor.isNativePlatform()) {
      const perm = await LocalNotifications.requestPermissions();
      if (perm.display !== 'granted') { setMsg('Notification permission not granted; overdue list stays on the Queue screen.'); return; }
      await LocalNotifications.schedule({ notifications: due.slice(0, 20).map((f, i) => ({ id: 5000 + i, title: `RemedyQueue: ${f.cve}`, body: `${f.asset} - ${priority(f, sla, today).band}, due ${dueDate(f, sla)}`, schedule: { at: new Date(Date.now() + 60000 + i * 1000) } })) });
      setMsg(`Scheduled ${Math.min(20, due.length)} Android notifications for about a minute from now (a nudge, not a due-date alarm).`);
    } else if ('Notification' in window) {
      const p = await Notification.requestPermission();
      if (p === 'granted') due.slice(0, 5).forEach(f => new Notification(`RemedyQueue: ${f.cve}`, { body: `${f.asset} due ${dueDate(f, sla)}` }));
      setMsg(p === 'granted' ? 'Alerts shown.' : 'Notification permission denied by browser.');
    } else setMsg('Notifications not available here; overdue list is on the Queue screen.');
  };

  const card = (f: Finding) => {
    const p = priority(f, sla, today); const dl = daysLeft(f, sla, today);
    const ra = riskAcceptanceState(f, today); const eff = effectiveStatus(f, today);
    return <button type="button" key={f.id} className={`card ${severityBand(f.cvss)} band-${p.band.toLowerCase()}`} onClick={() => setEdit({ ...f })} aria-label={`${f.cve || f.title} on ${f.asset}, ${p.band}, score ${p.score}`}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <span className="cve">{f.cve || 'NO-CVE'}</span>
        <span><span className="score">{p.band} · {p.score}</span></span>
      </div>
      <span className="card-title">{f.title || f.cve}</span>
      <div className="heat"><i style={{ width: p.score + '%' }} /></div>
      <div className="meta"><span>{f.asset}</span>
        {f.package && <span>{f.package}{f.installedVersion ? ` ${f.installedVersion}` : ''}{f.fixedVersion ? ` → ${f.fixedVersion}` : ''}</span>}
        <span>CVSS {f.cvss ?? 'unknown'}{f.cvss == null && f.scannerSeverity ? ` (scanner: ${f.scannerSeverity})` : ''}</span>
        <span>EPSS {f.epss != null ? (f.epss * 100).toFixed(1) + '%' : 'unknown'}</span>
        <span>{f.exposure}</span><span>{f.owner || 'unassigned'}</span>
        <span>{eff}{ra === 'expired' ? ' (acceptance expired)' : ''}</span>{isOpen(f, today) && <span>due {dueDate(f, sla) || '?'}</span>}
        {f.intelCheckedAt && <span>intel {f.intelSource} · checked {f.intelCheckedAt}</span>}</div>
      <div className="row" style={{ marginTop: 8 }}>
        {f.kev && <span className="tag kev">KEV exploited</span>}
        {isOpen(f, today) && dl != null && dl < 0 && <span className="tag over">Overdue {-dl}d</span>}
        {isOpen(f, today) && dl != null && dl >= 0 && dl <= 7 && <span className="tag due">Due in {dl}d</span>}
        {ra === 'expired' && <span className="tag over">Risk acceptance expired {f.riskAcceptedUntil} - reopened</span>}
        {ra === 'no-expiry' && <span className="tag due">Risk-accepted with no expiry - set a review date</span>}
        {ra === 'active' && <span className="tag ok">Risk accepted until {f.riskAcceptedUntil}</span>}
        {!isOpen(f, today) && ra !== 'active' && <span className="tag ok">{eff}</span>}
        {f.sample && <span className="tag smp">SAMPLE - fictional asset</span>}
      </div>
    </button>;
  };

  return <div>
    <header className="top">
      <div className="logo"><img src="./icon.svg" alt="" /><div>
        <h1>Remedy<span>Queue</span></h1><p>What to fix first · who owns it · what's overdue</p></div></div>
      <nav>{(['queue', 'board', 'lookup', 'import', 'vault'] as View[]).map(v =>
        <button key={v} className={view === v ? 'on' : ''} onClick={() => setView(v)}>{v === 'vault' ? 'Vault' : v}</button>)}
        <button className="add" onClick={() => setEdit(blank())}>+ Finding</button></nav>
    </header>
    <main className="wrap">
      {msg && <p className="panel small" role="status">{msg} <button className="btn plain" style={{ float: 'right', padding: '2px 10px' }} onClick={() => setMsg('')}>OK</button></p>}

      {view === 'queue' && <>
        <div className="strip">
          <div className="stat"><b>{stats.open}</b><span>Open findings (real)</span></div>
          <div className="stat hot"><b>{stats.overdue}</b><span>Overdue</span></div>
          <div className="stat"><b>{stats.p1}</b><span>P1 - fix now</span></div>
          <div className="stat"><b>{stats.kev}</b><span>KEV exploited</span></div>
          <div className="stat"><b>{slaPct == null ? '—' : slaPct + '%'}</b><span>Open inside SLA{slaPct == null ? ' (no real findings)' : ''}</span></div>
        </div>
        <div className="row noprint" style={{ marginBottom: 14 }}>
          <input style={{ maxWidth: 340 }} placeholder="Search CVE, asset, owner..." value={query} onChange={e => setQuery(e.target.value)} />
          <button className="btn ghost" onClick={alert}>Notify me now (due/overdue ≤7d)</button>
          {!refreshing
            ? <button className="btn ghost" onClick={bulkRefresh}>Refresh intel for all real CVEs</button>
            : <button className="btn plain" onClick={() => { cancelRefresh.current = true; }}>Cancel refresh</button>}
          {refreshing && <span className="mut small" role="status">{refreshing}</span>}
          <button className="btn plain" onClick={() => window.print()}>Print report</button>
        </div>
        {findings.length === 0 ? <div className="empty">
          <h2>Start here - 3 steps</h2>
          <ol className="steps">
            <li><b>Add findings</b> - look up one CVE live, import a scanner report (Trivy / Grype / Snyk / SARIF / CSV), or tap + Finding.</li>
            <li><b>Set owner + exposure</b> on each card (internet-facing counts more).</li>
            <li><b>Work the queue top-down</b> - P1 and overdue first; the SLA clock shows what is past deadline.</li>
          </ol>
          <p className="mut small">RemedyQueue tracks remediation; it does not scan anything. Data stays on this device.</p>
          <div className="row" style={{ justifyContent: 'center' }}>
            <button className="btn" onClick={() => setView('lookup')}>Look up a CVE</button>
            <button className="btn ghost" onClick={() => setView('import')}>Import scanner report</button>
            <button className="btn plain" onClick={() => set({ findings: samples() })}>Load labelled SAMPLE queue</button>
          </div></div>
        : <>{findings.some(f => f.sample) && <p className="panel small sample-banner" role="note">
            <b>SAMPLE data present</b> ({findings.filter(f => f.sample).length} findings, fictional assets/owners, dates relative to today).
            Real CVEs, but EPSS is left unknown - use Lookup for current intel. Samples are excluded from every total above and clear automatically on your first real import, add or bulk refresh.
            <button className="btn plain" style={{ float: 'right', padding: '2px 10px' }} onClick={() => set({ findings: findings.filter(f => !f.sample) })}>Clear samples</button></p>}
          {(stats.expiredAcceptances > 0 || stats.noExpiryAcceptances > 0) && <p className="panel small" role="alert">
            <b>Risk acceptance needs review:</b> {stats.expiredAcceptances} expired (reopened into the queue)
            {stats.noExpiryAcceptances > 0 ? `, ${stats.noExpiryAcceptances} with no expiry date set` : ''}. Tap the card to extend with a new expiry or work the fix.</p>}
          <div className="panel"><h2>Priority queue</h2>
            <p className="mut small">Ranked by transparent 100-point heuristic (CVSS + EPSS + KEV + exposure + asset importance). KEV is always P1; unknown CVSS/EPSS floors the band (never sinks to P4). False-positives are excluded here but kept in history. Tap a card for the score breakdown.</p>
            {shown.map(card)}{shown.length === 0 && <p className="mut">No matches.</p>}
          </div></>}
      </>}

      {view === 'board' && <Board findings={findings} sla={sla} today={today} card={card} />}
      {view === 'lookup' && <Lookup kevIds={st.kevIds} kevChecked={st.kevChecked} kevFetched={st.kevFetched} kevSource={st.kevSource} kevEntries={st.kevEntries}
        onKev={(ids, when, source, entries) => set({ kevIds: ids, kevChecked: when, kevFetched: today, kevSource: source, kevEntries: entries })}
        onAdd={(f) => { setEdit(f); }} />}
      {view === 'import' && <Import findings={findings} onImport={rows => { const cleared = rows.some(r => !r.sample) && findings.some(f => f.sample); set({ findings: mergeRealFindings(findings, rows) }); setView('queue'); setMsg(`Imported ${rows.length} finding(s)${cleared ? ' - SAMPLE data cleared' : ''}.`); }} />}
      {view === 'vault' && <Vault st={st} set={set} setMsg={setMsg} />}
      <section className="print-report" aria-hidden="true">
        <h2>RemedyQueue report - {today} (overdue first)</h2>
        <p>{stats.open} open · {stats.overdue} overdue · {stats.kev} KEV · {slaPct == null ? 'SLA % unknown (no real findings)' : slaPct + '% of open inside SLA'} (real findings only){stats.sampleCount ? ` · ${stats.sampleCount} SAMPLE rows below are labelled and excluded from these totals` : ''}</p>
        <table><thead><tr><th>CVE / title</th><th>Asset</th><th>Band</th><th>Owner</th><th>Status</th><th>Due</th></tr></thead>
        <tbody>{[...findings].filter(f => f.status !== 'false-positive').sort((a, b) =>
          Number(isOverdue(b, sla, today)) - Number(isOverdue(a, sla, today)) ||
          (daysLeft(a, sla, today) ?? 9999) - (daysLeft(b, sla, today) ?? 9999)).map(f =>
          <tr key={f.id}><td>{f.sample ? 'SAMPLE ' : ''}{f.cve || f.title}</td><td>{f.asset}</td>
          <td>{priority(f, sla, today).band} {priority(f, sla, today).score}</td><td>{f.owner || 'unassigned'}</td>
          <td>{effectiveStatus(f, today)}</td><td>{dueDate(f, sla)}{isOverdue(f, sla, today) ? ' OVERDUE' : ''}</td></tr>)}</tbody></table>
      </section>
      <p className="mut small noprint" style={{ textAlign: 'center' }}>RemedyQueue · App #005 of the SaaS 200 campaign · local-first, no login · priority score is a heuristic, not a risk verdict · downloads are the v0.3.0 release; this source may be ahead of it</p>
    </main>
    <div className="bottomnav">{(['queue', 'board', 'lookup', 'import', 'vault'] as View[]).map(v =>
      <button key={v} className={view === v ? 'on' : ''} onClick={() => setView(v)}>{v}</button>)}
      <button onClick={() => setEdit(blank())}>+ New</button></div>
    {edit && <Editor f={edit} sla={sla} today={today} onClose={() => setEdit(null)} onSave={save}
      onDelete={id => { set({ findings: findings.filter(x => x.id !== id) }); setEdit(null); }} />}
  </div>;
}

function Board({ findings, sla, today, card }: { findings: Finding[]; sla: SlaPolicy; today: string; card: (f: Finding) => React.ReactNode }) {
  const lanes: [string, Status[]][] = [['New', ['new']], ['Triaged', ['triaged']], ['In progress', ['in-progress']], ['Done / accepted', ['fixed', 'verified', 'risk-accepted']], ['False positive', ['false-positive']]];
  const open = findings.filter(f => !f.sample && isOpen(f, today)); // real only in totals
  const bySev = ['critical', 'high', 'medium', 'low', 'none', 'unknown'].map(s => [s, open.filter((f: Finding) => severityBand(f.cvss) === s).length] as const);
  const owners = [...new Set(open.map((f: Finding) => f.owner || 'unassigned'))].map((o): readonly [string, number] => [o, open.filter((f: Finding) => (f.owner || 'unassigned') === o).length]).sort((a, b) => b[1] - a[1]);
  const aging = ['0-7d', '8-30d', '31-90d', '90d+'].map(b => [b, open.filter((f: Finding) => agingBucket(f, today) === b).length] as const);
  const bars = (rows: readonly (readonly [string, number])[], color: string) => rows.map(([k, n]) =>
    <div className="bar-row" key={k}><span style={{ textTransform: 'capitalize' }}>{k}</span>
      <div className="bar"><i style={{ width: (open.length ? 100 * n / open.length : 0) + '%', background: color }} /></div><b>{n}</b></div>);
  return <>
    <div className="panel"><h2>Ops board</h2><p className="mut small">Counts are real findings only; SAMPLE cards are labelled and excluded. Expired risk acceptances sit back in Triaged.</p><div className="grid2">
      <div><h3>Open by severity</h3>{bars(bySev, 'var(--org)')}<h3>Aging (open)</h3>{bars(aging, 'var(--amb)')}</div>
      <div><h3>Owner workload (open)</h3>{owners.length ? bars(owners, 'var(--cyn)') : <p className="mut">No open findings.</p>}</div>
    </div></div>
    <div className="lanes">{lanes.map(([name, sts]) => {
      const rows = queueOrder(findings.filter((f: Finding) => sts.includes(effectiveStatus(f, today))
        || (name === 'Done / accepted' && riskAcceptanceState(f, today) === 'no-expiry')), sla, today);
      const real = rows.filter(f => !f.sample).length, smp = rows.length - real;
      return <section className="lane" key={name}><h3>{name} <i>{real}{smp ? ` (+${smp} sample)` : ''}</i></h3>{rows.map(card)}{!rows.length && <p className="mut small">Empty lane</p>}</section>;
    })}</div>
  </>;
}

function Lookup({ kevIds, kevChecked, kevFetched, kevSource, kevEntries, onKev, onAdd }: { kevIds: string[]; kevChecked: string; kevFetched: string; kevSource: string; kevEntries: Record<string, { dueDate: string; name: string }>; onKev: (ids: string[], when: string, source: string, entries: Record<string, { dueDate: string; name: string }>) => void; onAdd: (f: Finding) => void }) {
  const [input, setInput] = useState('CVE-2024-6387');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [intel, setIntel] = useState<CveIntel | null>(null);
  const kevCtx: KevCtx = { ids: kevIds, entries: kevEntries, checked: kevChecked, fetched: kevFetched, source: kevSource };
  const pushKev = (k: KevCtx) => { if (k !== kevCtx) onKev(k.ids, k.checked, k.source, k.entries); };
  const fetchKev = async (force = false) => { const k = await ensureKev(kevCtx, force); pushKev(k); return k; };
  const run = async (force = false) => {
    const cve = normalizeCve(input);
    if (!cve) { setErr('That is not a CVE ID. Use the form CVE-YYYY-NNNN, e.g. CVE-2024-6387. Nothing was sent anywhere.'); setIntel(null); return; }
    if (!force) {
      const hit = cachedIntel(cve);
      if (hit) { setIntel(hit); setErr('Cached result (under 24h old). Use Re-check live for fresh data.'); return; }
    }
    setBusy(true); setErr(''); setIntel(null);
    const { intel: out, notes, kev } = await fetchIntel(cve, kevCtx);
    pushKev(kev); cacheIntel(out);
    if (!(out.summary || out.cvss != null || out.epss != null || out.kev != null))
      notes.push('No source returned data - check the ID and connection, then re-check. Nothing was cached.');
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
    <div className="row"><input style={{ maxWidth: 320 }} value={input} onChange={e => setInput(e.target.value)} placeholder="CVE-2024-6387" aria-label="CVE ID" />
      <button className="btn" disabled={busy} onClick={() => run()}>{busy ? 'Checking...' : 'Look up'}</button>
      <button className="btn ghost" disabled={busy} onClick={() => run(true)}>Re-check live</button></div>
    <div className="row" style={{ marginTop: 8 }}><span className="mut small">Try:</span>
      {[['CVE-2024-6387', 'OpenSSH (ordinary)'], ['CVE-2021-44228', 'Log4Shell (classic)'], ['CVE-2026-138442', 'ServiceNow 2026 (current)']].map(([id, label]) =>
        <button key={id} className="btn plain chip" disabled={busy} onClick={() => setInput(id)}>{id} {label}</button>)}</div>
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
      <p style={{ marginTop: 14 }}><button className="btn" onClick={() => onAdd({ ...blank(), cve: intel.cve, title: intel.kevName || intel.title || intel.cve, cvss: intel.cvss, epss: intel.epss, kev: !!intel.kev, kevDue: intel.kevDue, source: `Live lookup ${intel.sources.join('/')} ${todayISO()}${intel.kev === null ? ' (KEV unknown - not checked)' : ''}`, evidence: intel.summary, intelSource: intel.sources.join(' + '), intelCheckedAt: todayISO() })}>Add to queue</button></p>
    </div>}
    <label>CISA KEV catalog</label>
    <p className="mut small">{kevIds.length ? `${kevSource || 'CISA KEV'} · ${kevIds.length} CVEs · catalog date ${kevChecked}` : 'Not fetched yet - first lookup downloads it (~2 MB) and caches on-device.'} <button className="btn ghost" onClick={async () => { try { const k = await fetchKev(true); setErr(`KEV catalog refreshed: ${k.ids.length} CVEs, catalog date ${k.checked}.`); } catch { setErr('KEV mirror unreachable (offline?). Cached/imported catalog still usable.'); } }}>Refresh KEV catalog</button></p>
    <label>Or import CISA KEV catalog JSON manually (fallback)</label>
    <input type="file" accept=".json" onChange={e => e.target.files?.[0] && importKev(e.target.files[0])} />
  </div>;
}

function Import({ findings, onImport }: { findings: Finding[]; onImport: (rows: Finding[]) => void }) {
  const [text, setText] = useState('');
  const [preview, setPreview] = useState<ReturnType<typeof findingsFromImport> | null>(null);
  const label: Record<string, string> = { trivy: 'Trivy JSON', grype: 'Grype JSON', snyk: 'Snyk JSON', sarif: 'SARIF', csv: 'scanner CSV', unknown: 'unrecognised' };
  return <div className="panel"><h2>Import scanner report</h2>
    <p className="mut small">Paste or pick a <b>Trivy</b> (<code>trivy image -f json</code>), <b>Grype</b> (<code>-o json</code>), <b>Snyk</b> (<code>--json</code>), <b>SARIF</b>, or scanner <b>CSV</b> export - the format is detected for you. Dry-run first; duplicates (same CVE + asset + package) and malformed entries are skipped and counted, so re-importing the same report adds nothing. Package, installed/fixed versions and scanner severity are kept; a severity word alone never invents a CVSS score (stays unknown until Lookup), and unsafe reference links are dropped. Importing real findings clears SAMPLE data.</p>
    <textarea rows={8} value={text} onChange={e => { setText(e.target.value); setPreview(null); }} aria-label="Scanner report" placeholder={'{"Results":[{"Target":"app-image","Vulnerabilities":[{"VulnerabilityID":"CVE-2021-44228","PkgName":"log4j-core","InstalledVersion":"2.14.1","FixedVersion":"2.17.1","Severity":"CRITICAL"}]}]}'} />
    <div className="row" style={{ marginTop: 12 }}>
      <button className="btn ghost" onClick={() => setPreview(findingsFromImport(text, findings))}>Dry-run preview</button>
      <input type="file" accept=".csv,.json,.sarif,.txt" style={{ maxWidth: 260 }} onChange={async e => { const f = e.target.files?.[0]; if (f) { setText(await f.text()); setPreview(null); } }} />
    </div>
    {preview && <div style={{ marginTop: 14 }}>
      <p>Detected <b>{label[preview.format]}</b>: <b>{preview.rows.length}</b> new findings, <b>{preview.skipped.length}</b> skipped, <b>{preview.warnings.length}</b> note(s).</p>
      {preview.skipped.slice(0, 8).map((x, i) => <p key={i} className="mut small">{x}</p>)}
      {preview.warnings.slice(0, 8).map((x, i) => <p key={'w' + i} className="small" style={{ color: 'var(--amb)' }}>{x}</p>)}
      {preview.rows.slice(0, 8).map(f => <p key={f.id} className="small">{f.cve || f.title} · {f.asset}{f.package ? ` · ${f.package} ${f.installedVersion ?? ''}${f.fixedVersion ? ` → ${f.fixedVersion}` : ''}` : ''} · CVSS {f.cvss ?? 'unknown'}{f.scannerSeverity ? ` (scanner: ${f.scannerSeverity})` : ''}</p>)}
      {preview.rows.length > 0 && <button className="btn" onClick={() => onImport(preview.rows)}>Import {preview.rows.length} findings</button>}
    </div>}
  </div>;
}

function Vault({ st, set, setMsg }: { st: State; set: (p: Partial<State>) => void; setMsg: (s: string) => void }) {
  const { findings, sla } = st;
  const num = (k: keyof SlaPolicy) => <input type="number" min={1} max={3650} value={sla[k]} aria-label={`${k} SLA days`} onChange={e => { const n = Number(e.target.value); if (Number.isFinite(n) && n >= 1) set({ sla: { ...sla, [k]: Math.min(3650, Math.round(n)) } }); }} />;
  return <>
    <div className="panel"><h2>SLA policy (calendar days from discovery)</h2>
      <p className="mut small">Recommended defaults - Critical 7, High 14, Medium 30, Low 90; KEV findings target 3 days. Not a compliance standard. Unknown CVSS uses the Medium clock until scored. Changing policy recalculates due dates (a per-finding due override still wins).</p>
      <div className="grid2">
        <div><label>Critical</label>{num('critical')}</div><div><label>High</label>{num('high')}</div>
        <div><label>Medium / unknown CVSS</label>{num('medium')}</div><div><label>Low</label>{num('low')}</div><div><label>None (CVSS 0)</label>{num('none')}</div>
      </div></div>
    <div className="panel"><h2>Data vault</h2>
      <p className="mut small">Everything stays on this device. No login, no cloud, no scanning - RemedyQueue tracks remediation, it does not find vulnerabilities. JSON backup restores exactly (round-trip tested); CSV export labels SAMPLE rows and carries package, fixed version, risk-acceptance expiry and intel provenance.</p>
      <div className="row">
        <button className="btn ghost" onClick={() => download('remedyqueue-backup.json', serializeBackup(st), 'application/json')}>JSON backup</button>
        <button className="btn ghost" onClick={() => download('remedyqueue-findings.csv', findingsToCsv(queueOrder(findings, sla), sla), 'text/csv')}>CSV export</button>
        <button className="btn plain" onClick={() => window.print()}>Printable report (overdue first)</button>
      </div>
      <label>Restore JSON backup</label>
      <input type="file" accept=".json" onChange={async e => { const f = e.target.files?.[0]; if (!f) return;
        const parsed = parseBackup(await f.text());
        if (!parsed) { setMsg('That is not a RemedyQueue backup.'); return; }
        if (!confirm(`Restore ${parsed.state.findings.length} findings from backup? This replaces the ${findings.length} findings on this device.`)) return;
        set(parsed.state);
        setMsg(`Backup restored: ${parsed.state.findings.length} findings${parsed.dropped ? ` (${parsed.dropped} malformed/duplicate entries dropped)` : ''}.`); }} />
      <div className="row" style={{ marginTop: 16 }}>
        <button className="btn plain" onClick={() => { if (findings.some(f => !f.sample)) { setMsg('SAMPLES not loaded alongside real findings - samples never mix into your queue. Clear everything first if you really want the demo.'); return; } set({ findings: samples() }); setMsg('SAMPLE queue loaded (fictional assets, dates relative to today). It clears automatically on your first real import, add or bulk refresh.'); }}>Load / refresh labelled SAMPLES</button>
        <button className="btn plain" onClick={() => { set({ findings: findings.filter(f => !f.sample) }); setMsg('Samples cleared.'); }}>Clear samples</button>
        <button className="btn plain" onClick={() => { if (confirm('Delete ALL findings on this device?')) set({ findings: [] }); }}>Clear everything</button>
      </div>
      <p className="mut small">Privacy: CVE lookups send only the CVE ID to NVD / OSV.dev / FIRST, and fetch the CISA KEV catalog via the cisagov GitHub mirror. Asset names, owners and notes never leave the device.</p>
    </div>
  </>;
}

function Editor({ f, sla, today, onClose, onSave, onDelete }: { f: Finding; sla: SlaPolicy; today: string; onClose: () => void; onSave: (f: Finding) => void; onDelete: (id: string) => void }) {
  const [d, setD] = useState(f);
  const [err, setErr] = useState('');
  const up = (p: Partial<Finding>) => setD(x => ({ ...x, ...p }));
  const trySave = () => {
    if (!d.cve.trim() && !d.title.trim()) return setErr('Give the finding a CVE ID or a title.');
    if (d.cve.trim() && !normalizeCve(d.cve)) return setErr('CVE ID must look like CVE-YYYY-NNNN (or clear it for a config finding).');
    if (!d.asset.trim()) return setErr('Asset / host is required - who fixes what, where?');
    if (d.cvss != null && (d.cvss < 0 || d.cvss > 10)) return setErr('CVSS must be 0-10, or blank for unknown.');
    if (d.epss != null && (d.epss < 0 || d.epss > 1)) return setErr('EPSS must be 0-1, or blank for unknown.');
    if (!isValidDate(d.discovered)) return setErr('Discovered date is required (YYYY-MM-DD).');
    if (d.discovered > today) return setErr('Discovered date is in the future.');
    if (d.dueOverride && !isValidDate(d.dueOverride)) return setErr('Due override must be a real date or blank.');
    if (d.status === 'risk-accepted' && (!d.riskAcceptedUntil || !isValidDate(d.riskAcceptedUntil)))
      return setErr('Risk acceptance needs an expiry / review date - it is never open-ended.');
    if (d.status === 'risk-accepted' && d.riskAcceptedUntil! < today)
      return setErr('Risk-acceptance expiry is in the past - pick a future review date, or reopen the finding.');
    onSave({ ...d, cve: d.cve.trim() ? normalizeCve(d.cve) : '', asset: d.asset.trim(), title: d.title.trim() || normalizeCve(d.cve) });
  };
  const p = priority(d, sla, today); const dl = daysLeft(d, sla, today);
  return <div className="drawer" onClick={onClose}><div className="sheet" onClick={e => e.stopPropagation()}>
    <div className="row" style={{ justifyContent: 'space-between' }}>
      <h2 style={{ fontFamily: 'var(--cond)', textTransform: 'uppercase', letterSpacing: '.08em', margin: 0 }}>{d.cve || 'New finding'}</h2>
      <button className="btn plain" onClick={onClose}>Close</button></div>
    {d.sample && <p className="small sample-banner" style={{ marginTop: 12 }}><b>SAMPLE finding</b> - fictional asset/owner. Editing it does not make it real; clear samples in Vault and add your own finding instead.</p>}
    <div className="panel" style={{ marginTop: 14 }}>
      <b className="score">{p.band} · {p.score}/100</b> <span className="mut small">why urgent: {p.why}</span>
      {p.parts.map(x => <div className="bar-row" key={x.label}><span className="small">{x.label}</span>
        <div className="bar"><i style={{ width: (x.points * 4) + '%', background: 'var(--org)' }} /></div><b>+{x.points}</b></div>)}
      <p className="small">Due <b>{dueDate(d, sla) || '-'}</b>{dl != null && isOpen(d, today) ? dl < 0 ? <span className="err"> - overdue {-dl}d</span> : ` - ${dl}d left` : ''} · source: {d.source}
        {d.intelCheckedAt && <> · intel: {d.intelSource} · checked {d.intelCheckedAt}</>}
        {riskAcceptanceState(d, today) === 'expired' && <span className="err"> · risk acceptance expired {d.riskAcceptedUntil} - reopened as triaged</span>}
        {riskAcceptanceState(d, today) === 'no-expiry' && <span className="err"> · risk-accepted with no expiry - set a review date below</span>}</p>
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
    <div className="grid2">
      <div><label>Package / component</label><input value={d.package ?? ''} onChange={e => up({ package: e.target.value || undefined })} placeholder="log4j-core" /></div>
      <div><label>Installed version</label><input value={d.installedVersion ?? ''} onChange={e => up({ installedVersion: e.target.value || undefined })} placeholder="2.14.1" /></div>
      <div><label>Fixed version</label><input value={d.fixedVersion ?? ''} onChange={e => up({ fixedVersion: e.target.value || undefined })} placeholder="2.17.1" /></div>
      {d.status === 'risk-accepted' && <div><label>Risk acceptance expires (review date, required)</label>
        <input type="date" value={d.riskAcceptedUntil ?? ''} onChange={e => up({ riskAcceptedUntil: e.target.value || undefined })} /></div>}
    </div>
    {d.scannerSeverity && <p className="mut small">Scanner severity: {d.scannerSeverity}{d.cvss == null ? ' (no CVSS in scan - run Lookup to score; band is floored, never P4)' : ''}</p>}
    <label><input type="checkbox" style={{ width: 'auto' }} checked={d.kev} onChange={e => up({ kev: e.target.checked })} /> In CISA KEV (known exploited)</label>
    <label>Fix / version</label><input value={d.fix} onChange={e => up({ fix: e.target.value })} placeholder="Upgrade log4j-core to 2.17.1+" />
    <label>Evidence / notes</label><textarea rows={3} value={d.evidence} onChange={e => up({ evidence: e.target.value })} />
    {err && <p className="err small" role="alert" style={{ marginTop: 14 }}>{err}</p>}
    <div className="row" style={{ marginTop: 18 }}>
      <button className="btn" onClick={trySave}>Save finding</button>
      <button className="btn plain" onClick={() => { if (confirm('Delete this finding?')) onDelete(d.id); }}>Delete</button>
    </div>
    {d.history.length > 0 && <><label>History</label>{[...d.history].reverse().map((h, i) => <p key={i} className="mut small">{h.at} - {h.what}</p>)}</>}
  </div></div>;
}
