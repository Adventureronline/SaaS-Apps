import { useEffect, useMemo, useRef, useState } from 'react';
import { LocalNotifications } from '@capacitor/local-notifications';
import { Capacitor } from '@capacitor/core';
import * as L from './lib';

type State = L.BackupState;
const blank: State = { devices: [], policy: L.DEFAULT_POLICY, snapshots: [], eolCache: {}, lastImport: '' };
const sanitize = (raw: unknown): State => L.sanitizeBackup(raw);
function load(): State {
  try {
    // Renamed from PatchLedger: adopt the legacy storage key once, then
    // persist under the new key and drop the old copy.
    const { raw, migrated } = L.pickStoredState(localStorage.getItem(L.STORAGE_KEY), localStorage.getItem(L.LEGACY_STORAGE_KEY));
    const state = sanitize(raw ? JSON.parse(raw) : {});
    if (migrated) { localStorage.setItem(L.STORAGE_KEY, JSON.stringify(state)); localStorage.removeItem(L.LEGACY_STORAGE_KEY); }
    return state;
  } catch { return blank; }
}
const SEVERITY: Record<L.State, number> = { eol: 0, overdue: 1, 'reboot-pending': 2, 'at-risk': 3, stale: 4, unknown: 5, 'due-soon': 6, compliant: 7, exempt: 8 };
const STATE_LABEL: Record<L.State, string> = { compliant: '● COMPLIANT', 'due-soon': '● DUE SOON', 'at-risk': '● AT RISK', overdue: '● OVERDUE', 'reboot-pending': '● REBOOT PENDING', stale: '● STALE', eol: '● OS END-OF-LIFE', exempt: '○ EXEMPT', unknown: '● UNKNOWN' };

