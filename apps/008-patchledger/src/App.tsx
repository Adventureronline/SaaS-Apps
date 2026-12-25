import { useEffect, useMemo, useRef, useState } from 'react';
import { LocalNotifications } from '@capacitor/local-notifications';
import { Capacitor } from '@capacitor/core';
import * as L from './lib';

interface State {
  devices: L.Device[]; policy: L.Policy; snapshots: L.Snapshot[];
  eolCache: Record<string, { at: string; cycles: L.EolCycle[] }>;
  lastImport: string;
}
const KEY = 'patchledger-v1';
const blank: State = { devices: [], policy: L.DEFAULT_POLICY, snapshots: [], eolCache: {}, lastImport: '' };
function load(): State { try { const s = JSON.parse(localStorage.getItem(KEY) || '{}'); return { ...blank, ...s, policy: { ...L.DEFAULT_POLICY, ...(s.policy || {}) } }; } catch { return blank; } }
const STATE_LABEL: Record<L.State, string> = { compliant: '● COMPLIANT', 'due-soon': '● DUE SOON', overdue: '● OVERDUE', 'reboot-pending': '● REBOOT PENDING', stale: '● STALE', eol: '● OS END-OF-LIFE', exempt: '○ EXEMPT', unknown: '● UNKNOWN' };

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
  const [form, setForm] = useState<L.Device | null>(null);
  const [preview, setPreview] = useState<L.ImportPreview | null>(null);
  const [eolMsg, setEolMsg] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const backupRef = useRef<HTMLInputElement>(null);
  const now = Date.now();
  useEffect(() => { localStorage.setItem(KEY, JSON.stringify(st)); }, [st]);

  const eolMap = useMemo(() => {
    const m: Record<string, L.EolInfo | null> = {};
    for (const d of st.devices) {
      const product = L.EOL_PRODUCT[d.os];
      const cache = product ? st.eolCache[product] : null;
      m[d.id] = cache ? L.matchEol(d.os, d.osVersion, cache.cycles, cache.at) : null;
    }
    return m;
  }, [st.devices, st.eolCache]);
  const stats = useMemo(() => L.fleetStats(st.devices, st.policy, now, eolMap), [st, eolMap, now]);
  const worst = L.worstOffenders(st.devices, st.policy, now, eolMap);
  const eolFetched = Object.values(st.eolCache).map(c => c.at).sort().pop();

  async function refreshEol() {
    const products = [...new Set(st.devices.map(d => L.EOL_PRODUCT[d.os]).filter(Boolean))] as string[];
    if (!products.length) { setEolMsg('Add devices first, then check OS lifecycle.'); return; }
    setEolMsg('Checking endoflife.date…');
    const cache = { ...st.eolCache }; const failed: string[] = [];
    for (const p of products) {
      try { const cycles = await L.fetchEol(p as L.OS); cache[p] = { at: new Date().toISOString(), cycles }; }
      catch { failed.push(p); }
    }
    setSt(s => ({ ...s, eolCache: cache }));
    setEolMsg(failed.length ? `Could not fetch: ${failed.join(', ')} — showing last cached data, EOL unknown for those.` : `OS lifecycle checked ${new Date().toLocaleString()} from endoflife.date.`);
  }
  function snapshot(source: string, devices = st.devices, policy = st.policy) {
    const snap = L.makeSnapshot(devices, policy, Date.now(), eolMap, source);
    setSt(s => ({ ...s, snapshots: [...s.snapshots.slice(-59), snap] }));
    return snap;
  }
  async function alerts() {
    const bad = st.devices.map(d => ({ d, v: L.verdict(d, st.policy, now, eolMap[d.id]) }))
      .filter(x => ['overdue', 'stale', 'eol', 'reboot-pending'].includes(x.v.state)).slice(0, 20);
    if (!bad.length) { setMsg('Nothing overdue, stale, reboot-pending or EOL — no alerts needed.'); return; }
    if (Capacitor.isNativePlatform()) {
      await LocalNotifications.requestPermissions();
      await LocalNotifications.schedule({ notifications: bad.map((x, i) => ({ id: 800 + i, title: `PatchLedger: ${x.d.hostname} ${x.v.state}`, body: x.v.why, schedule: { at: new Date(Date.now() + 60000) } })) });
      setMsg(`${bad.length} alert(s) scheduled on this device.`);
    } else if ('Notification' in window) {
      const perm = await Notification.requestPermission();
      if (perm === 'granted') new Notification('PatchLedger', { body: `${bad.length} device(s) overdue/stale/EOL. Worst: ${bad[0].d.hostname} — ${bad[0].v.why}` });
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
    setPreview(L.previewImport(rows, st.devices));
    setMsg(`${rows.length} row(s) read from ${file.name}. Dates like 20/12/2026 are read day-first. Preview below — nothing applied yet.`);
  }
  function applyImport() {
    if (!preview) return;
    const devices = [...st.devices.filter(d => !preview.update.some(u => u.id === d.id)), ...preview.update, ...preview.add];
    const at = new Date().toISOString();
    setSt(s => ({ ...s, devices, lastImport: at, snapshots: [...s.snapshots.slice(-59), L.makeSnapshot(devices, s.policy, Date.now(), eolMap, 'csv-import')] }));
    setPreview(null); setMsg(`Import applied ${new Date(at).toLocaleString()}: ${preview.add.length} added, ${preview.update.length} updated. Snapshot recorded.`);
    setTab('board');
  }
  function saveDevice() {
    if (!form || !form.hostname.trim()) return;
    setSt(s => ({ ...s, devices: s.devices.some(d => d.id === form.id) ? s.devices.map(d => d.id === form.id ? form : d) : [...s.devices, form] }));
    setForm(null);
  }
  const blankDevice = (): L.Device => ({ id: L.uid(), hostname: '', serial: '', owner: '', dept: '', location: '', os: 'windows', osVersion: '', lastPatch: '', pending: null, rebootPending: false, rebootSince: '', lastCheckin: '', criticality: 'normal', ring: 'broad', patchClass: 'standard', exempt: false, exemptReason: '' });
  const visible = st.devices.map(d => ({ d, v: L.verdict(d, st.policy, now, eolMap[d.id]) }))
    .filter(x => (filter === 'all' || x.v.state === filter) && (x.d.hostname + x.d.owner + x.d.dept + x.d.os + x.d.osVersion).toLowerCase().includes(query.toLowerCase()))
    .sort((a, b) => a.d.hostname.localeCompare(b.d.hostname));
  const trend = st.snapshots.slice(-12);

  return (
    <div className="app">
      <header>
        <div className="brand"><span className="shield">✓</span><div><h1>PATCHLEDGER</h1><p>Are 300 machines patched within policy — prove it</p></div></div>
        <nav>
          {(['board', 'fleet', 'waves', 'import', 'vault'] as const).map(t =>
            <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{t === 'board' ? 'Flight Line' : t[0].toUpperCase() + t.slice(1)}</button>)}
          <button className="cta" onClick={() => setForm(blankDevice())}>+ Device</button>
        </nav>
      </header>
      <div className="runway" aria-hidden="true" />
      {msg && <p className="msg" role="status">{msg}</p>}

      {tab === 'board' && <>
        {st.devices.length === 0 ? (
          <section className="empty">
            <div className="lights"><span className="dot green" /><span className="dot amber" /><span className="dot red" /></div>
            <h2>The hangar is empty.</h2>
            <p>Import a device CSV from Intune, Jamf or a spreadsheet — hostname, OS, last patch, last check-in — and PatchLedger grades every machine against your patch policy. No agent, no login, data stays on this device.</p>
            <div className="row center">
              <button className="cta" onClick={() => setTab('import')}>Import device CSV</button>
              <button onClick={() => setSt(s => ({ ...s, devices: L.samples(Date.now()) }))}>Load sample fleet</button>
              <button onClick={() => setForm(blankDevice())}>Add one device</button>
            </div>
          </section>
        ) : <>
          <section className="metrics">
            <div className="metric hero"><strong>{stats.pct}%</strong><span>compliant — {stats.compliant} of {stats.eligible} eligible{stats.exempt ? ` (${stats.exempt} exempt, separate)` : ''}</span></div>
            <div className="metric red"><strong>{stats.counts.overdue + stats.counts.eol}</strong><span>overdue / OS end-of-life</span></div>
            <div className="metric amber"><strong>{stats.counts['reboot-pending'] + stats.counts.stale + stats.counts.unknown}</strong><span>reboot-pending / stale / unknown</span></div>
            <div className="metric"><strong>{stats.total}</strong><span>devices tracked{st.lastImport ? ` · imported ${st.lastImport.slice(0, 10)}` : ''}</span></div>
          </section>
          <p className="note">Policy: critical {st.policy.criticalDays}d · standard {st.policy.standardDays}d · routine {st.policy.routineDays}d · reboot grace {st.policy.rebootGraceDays}d · stale after {st.policy.staleDays}d without check-in. Stale and unknown stay in the denominator — missing data is never counted compliant.{L.inFreeze(st.policy, now) ? ' Inside a freeze window: overdue still counted, chase after freeze.' : ''}</p>
          <div className="row">
            <button onClick={refreshEol}>Check OS end-of-life (live)</button>
            <button onClick={() => { snapshot('manual'); setMsg('Compliance snapshot recorded with current policy.'); }}>Record snapshot</button>
            <button onClick={alerts}>Overdue alerts</button>
            <button onClick={() => download('patchledger-chase-list.csv', L.chaseCsv(st.devices, st.policy, now, eolMap))}>Export chase list</button>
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
                  <polyline fill="none" stroke="#1d9e62" strokeWidth="3" points={trend.map((s, i) => `${i * 28 + 10},${58 - s.pct * 0.52}`).join(' ')} />
                  {trend.map((s, i) => <circle key={i} cx={i * 28 + 10} cy={58 - s.pct * 0.52} r="4" fill="#33526b" />)}
                </svg>
                <p className="dim">{trend[0].at.slice(0, 10)} {trend[0].pct}% → {trend[trend.length - 1].at.slice(0, 10)} {trend[trend.length - 1].pct}%</p></>}
            </div>
          </section>
        </>}
      </>}

      {tab === 'fleet' && <>
        <div className="row">
          <input className="search" placeholder="Search hostname, owner, dept, OS…" value={query} onChange={e => setQuery(e.target.value)} />
          <select value={filter} onChange={e => setFilter(e.target.value)}>
            <option value="all">All states</option>
            {Object.keys(STATE_LABEL).map(s => <option key={s} value={s}>{s}</option>)}
          </select>
        </div>
        <section className="cards">
          {visible.map(({ d, v }) => (
            <article className="card" key={d.id}>
              <div className="card-head"><b className="mono">{d.hostname}</b>{d.sample && <span className="tag">SAMPLE</span>}<span className={`state ${v.state}`}>{STATE_LABEL[v.state]}</span></div>
              <p className="dim">{d.os} {d.osVersion || 'version unknown'} · {d.owner || 'no owner'}{d.dept ? ' · ' + d.dept : ''} · ring {d.ring}</p>
              <dl>
                <div><dt>Last patch</dt><dd>{d.lastPatch || 'unknown'}{v.ageDays !== null ? ` (${v.ageDays}d ago)` : ''}</dd></div>
                <div><dt>Last check-in</dt><dd>{d.lastCheckin || 'unknown'}</dd></div>
                <div><dt>Pending</dt><dd>{d.pending === null ? 'unknown' : d.pending}{d.rebootPending ? ' · reboot pending' : ''}</dd></div>
                <div><dt>OS lifecycle</dt><dd>{eolMap[d.id] ? (eolMap[d.id]!.eol ? `EOL ${eolMap[d.id]!.eol} (${eolMap[d.id]!.cycle})` : `supported (${eolMap[d.id]!.cycle})`) : 'not checked / unmatched'}</dd></div>
              </dl>
              <p className="why">{v.why}</p>
              <div className="row">
                <button onClick={() => setForm({ ...d })}>Edit</button>
                <button onClick={() => setSt(s => ({ ...s, devices: s.devices.map(x => x.id === d.id ? { ...x, lastPatch: L.isoDay(Date.now()), lastCheckin: L.isoDay(Date.now()), pending: 0, rebootPending: false, rebootSince: '' } : x) }))}>Mark patched today</button>
                <button className="danger" onClick={() => setSt(s => ({ ...s, devices: s.devices.filter(x => x.id !== d.id) }))}>Remove</button>
              </div>
            </article>))}
          {visible.length === 0 && <p className="note">No devices match.</p>}
        </section>
      </>}

      {tab === 'waves' && <section className="panel">
        <h3>Patch waves & policy</h3>
        <p className="note">Rings roll out in order: pilot first, then broad, critical systems on their own window. Freeze windows pause chasing, never the counting.</p>
        <div className="form-grid">
          {([['criticalDays', 'Critical patches within (days)'], ['standardDays', 'Standard security within (days)'], ['routineDays', 'Routine within (days)'], ['rebootGraceDays', 'Reboot grace (days)'], ['checkinDays', 'Expected check-in every (days)'], ['staleDays', 'Stale after no check-in (days)'], ['dueSoonDays', 'Due-soon warning (days)']] as const).map(([k, label]) =>
            <label key={k}>{label}<input type="number" min={0} value={st.policy[k]} onChange={e => setSt(s => ({ ...s, policy: { ...s.policy, [k]: Math.max(0, parseInt(e.target.value) || 0) } }))} /></label>)}
          {([['wavePilot', 'Pilot wave date'], ['waveBroad', 'Broad wave date'], ['waveCritical', 'Critical wave date'], ['freezeFrom', 'Freeze from'], ['freezeTo', 'Freeze to']] as const).map(([k, label]) =>
            <label key={k}>{label}<input type="date" value={st.policy[k]} onChange={e => setSt(s => ({ ...s, policy: { ...s.policy, [k]: e.target.value } }))} /></label>)}
        </div>
        <h4>Ring strength</h4>
        {(['pilot', 'broad', 'critical'] as const).map(r => {
          const b = stats.byRing[r];
          return <div className="bar-row" key={r}><span>{r}</span><div className="bar"><i style={{ width: (b?.pct ?? 100) + '%' }} /></div><b>{b ? b.pct + '%' : '—'}</b><span className="dim">{b ? `${b.compliant}/${b.eligible}` : 'no devices'}</span></div>;
        })}
      </section>}

      {tab === 'import' && <section className="panel">
        <h3>Import device CSV</h3>
        <p className="note">From Intune, Jamf, Kandji or a spreadsheet. Recognised columns include DeviceName/Hostname, SerialNumber, PrimaryUser/Owner, Department, OS, OSVersion, LastPatchDate, LastSync/LastCheckIn, PendingUpdates, RebootPending, Ring. Matching is hostname + serial; preview first, nothing applied until you confirm. Dates like 20/12/2026 read day-first.</p>
        <div className="row">
          <button className="cta" onClick={() => fileRef.current?.click()}>Choose CSV file</button>
          <input ref={fileRef} type="file" accept=".csv,text/csv" hidden onChange={e => e.target.files?.[0] && onCsv(e.target.files[0])} />
          <button onClick={() => download('patchledger-template.csv', 'hostname,serial,owner,dept,os,osVersion,lastPatch,lastCheckin,pending,rebootPending,ring\nLT-001,ABC123,Alice,Engineering,Windows,11 25H2,2026-12-20,2026-12-25,0,no,broad\n')}>Download template</button>
        </div>
        {preview && <div className="preview">
          <p><b>{preview.add.length}</b> new · <b>{preview.update.length}</b> updated · <b>{preview.skipped}</b> skipped</p>
          {preview.warnings.map((w, i) => <p className="warn" key={i}>{w}</p>)}
          <ul>{[...preview.add.slice(0, 8), ...preview.update.slice(0, 8)].map(d => <li key={d.id} className="mono">{d.hostname} · {d.os} {d.osVersion} · patched {d.lastPatch || '?'}</li>)}</ul>
          <div className="row"><button className="cta" onClick={applyImport}>Apply import + snapshot</button><button onClick={() => setPreview(null)}>Discard</button></div>
        </div>}
      </section>}

      {tab === 'vault' && <section className="panel">
        <h3>Vault — backup, restore, privacy</h3>
        <p className="note">Everything lives on this device (local storage). No login, no server, no agent. PatchLedger grades imported/manual data — it cannot verify a machine itself, and reports say so. OS lifecycle checks send only the OS product name to endoflife.date.</p>
        <div className="row">
          <button onClick={() => download('patchledger-backup.json', JSON.stringify(st, null, 2), 'application/json')}>Export JSON backup</button>
          <button onClick={() => backupRef.current?.click()}>Restore backup</button>
          <input ref={backupRef} type="file" accept=".json,application/json" hidden onChange={async e => {
            const f = e.target.files?.[0]; if (!f) return;
            try { const s = JSON.parse(await f.text()); setSt({ ...blank, ...s, policy: { ...L.DEFAULT_POLICY, ...(s.policy || {}) } }); setMsg('Backup restored.'); }
            catch { setMsg('That file is not a PatchLedger backup.'); }
          }} />
          <button onClick={() => download('patchledger-chase-list.csv', L.chaseCsv(st.devices, st.policy, now, eolMap))}>Chase list CSV</button>
        </div>
        <h4>Snapshots ({st.snapshots.length})</h4>
        <ul>{st.snapshots.slice(-8).reverse().map((s, i) => <li key={i}>{s.at.slice(0, 10)} · {s.pct}% ({s.compliant}/{s.eligible}) · {s.source} · policy {s.policy.criticalDays}/{s.policy.standardDays}/{s.policy.routineDays}d</li>)}</ul>
        <div className="row">
          <button onClick={() => setSt(s => ({ ...s, devices: s.devices.filter(d => !d.sample) }))}>Clear samples</button>
          <button className="danger" onClick={() => { setSt(blank); setMsg('All PatchLedger data cleared from this device.'); }}>Clear everything</button>
        </div>
        <p className="dim">PatchLedger v0.1.0 · App #008 of the SaaS 200 campaign · local-first, no login</p>
      </section>}

      {form && <div className="overlay" role="dialog" aria-label="Device editor"><div className="sheet">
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
          <label>Pending updates<input type="number" min={0} value={form.pending ?? ''} onChange={e => setForm({ ...form, pending: e.target.value === '' ? null : parseInt(e.target.value) })} /></label>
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
        <h1>PatchLedger — Patch Compliance Report</h1>
        <p>Generated {new Date(now).toLocaleString()} · Source: imported/manual device data{st.lastImport ? `, last import ${st.lastImport.slice(0, 10)}` : ''} — not agent-verified. OS lifecycle: endoflife.date{eolFetched ? ` fetched ${eolFetched.slice(0, 10)}` : ' (not fetched)'}.</p>
        <p>Policy snapshot: critical {st.policy.criticalDays}d, standard {st.policy.standardDays}d, routine {st.policy.routineDays}d, reboot grace {st.policy.rebootGraceDays}d, stale after {st.policy.staleDays}d. Stale/unknown counted in denominator; exempt excluded and listed separately.</p>
        <h2>{stats.pct}% compliant ({stats.compliant}/{stats.eligible} eligible, {stats.exempt} exempt, {stats.total} total)</h2>
        <table><thead><tr><th>Hostname</th><th>Owner</th><th>OS</th><th>State</th><th>Why</th><th>Last patch</th><th>Check-in</th></tr></thead>
          <tbody>{st.devices.map(d => { const v = L.verdict(d, st.policy, now, eolMap[d.id]); return <tr key={d.id}><td>{d.hostname}</td><td>{d.owner}</td><td>{d.os} {d.osVersion}</td><td>{v.state}</td><td>{v.why}</td><td>{d.lastPatch || 'unknown'}</td><td>{d.lastCheckin || 'unknown'}</td></tr>; })}</tbody></table>
      </section>
      <footer>PatchLedger v0.1.0 · App #008 · local-first, no login · proves posture from your data, installs nothing</footer>
    </div>
  );
}