export default function App() {
  const [st, setSt] = useState<State>(() => {
    const s = load();
    if (location.hash === '#samples' && s.devices.length === 0) return { ...s, devices: L.samples(Date.now()) };
    return s;
  });
  const [tab, setTab] = useState<'board' | 'fleet' | 'waves' | 'import' | 'vault'>('board');
  const [msg, setMsg] = useState('');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [sort, setSort] = useState<'severity' | 'hostname' | 'age'>('severity');
  const [form, setForm] = useState<L.Device | null>(null);
  const [preview, setPreview] = useState<L.ImportPreview | null>(null);
  const [eolMsg, setEolMsg] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const backupRef = useRef<HTMLInputElement>(null);
  const now = Date.now();
  useEffect(() => { localStorage.setItem(L.STORAGE_KEY, JSON.stringify(st)); }, [st]);

  const eolMap = useMemo<L.EolMap>(() => {
    const m: L.EolMap = {};
    for (const d of st.devices) m[d.id] = L.resolveEol(d, st.eolCache, now);
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [st.devices, st.eolCache]);
  const eolUnchecked = st.devices.filter(d => eolMap[d.id] === 'unchecked' || eolMap[d.id] === 'stale-cache').length;
  const sampleCount = st.devices.filter(d => d.sample).length;
  const stats = useMemo(() => L.fleetStats(st.devices, st.policy, now, eolMap), [st, eolMap, now]);
  const worst = L.worstOffenders(st.devices, st.policy, now, eolMap);
  const eolFetched = Object.values(st.eolCache).map(c => c.at).sort().pop();

  const autoEolTried = useRef('');
  useEffect(() => {
    // Compliance needs the OS lifecycle check; run it automatically when the
    // cache is missing or stale instead of silently grading without it.
    const need = [...new Set(st.devices.map(d => L.productFor(d.os, d.osVersion)).filter(Boolean))]
      .filter(prod => { const c = st.eolCache[prod as string]; return !c || (L.daysBetween(c.at.slice(0, 10), Date.now()) ?? 999) > L.EOL_CACHE_MAX_DAYS; }) as string[];
    const key = need.sort().join(',');
    if (!need.length || autoEolTried.current === key) return;
    autoEolTried.current = key;
    void refreshEol();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [st.devices, st.eolCache]);
  async function refreshEol() {
    const products = [...new Set(st.devices.map(d => L.productFor(d.os, d.osVersion)).filter(Boolean))] as string[];
    if (!products.length) { setEolMsg('Add devices first, then check OS lifecycle.'); return; }
    setEolMsg('Checking endoflife.date…');
    const cache = { ...st.eolCache }; const failed: string[] = [];
    for (const p of products) {
      try { const cycles = await L.fetchEolProduct(p); cache[p] = { at: new Date().toISOString(), cycles }; }
      catch { failed.push(p); }
    }
    setSt(s => ({ ...s, eolCache: cache, devices: L.clearSamplesIfReal(s.devices) }));
    setEolMsg(failed.length ? `Could not fetch: ${failed.join(', ')} — showing last cached data, EOL unknown for those.` : `OS lifecycle checked ${new Date().toLocaleString()} from endoflife.date.`);
  }
  function snapshot(source: string, devices = st.devices, policy = st.policy) {
    const snap = L.makeSnapshot(devices, policy, Date.now(), eolMap, source);
    setSt(s => ({ ...s, snapshots: [...s.snapshots.slice(-59), snap] }));
    return snap;
  }
  async function alerts() {
    const bad = st.devices.map(d => ({ d, v: L.verdict(d, st.policy, now, L.eolFor(eolMap, d)) }))
      .filter(x => ['overdue', 'stale', 'eol', 'reboot-pending', 'at-risk'].includes(x.v.state)).slice(0, 20);
    if (!bad.length) { setMsg('Nothing overdue, stale, reboot-pending or EOL — no alerts needed.'); return; }
    if (Capacitor.isNativePlatform()) {
      await LocalNotifications.requestPermissions();
      await LocalNotifications.schedule({ notifications: bad.map((x, i) => ({ id: 800 + i, title: `FleetPatch: ${x.d.hostname} ${x.v.state}`, body: x.v.why, schedule: { at: new Date(Date.now() + 60000) } })) });
      setMsg(`${bad.length} alert(s) scheduled on this device.`);
    } else if ('Notification' in window) {
      const perm = await Notification.requestPermission();
      if (perm === 'granted') new Notification('FleetPatch', { body: `${bad.length} device(s) overdue/stale/EOL. Worst: ${bad[0].d.hostname} — ${bad[0].v.why}` });
      setMsg(perm === 'granted' ? 'Alert shown. On Android, alerts schedule on-device.' : 'Notifications blocked by the OS/browser.');
    } else setMsg('Notifications not available here.');
  }
  function download(name: string, text: string, type = 'text/csv') {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click();
    URL.revokeObjectURL(a.href);
  }
  async function onCsv(file: File) {
    const rows = L.parseCsv(await file.text());
    const prev = L.previewImport(rows, st.devices);
    setPreview(prev);
    setMsg(`${rows.length} row(s) read from ${file.name} — detected: ${prev.presetLabel}. Dates like 20/12/2026 are read day-first. Preview below — nothing applied yet.`);
  }
  function applyImport() {
    if (!preview) return;
    const devices = L.mergeImport(st.devices, preview);
    const at = new Date().toISOString();
    const cleared = st.devices.filter(d => d.sample).length;
    setSt(s => ({ ...s, devices, lastImport: at, snapshots: [...s.snapshots.slice(-59), L.makeSnapshot(devices, s.policy, Date.now(), eolMap, preview.presetLabel)] }));
    setPreview(null); setMsg(`Import applied ${new Date(at).toLocaleString()} (${preview.presetLabel}): ${preview.add.length} added, ${preview.update.length} updated${cleared ? `, ${cleared} SAMPLE machine(s) cleared` : ''}. Snapshot recorded for trend.`);
    setTab('board');
  }
  function saveDevice() {
    if (!form) return;
    if (!form.hostname.trim()) { setMsg('Hostname is required — it is how the device is matched on import.'); return; }
    if ((form.lastPatch && form.lastPatch > L.isoDay(Date.now() + L.DAY)) || (form.lastCheckin && form.lastCheckin > L.isoDay(Date.now() + L.DAY)))
      setMsg('Note: a future patch/check-in date was saved — that device grades unknown until the date is fixed.');
    const isNew = !st.devices.some(d => d.id === form.id);
    const saved: L.Device = { ...form, source: form.sample ? form.source : (isNew ? 'Manual entry' : 'Manual edit'), checkedAt: form.sample ? form.checkedAt : new Date().toISOString() };
    setSt(s => ({ ...s, devices: isNew ? L.clearSamplesIfReal([...s.devices, saved]) : s.devices.map(d => d.id === form.id ? saved : d) }));
    if (isNew && sampleCount) setMsg('Real device added — SAMPLE fleet cleared.');
    setForm(null);
  }
  const blankDevice = (): L.Device => ({ id: L.uid(), hostname: '', serial: '', owner: '', dept: '', location: '', os: 'windows', osVersion: '', lastPatch: '', pending: null, pendingCritical: null, pendingHigh: null, source: 'Manual entry', checkedAt: '', rebootPending: false, rebootSince: '', lastCheckin: '', criticality: 'normal', ring: 'broad', patchClass: 'standard', exempt: false, exemptReason: '' });
  const visible = st.devices.map(d => ({ d, v: L.verdict(d, st.policy, now, L.eolFor(eolMap, d)) }))
    .filter(x => (filter === 'all' || x.v.state === filter) && (x.d.hostname + x.d.owner + x.d.dept + x.d.os + x.d.osVersion + x.d.location).toLowerCase().includes(query.toLowerCase()))
    .sort((a, b) => sort === 'hostname' ? a.d.hostname.localeCompare(b.d.hostname)
      : sort === 'age' ? (b.v.ageDays ?? -1) - (a.v.ageDays ?? -1)
      : (SEVERITY[a.v.state] - SEVERITY[b.v.state]) || ((b.v.ageDays ?? 0) - (a.v.ageDays ?? 0)));
  const trend = L.trendSnapshots(st.snapshots).slice(-12);
  const excludedSnaps = st.snapshots.length - L.trendSnapshots(st.snapshots).length;

  return (
    <div className="app">
      <header>
        <div className="brand"><span className="shield">✓</span><div><h1>FLEETPATCH</h1><p>Is the fleet patched within policy — prove it</p></div></div>
        <nav aria-label="FleetPatch sections">
          {(['board', 'fleet', 'waves', 'import', 'vault'] as const).map(t =>
            <button key={t} aria-pressed={tab === t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{t === 'board' ? 'Flight Line' : t[0].toUpperCase() + t.slice(1)}</button>)}
          <button className="cta" onClick={() => setForm(blankDevice())}>+ Device</button>
        </nav>
      </header>
      <div className="runway" aria-hidden="true" />
      {msg && <p className="msg" role="status">{msg}</p>}

      {tab === 'board' && <>
        {st.devices.length === 0 ? (
          <section className="empty">
            <div className="lights"><span className="dot green" /><span className="dot amber" /><span className="dot red" /></div>
            <h2>The hangar is empty — let's grade your fleet.</h2>
            <p>FleetPatch answers one question with the working shown: <b>what percent of our machines are patched within policy?</b> Missing data counts as unknown, never compliant, and stale machines stay in the denominator.</p>
            <ol className="steps">
              <li><b>1 · Bring your devices</b><span>Import a CSV from Intune, Jamf, Kandji or a spreadsheet (hostname, OS + version, last patch, last check-in), or add machines by hand.</span></li>
              <li><b>2 · Set the policy</b><span>Defaults: critical patches 7d, standard security 14d, routine 30d, reboot grace 3d, stale after 14d without check-in. Change them in Waves.</span></li>
              <li><b>3 · Chase and prove</b><span>FleetPatch flags overdue, reboot-pending, stale and OS end-of-life machines (live lifecycle check), exports a chase list per owner, and prints an auditor report stating its data source.</span></li>
            </ol>
            <div className="row center">
              <button className="cta" onClick={() => setTab('import')}>Import device CSV</button>
              <button onClick={() => { setSt(s => ({ ...s, devices: L.samples(Date.now()) })); setMsg('Sample fleet loaded — 18 fictional machines with dates relative to today, labelled SAMPLE. Clear them any time in Vault.'); }}>Load sample fleet</button>
              <button onClick={() => setForm(blankDevice())}>Add one device</button>
            </div>
            <p className="dim">No agent, no login, no server — data stays on this device. The only network call is the OS lifecycle check, which sends just the OS product name to endoflife.date.</p>
          </section>
        ) : <>
          {sampleCount > 0 && <p className="banner sample-banner">{stats.sampleOnly ? <>Showing {sampleCount} SAMPLE machine{sampleCount === 1 ? '' : 's'} (fictional, dates relative to today) — every number below is SAMPLE until real data arrives; your first import or added device clears them automatically.</> : <>{sampleCount} SAMPLE machine(s) are excluded from every total, score and export below.</>} <button onClick={() => setTab('import')}>Import your fleet</button> <button onClick={() => setSt(s => ({ ...s, devices: s.devices.filter(d => !d.sample) }))}>Clear samples</button></p>}
          {eolUnchecked > 0 && <p className="banner warn-banner">OS lifecycle not checked (or cached data stale) for {eolUnchecked} device{eolUnchecked === 1 ? '' : 's'} — they grade <b>unknown</b>, not compliant, until end-of-life is ruled out. <button onClick={refreshEol}>Check OS end-of-life now</button></p>}
          <section className="metrics">
            <div className="metric hero"><strong>{stats.eligible ? stats.pct + '%' : '—'}</strong><span>{stats.sampleOnly ? 'SAMPLE fleet — ' : ''}{stats.eligible ? `within policy — ${stats.compliant} of ${stats.eligible} eligible (incl. ${stats.counts['due-soon']} due soon, excl. ${stats.counts['at-risk']} at-risk)` : 'no eligible devices yet'}{stats.exempt ? ` · ${stats.exempt} exempt, excluded` : ''} · {stats.total} total</span></div>
            <div className="metric red"><strong>{stats.counts.overdue + stats.counts.eol}</strong><span>overdue / OS end-of-life</span></div>
            <div className="metric amber"><strong>{stats.counts['reboot-pending'] + stats.counts['at-risk'] + stats.counts.stale + stats.counts.unknown}</strong><span>at-risk / reboot-pending / stale / unknown</span></div>
            <div className="metric"><strong>{stats.total}</strong><span>devices tracked{st.lastImport ? ` · imported ${st.lastImport.slice(0, 10)}` : ''}</span></div>
          </section>
          <div className="chips" role="group" aria-label="Filter fleet by state">
            {(Object.keys(STATE_LABEL) as L.State[]).filter(k => stats.counts[k] > 0).map(k =>
              <button key={k} className={`chip ${k}`} onClick={() => { setFilter(k); setTab('fleet'); }}>{STATE_LABEL[k]} · {stats.counts[k]}</button>)}
          </div>
          <p className="note">Policy: critical {st.policy.criticalDays}d · standard {st.policy.standardDays}d · routine {st.policy.routineDays}d · reboot grace {st.policy.rebootGraceDays}d · stale after {st.policy.staleDays}d without check-in · pending updates: {st.policy.pendingAtRisk}+ (or any high-severity) = at-risk, {st.policy.pendingOverdue}+ (or any critical, 3+ high) = overdue, unknown count = unknown. Stale and unknown stay in the denominator — missing data is never counted compliant.{L.inFreeze(st.policy, now) ? ' Inside a freeze window: overdue still counted, chase after freeze.' : ''}</p>
          <div className="row">
            <button onClick={refreshEol}>Check OS end-of-life (live)</button>
            <button onClick={() => { snapshot('manual'); setMsg('Compliance snapshot recorded with current policy.'); }}>Record snapshot</button>
            <button onClick={alerts}>Overdue alerts</button>
            <button onClick={() => download('fleetpatch-chase-list.csv', L.chaseCsv(st.devices, st.policy, now, eolMap))}>Export chase list</button>
            <button onClick={() => download('fleetpatch-chase-by-owner.csv', L.ownerChaseCsv(st.devices, st.policy, now, eolMap))}>Chase by owner (CSV)</button>
            <button onClick={() => download('fleetpatch-chase-by-owner.txt', L.ownerChaseText(st.devices, st.policy, now, eolMap), 'text/plain')}>Chase by owner (text)</button>
            <button onClick={() => window.print()}>Print auditor report</button>
          </div>
          {eolMsg && <p className="note">{eolMsg}</p>}
          {eolFetched && <p className="note">OS lifecycle data: endoflife.date, fetched {eolFetched.slice(0, 10)}. Devices whose OS version can't be matched stay EOL-unknown, never guessed.</p>}
          <section className="grid2">
            <div className="panel"><h3>Worst offenders — chase these first</h3>
              {worst.length === 0 ? <p className="ok">Nothing overdue, stale, reboot-pending or EOL. Fleet is green.</p> :
                <ul className="worst">{worst.map(({ d, v }) => <li key={d.id}><span className={`lamp ${v.state}`} /><b className="mono">{d.hostname}</b> <span className="dim">{d.owner || 'no owner'} · {d.os} {d.osVersion}</span><br /><span className="why">{v.why}</span></li>)}</ul>}
            </div>
            <div className="panel"><h3>Compliance by OS / department / ring</h3>
              {[['OS', stats.byOs], ['Department', stats.byDept], ['Ring', stats.byRing]].map(([label, map]) =>
                <div key={label as string}><h4>{label as string}</h4>
                  {Object.entries(map as typeof stats.byOs).map(([k, b]) =>
                    <div className="bar-row" key={k}><span>{k}</span><div className="bar"><i style={{ width: b.pct + '%' }} /></div><b>{b.pct}%</b><span className="dim">{b.compliant}/{b.eligible}</span></div>)}
                </div>)}
              <h4>Patch age</h4>
              <div className="aging">{stats.aging.map(a => <span key={a.label}><b>{a.n}</b>{a.label}</span>)}</div>
              {trend.length > 1 && <><h4>Trend (snapshots)</h4>
                <svg viewBox={`0 0 ${trend.length * 28} 64`} className="trend" role="img" aria-label="Compliance trend">
                  <polyline fill="none" stroke="#1d9e62" strokeWidth="3" points={trend.map((s, i) => `${i * 28 + 10},${58 - (s.pct ?? 0) * 0.52}`).join(' ')} />
                  {trend.map((s, i) => <circle key={i} cx={i * 28 + 10} cy={58 - (s.pct ?? 0) * 0.52} r="4" fill="#33526b" />)}
                </svg>
                <p className="dim">{trend[0].at.slice(0, 10)} {trend[0].pct}% → {trend[trend.length - 1].at.slice(0, 10)} {trend[trend.length - 1].pct}%{excludedSnaps ? ` · ${excludedSnaps} sample/empty snapshot(s) excluded from trend` : ''}</p></>}
            </div>
          </section>
        </>}
      </>}

      {tab === 'fleet' && <>
        <div className="row">
          <input className="search" aria-label="Search devices" placeholder="Search hostname, owner, dept, OS, location…" value={query} onChange={e => setQuery(e.target.value)} />
          {query && <button onClick={() => setQuery('')}>Clear</button>}
          <select aria-label="Filter by state" value={filter} onChange={e => setFilter(e.target.value)}>
            <option value="all">All states</option>
            {Object.keys(STATE_LABEL).map(s => <option key={s} value={s}>{s}</option>)}
          </select>
          <select aria-label="Sort devices" value={sort} onChange={e => setSort(e.target.value as typeof sort)}>
            <option value="severity">Worst first</option>
            <option value="age">Oldest patch first</option>
            <option value="hostname">Hostname A–Z</option>
          </select>
          <span className="dim">{visible.length} of {st.devices.length} shown</span>
        </div>
        <section className="cards">
          {visible.map(({ d, v }) => (
            <article className="card" key={d.id}>
              <div className="card-head"><b className="mono">{d.hostname}</b>{d.sample && <span className="tag">SAMPLE</span>}<span className={`state ${v.state}`}>{STATE_LABEL[v.state]}</span></div>
              <p className="dim">{d.os} {d.osVersion || 'version unknown'} · {d.owner || 'no owner'}{d.dept ? ' · ' + d.dept : ''}{d.location ? ' · ' + d.location : ''} · ring {d.ring} · {d.patchClass}</p>
              <dl>
                <div><dt>Last patch</dt><dd>{d.lastPatch || 'unknown'}{v.ageDays !== null ? ` (${v.ageDays}d ago)` : ''}</dd></div>
                <div><dt>Last check-in</dt><dd>{d.lastCheckin || 'unknown'}</dd></div>
                <div><dt>Pending</dt><dd>{d.pending === null ? 'unknown' : d.pending}{d.pendingCritical ? ` (${d.pendingCritical} critical)` : d.pendingHigh ? ` (${d.pendingHigh} high)` : ''}{d.rebootPending ? ' · reboot pending' : ''}</dd></div>
                <div><dt>Source</dt><dd>{d.source || 'manual/imported'}{d.checkedAt ? ` · ${d.checkedAt.slice(0, 10)}` : ''}</dd></div>
                <div><dt>OS lifecycle</dt><dd>{(() => { const e = eolMap[d.id]; if (e === 'unchecked') return 'not checked yet'; if (e === 'stale-cache') return 'cached data stale — recheck'; if (!e) return L.productFor(d.os, d.osVersion) ? 'version unmatched' : 'no lifecycle source'; return e.eol ? `EOL ${e.eol} (${e.cycle})` : `supported (${e.cycle})`; })()}</dd></div>
              </dl>
              <p className="why">{v.why}</p>
              <div className="row">
                <button onClick={() => setForm({ ...d })}>Edit</button>
                <button onClick={() => setSt(s => ({ ...s, devices: s.devices.map(x => x.id === d.id ? { ...x, lastPatch: L.isoDay(Date.now()), lastCheckin: L.isoDay(Date.now()), pending: 0, rebootPending: false, rebootSince: '' } : x) }))}>Mark patched today</button>
                <button className="danger" onClick={() => { if (window.confirm(`Remove ${d.hostname} from FleetPatch?`)) setSt(s => ({ ...s, devices: s.devices.filter(x => x.id !== d.id) })); }}>Remove</button>
              </div>
            </article>))}
          {visible.length === 0 && <p className="note">No devices match.</p>}
        </section>
      </>}

      {tab === 'waves' && <section className="panel">
        <h3>Patch waves & policy</h3>
        <p className="note">Rings roll out in order: pilot first, then broad, critical systems on their own window. Freeze windows pause chasing, never the counting. Pending thresholds: at-risk count (or any high-severity pending) is not counted compliant; overdue count (or any critical pending, or 3+ high) is noncompliant; 1–3 pending with no high/critical is due-soon; unknown pending count grades unknown.</p>
        <div className="form-grid">
          {([['criticalDays', 'Critical patches within (days)'], ['standardDays', 'Standard security within (days)'], ['routineDays', 'Routine within (days)'], ['rebootGraceDays', 'Reboot grace (days)'], ['checkinDays', 'Expected check-in every (days)'], ['staleDays', 'Stale after no check-in (days)'], ['dueSoonDays', 'Due-soon warning (days)'], ['pendingAtRisk', 'Pending updates = at-risk at'], ['pendingOverdue', 'Pending updates = overdue at']] as const).map(([k, label]) =>
            <label key={k}>{label}<input type="number" min={0} value={st.policy[k]} onChange={e => setSt(s => ({ ...s, policy: { ...s.policy, [k]: Math.max(0, parseInt(e.target.value) || 0) } }))} /></label>)}
          {([['wavePilot', 'Pilot wave date'], ['waveBroad', 'Broad wave date'], ['waveCritical', 'Critical wave date'], ['freezeFrom', 'Freeze from'], ['freezeTo', 'Freeze to']] as const).map(([k, label]) =>
            <label key={k}>{label}<input type="date" value={st.policy[k]} onChange={e => setSt(s => ({ ...s, policy: { ...s.policy, [k]: e.target.value } }))} /></label>)}
        </div>
        <h4>Ring strength</h4>
        {(['pilot', 'broad', 'critical'] as const).map(r => {
          const b = stats.byRing[r];
          return <div className="bar-row" key={r}><span>{r}</span><div className="bar"><i style={{ width: (b?.pct ?? 0) + '%' }} /></div><b>{b ? b.pct + '%' : '—'}</b><span className="dim">{b ? `${b.compliant}/${b.eligible}` : 'no devices'}</span></div>;
        })}
      </section>}

      {tab === 'import' && <section className="panel">
        <h3>Import device CSV</h3>
        <p className="note">Presets auto-detected from headers: <b>Microsoft Intune</b> device compliance (DeviceName, PrimaryUserUPN, Compliance, OSVersion, LastCheckIn), <b>Jamf Pro</b> inventory (ComputerName, Username, OperatingSystemVersion, LastInventoryUpdate), <b>WSUS</b> computer status (ComputerName, NeededCount + FailedCount = pending, LastStatusReport, PendingReboot) — plus generic/Kandji/spreadsheet CSV. Optional severity columns PendingCritical/PendingHigh move the verdict. Matching is hostname + serial; re-importing the same file updates in place, never double-counts; preview first, nothing applied until you confirm; the first real import clears the SAMPLE fleet and records a trend snapshot. Comma, semicolon and tab-delimited files work; dates like 20/12/2026 read day-first; blank fields in an update keep the existing value instead of wiping it.</p>
        <div className="row">
          <button className="cta" onClick={() => fileRef.current?.click()}>Choose CSV file</button>
          <input ref={fileRef} type="file" accept=".csv,text/csv" hidden onChange={e => e.target.files?.[0] && onCsv(e.target.files[0])} />
          <button onClick={() => download('fleetpatch-template.csv', L.templateCsv(Date.now()))}>Download template</button>
        </div>
        {preview && <div className="preview">
          <p>Detected: <b>{preview.presetLabel}</b> · <b>{preview.add.length}</b> new · <b>{preview.update.length}</b> updated · <b>{preview.skipped}</b> skipped{sampleCount ? ` · applying clears ${sampleCount} SAMPLE machine(s)` : ''}</p>
          {preview.warnings.map((w, i) => <p className="warn" key={i}>{w}</p>)}
          <ul>{[...preview.add.slice(0, 8), ...preview.update.slice(0, 8)].map(d => <li key={d.id} className="mono">{d.hostname} · {d.os} {d.osVersion} · patched {d.lastPatch || '?'}</li>)}</ul>
          <div className="row"><button className="cta" onClick={applyImport}>Apply import + snapshot</button><button onClick={() => setPreview(null)}>Discard</button></div>
        </div>}
      </section>}

      {tab === 'vault' && <section className="panel">
        <h3>Vault — backup, restore, privacy</h3>
        <p className="note">Everything lives on this device (local storage). No login, no server, no agent. FleetPatch grades imported/manual data — it cannot verify a machine itself, and reports say so. OS lifecycle checks send only the OS product name to endoflife.date.</p>
        <div className="row">
          <button onClick={() => download('fleetpatch-backup.json', L.serializeBackup(st), 'application/json')}>Export JSON backup</button>
          <button onClick={() => backupRef.current?.click()}>Restore backup</button>
          <input ref={backupRef} type="file" accept=".json,application/json" hidden onChange={async e => {
            const f = e.target.files?.[0]; if (!f) return;
            try { setSt(L.parseBackup(await f.text())); setMsg('Backup restored — devices, policy, snapshots and provenance round-trip (PatchLedger-era backups work too).'); }
            catch { setMsg('That file is not a FleetPatch backup.'); }
          }} />
          <button onClick={() => download('fleetpatch-chase-list.csv', L.chaseCsv(st.devices, st.policy, now, eolMap))}>Chase list CSV</button>
          <button onClick={() => download('fleetpatch-chase-by-owner.csv', L.ownerChaseCsv(st.devices, st.policy, now, eolMap))}>Chase by owner CSV</button>
          <button onClick={() => download('fleetpatch-chase-by-owner.txt', L.ownerChaseText(st.devices, st.policy, now, eolMap), 'text/plain')}>Chase by owner text</button>
        </div>
        <h4>Snapshots ({st.snapshots.length})</h4>
        <ul>{st.snapshots.slice(-8).reverse().map((s, i) => <li key={i}>{s.at.slice(0, 10)} · {s.pct === null || s.pct === undefined ? '— (no eligible)' : s.pct + '%'} ({s.compliant}/{s.eligible}) · {s.source}{s.sample ? ' · SAMPLE (excluded from trend)' : ''} · policy {s.policy.criticalDays}/{s.policy.standardDays}/{s.policy.routineDays}d</li>)}</ul>
        <p className="note">Snapshots record automatically on every import and manually from the Flight Line; the trend line uses real snapshots only.</p>
        <div className="row">
          <button onClick={() => setSt(s => ({ ...s, devices: s.devices.filter(d => !d.sample) }))}>Clear samples</button>
          <button className="danger" onClick={() => { if (window.confirm('Clear ALL FleetPatch data from this device? Export a backup first if unsure.')) { setSt(blank); setMsg('All FleetPatch data cleared from this device.'); } }}>Clear everything</button>
        </div>
        <p className="dim">FleetPatch v0.3.0 (renamed from PatchLedger — on-device data migrated automatically) · App #008 of the SaaS 200 campaign · local-first, no login</p>
      </section>}

      {form && <div className="overlay" role="dialog" aria-modal="true" aria-label="Device editor"><div className="sheet">
        <h3>{st.devices.some(d => d.id === form.id) ? 'Edit device' : 'Add device'}</h3>
        <div className="form-grid">
          <label>Hostname<input value={form.hostname} onChange={e => setForm({ ...form, hostname: e.target.value })} /></label>
          <label>Serial<input value={form.serial} onChange={e => setForm({ ...form, serial: e.target.value })} /></label>
          <label>Owner<input value={form.owner} onChange={e => setForm({ ...form, owner: e.target.value })} /></label>
          <label>Department<input value={form.dept} onChange={e => setForm({ ...form, dept: e.target.value })} /></label>
          <label>Location<input value={form.location} onChange={e => setForm({ ...form, location: e.target.value })} /></label>
          <label>OS<select value={form.os} onChange={e => setForm({ ...form, os: e.target.value as L.OS })}>
            <option value="windows">Windows</option><option value="macos">macOS</option><option value="ubuntu">Ubuntu</option>
            <option value="linux">Linux (other)</option><option value="android">Android</option><option value="ios">iOS</option></select></label>
          <label>OS version / build<input placeholder="11 25H2 · 15.8 · 24.04" value={form.osVersion} onChange={e => setForm({ ...form, osVersion: e.target.value })} /></label>
          <label>Last patch date<input type="date" value={form.lastPatch} onChange={e => setForm({ ...form, lastPatch: e.target.value })} /></label>
          <label>Last check-in<input type="date" value={form.lastCheckin} onChange={e => setForm({ ...form, lastCheckin: e.target.value })} /></label>
          <label>Pending updates (blank = unknown)<input type="number" min={0} value={form.pending ?? ''} onChange={e => setForm({ ...form, pending: e.target.value === '' ? null : parseInt(e.target.value) })} /></label>
          <label>…of which critical<input type="number" min={0} value={form.pendingCritical ?? ''} onChange={e => setForm({ ...form, pendingCritical: e.target.value === '' ? null : parseInt(e.target.value) })} /></label>
          <label>…of which high-severity<input type="number" min={0} value={form.pendingHigh ?? ''} onChange={e => setForm({ ...form, pendingHigh: e.target.value === '' ? null : parseInt(e.target.value) })} /></label>
          <label>Ring<select value={form.ring} onChange={e => setForm({ ...form, ring: e.target.value as L.Ring })}>
            <option value="pilot">pilot</option><option value="broad">broad</option><option value="critical">critical</option></select></label>
          <label>Patch class<select value={form.patchClass} onChange={e => setForm({ ...form, patchClass: e.target.value as L.PatchClass })}>
            <option value="critical">critical</option><option value="standard">standard</option><option value="routine">routine</option></select></label>
          <label className="check"><input type="checkbox" checked={form.rebootPending} onChange={e => setForm({ ...form, rebootPending: e.target.checked, rebootSince: e.target.checked && !form.rebootSince ? L.isoDay(Date.now()) : form.rebootSince })} /> Reboot pending</label>
          <label className="check"><input type="checkbox" checked={form.exempt} onChange={e => setForm({ ...form, exempt: e.target.checked })} /> Exempt from policy</label>
          {form.exempt && <label>Exemption reason<input value={form.exemptReason} onChange={e => setForm({ ...form, exemptReason: e.target.value })} /></label>}
        </div>
        <div className="row"><button className="cta" onClick={saveDevice}>Save device</button><button onClick={() => setForm(null)}>Cancel</button></div>
      </div></div>}

      <section className="print-report">
        <h1>FleetPatch — Patch Compliance Report</h1>
        <p>Generated {new Date(now).toLocaleString()} · Source: imported/manual device data{st.lastImport ? `, last import ${st.lastImport.slice(0, 10)}` : ''} — not agent-verified. OS lifecycle: endoflife.date{eolFetched ? ` fetched ${eolFetched.slice(0, 10)}` : ' (not fetched)'}.{stats.sampleOnly ? ' SAMPLE fleet — fictional data, not an audit.' : ''}{sampleCount && !stats.sampleOnly ? ` ${sampleCount} SAMPLE machine(s) excluded from this report.` : ''}</p>
        <p>Policy snapshot: critical {st.policy.criticalDays}d, standard {st.policy.standardDays}d, routine {st.policy.routineDays}d, reboot grace {st.policy.rebootGraceDays}d, stale after {st.policy.staleDays}d, pending {st.policy.pendingAtRisk}+ = at-risk, {st.policy.pendingOverdue}+/any critical = overdue, unknown pending = unknown. Stale/unknown/at-risk counted in denominator, not in compliant; exempt excluded and listed separately.</p>
        <h2>{stats.eligible ? stats.pct + '% within policy' : 'No eligible devices'} ({stats.compliant}/{stats.eligible} eligible incl. {stats.counts['due-soon']} due soon, {stats.exempt} exempt excluded, {stats.total} total; stale/unknown/EOL-unchecked counted in the denominator)</h2>
        <table><thead><tr><th>Hostname</th><th>Owner</th><th>OS</th><th>State</th><th>Why</th><th>Last patch</th><th>Check-in</th><th>Source</th></tr></thead>
          <tbody>{L.effectiveDevices(st.devices).devices.map(d => { const v = L.verdict(d, st.policy, now, L.eolFor(eolMap, d)); return <tr key={d.id}><td>{d.hostname}{d.sample ? ' (SAMPLE)' : ''}</td><td>{d.owner}</td><td>{d.os} {d.osVersion}</td><td>{v.state}</td><td>{v.why}</td><td>{d.lastPatch || 'unknown'}</td><td>{d.lastCheckin || 'unknown'}</td><td>{d.source || 'manual/imported'}{d.checkedAt ? ` ${d.checkedAt.slice(0, 10)}` : ''}</td></tr>; })}</tbody></table>
      </section>
      <footer>FleetPatch v0.3.0 · App #008 · local-first, no login · proves posture from your data, installs nothing</footer>
    </div>
  );
}
