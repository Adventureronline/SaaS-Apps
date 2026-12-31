import { useEffect, useMemo, useState } from 'react';
import { auditCsv, canDispose, daysOverdue, deleteBy, findings, isoDay, parseImport, sampleData, statusOf, summary, type Disposal, type RecordSet } from './lib';

const KEY = 'retentionradar-v1';
const uid = () => Math.random().toString(36).slice(2, 10);
function load(): { records: RecordSet[]; disposals: Disposal[] } {
  try { const raw = localStorage.getItem(KEY); if (raw) { const j = JSON.parse(raw); if (Array.isArray(j.records)) return j; } } catch {}
  return sampleData();
}
const download = (name: string, text: string, type = 'text/plain') => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
};
const badge = (s: string) => ({ 'delete-now': '🔴 Delete now', 'hold-protected': '🛡️ Hold-protected', 'due-soon': '🟠 Due soon', active: '🟢 Active', disposed: '⚪ Disposed', invalid: '⚠️ Invalid dates' } as any)[s];

export default function App() {
  const [tab, setTab] = useState('Radar');
  const [state, setState] = useState(load);
  const [msg, setMsg] = useState('SAMPLE inventory loaded — import your real data inventory to sweep it. Nothing leaves this device.');
  const [importText, setImportText] = useState('');
  const [form, setForm] = useState({ system: '', category: '', owner: '', legalBasis: '', collectedDate: '', retentionDays: '365', records: '0', sensitivity: 'medium' });
  const [disp, setDisp] = useState({ recordId: '', method: '', actor: '', recordsDestroyed: '0', certificate: '', note: '' });
  useEffect(() => { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch {} }, [state]);
  const { records, disposals } = state;
  const sum = useMemo(() => summary(records), [records]);
  const finds = useMemo(() => findings(records, disposals), [records, disposals]);
  const sorted = [...records].sort((a, b) => daysOverdue(b) - daysOverdue(a));

  const addRecord = () => {
    if (!form.system.trim() || !form.category.trim() || !form.collectedDate) { setMsg('System, category and collected date are required.'); return; }
    const r: RecordSet = { id: uid(), system: form.system.trim(), category: form.category.trim(), owner: form.owner.trim(), legalBasis: form.legalBasis.trim(), collectedDate: form.collectedDate, retentionDays: Math.max(0, parseInt(form.retentionDays) || 0), records: Math.max(0, parseInt(form.records) || 0), sensitivity: form.sensitivity as any, legalHold: false, holdReason: '', holdSince: '', disposed: false };
    setState(s => ({ ...s, records: [r, ...s.records] })); setMsg(`Added ${r.system} / ${r.category} — status: ${badge(statusOf(r))}.`);
  };
  const toggleHold = (r: RecordSet) => {
    if (!r.legalHold) {
      const reason = prompt(`Legal hold reason / matter for ${r.system} / ${r.category} (required):`) ?? '';
      if (!reason.trim()) { setMsg('Hold not placed — a reason/matter is required.'); return; }
      setState(s => ({ ...s, records: s.records.map(x => x.id === r.id ? { ...x, legalHold: true, holdReason: reason.trim(), holdSince: isoDay(Date.now()) } : x) }));
      setMsg(`🛡️ Hold placed on ${r.system}. Deletion is paused even if past delete-by.`);
    } else {
      if (!confirm(`Release legal hold on ${r.system} / ${r.category}? If past delete-by it becomes delete-now.`)) return;
      setState(s => ({ ...s, records: s.records.map(x => x.id === r.id ? { ...x, legalHold: false, holdReason: '', holdSince: '' } : x) }));
      setMsg(`Hold released on ${r.system}.`);
    }
  };
  const logDisposal = () => {
    const r = records.find(x => x.id === disp.recordId) ?? sorted[0];
    if (!r) { setMsg('Add a record set first.'); return; }
    const gate = canDispose(r);
    if (!gate.ok) { setMsg(`⛔ Disposal blocked for ${r.system}: ${gate.reason}`); return; }
    if (!disp.method.trim() || !disp.actor.trim()) { setMsg('Method and actor are required for disposal evidence.'); return; }
    const d: Disposal = { id: uid(), recordId: r.id, date: isoDay(Date.now()), method: disp.method.trim(), actor: disp.actor.trim(), recordsDestroyed: Math.max(0, parseInt(disp.recordsDestroyed) || 0), certificate: disp.certificate.trim(), note: disp.note.trim() };
    setState(s => ({ records: s.records.map(x => x.id === r.id && d.recordsDestroyed >= x.records ? { ...x, disposed: true } : x), disposals: [d, ...s.disposals] }));
    setMsg(`Disposal logged for ${r.system} (${gate.reason})`);
  };
  const doImport = () => {
    try {
      const { records: got, skipped } = parseImport(importText);
      if (!got.length) { setMsg('Nothing importable found — check the CSV headers / JSON shape.'); return; }
      setState(s => ({ ...s, records: [...got, ...s.records.filter(r => !got.some(g => g.id === r.id))] }));
      setMsg(`Imported ${got.length} record sets${skipped ? `, skipped ${skipped} bad/duplicate rows` : ''}. Sweep updated.`);
    } catch (e: any) { setMsg(`Import failed: ${e.message}`); }
  };

  return <div className="app">
    <header>
      <div className="radar" aria-hidden>◎</div>
      <div><h1>RETENTIONRADAR</h1><p>What data do we keep, how long may we keep it, and what's past its delete date?</p></div>
      <nav>{['Radar', 'Inventory', 'Holds', 'Disposal', 'Data'].map(t => <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{t}</button>)}</nav>
    </header>
    <div className="ticker">{sum.deleteNow} delete-now · {sum.holdProtected} hold-protected · {sum.dueSoon} due ≤30d · {sum.recordsOverdue.toLocaleString()} records overdue · {sum.recordsHeld.toLocaleString()} held</div>
    <p className="msg" role="status">{msg}</p>

    {tab === 'Radar' && <>
      <section className="cards">
        <div className="card red"><b>{sum.deleteNow}</b><span>delete now</span></div>
        <div className="card amber"><b>{sum.holdProtected}</b><span>hold-protected (do NOT delete)</span></div>
        <div className="card"><b>{sum.dueSoon}</b><span>due within 30 days</span></div>
        <div className="card"><b>{sum.total}</b><span>record sets tracked</span></div>
      </section>
      <section className="panel"><h2>Sweep findings — act in this order</h2>
        {finds.length === 0 && <p>No findings. Everything is within retention or properly held.</p>}
        {finds.map((f, i) => <div key={i} className={`finding ${f.severity}`}><b>{f.severity.toUpperCase()}</b> {f.message}</div>)}
      </section>
    </>}

    {tab === 'Inventory' && <>
      <section className="panel"><h2>Add record set</h2><div className="grid">
        {(['system', 'category', 'owner', 'legalBasis'] as const).map(k => <label key={k}>{k}<input value={(form as any)[k]} onChange={e => setForm({ ...form, [k]: e.target.value })} /></label>)}
        <label>collected date<input type="date" value={form.collectedDate} onChange={e => setForm({ ...form, collectedDate: e.target.value })} /></label>
        <label>retention days<input type="number" min="0" value={form.retentionDays} onChange={e => setForm({ ...form, retentionDays: e.target.value })} /></label>
        <label>records<input type="number" min="0" value={form.records} onChange={e => setForm({ ...form, records: e.target.value })} /></label>
        <label>sensitivity<select value={form.sensitivity} onChange={e => setForm({ ...form, sensitivity: e.target.value })}>{['low', 'medium', 'high', 'special'].map(s => <option key={s}>{s}</option>)}</select></label>
      </div><button className="primary" onClick={addRecord}>Add to radar</button></section>
      <section className="panel"><h2>Inventory by days overdue</h2>
        {sorted.map(r => { const db = deleteBy(r); return <div key={r.id} className="row">
          <div><b>{r.system}</b> / {r.category}<br /><small>owner {r.owner || '—'} · basis {r.legalBasis || '—'} · collected {r.collectedDate} · keep {r.retentionDays}d · delete-by {db === null ? 'unknown' : isoDay(db)} · {r.records.toLocaleString()} records · {r.sensitivity}</small></div>
          <span className="badge">{badge(statusOf(r))}{daysOverdue(r) ? ` · ${daysOverdue(r)}d over` : ''}</span>
          <button onClick={() => toggleHold(r)}>{r.legalHold ? 'Release hold' : 'Place hold'}</button>
          <button onClick={() => { if (confirm(`Remove ${r.system} / ${r.category} from inventory?`)) setState(s => ({ ...s, records: s.records.filter(x => x.id !== r.id) })); }}>Remove</button>
        </div>; })}
      </section>
    </>}

    {tab === 'Holds' && <section className="panel"><h2>Legal holds — deletion paused</h2>
      {records.filter(r => r.legalHold).length === 0 && <p>No legal holds. Overdue data with no hold is delete-now.</p>}
      {records.filter(r => r.legalHold).map(r => <div key={r.id} className="row"><div><b>{r.system}</b> / {r.category}<br /><small>{r.holdReason} · since {r.holdSince || 'unknown'} · {daysOverdue(r)}d past delete-by — protected, not deletable</small></div>
        <span className="badge">{badge(statusOf(r))}</span><button onClick={() => toggleHold(r)}>Release hold</button></div>)}
      <p className="hint">Rule: a hold always wins over retention. Releasing a hold on overdue data makes it delete-now immediately.</p>
    </section>}

    {tab === 'Disposal' && <>
      <section className="panel"><h2>Log a disposal</h2><div className="grid">
        <label>record set<select value={disp.recordId} onChange={e => setDisp({ ...disp, recordId: e.target.value })}><option value="">(most overdue)</option>{sorted.map(r => <option key={r.id} value={r.id}>{r.system} / {r.category}{r.legalHold ? ' — HELD' : ''}</option>)}</select></label>
        {(['method', 'actor', 'certificate', 'note'] as const).map(k => <label key={k}>{k}<input value={(disp as any)[k]} onChange={e => setDisp({ ...disp, [k]: e.target.value })} placeholder={k === 'method' ? 'e.g. Crypto-shredding' : ''} /></label>)}
        <label>records destroyed<input type="number" min="0" value={disp.recordsDestroyed} onChange={e => setDisp({ ...disp, recordsDestroyed: e.target.value })} /></label>
      </div><button className="primary" onClick={logDisposal}>Log disposal</button>
      <p className="hint">Held record sets are blocked here and in the server API (409). Destroying all records marks the set disposed.</p></section>
      <section className="panel"><h2>Disposal log</h2>
        {disposals.length === 0 && <p>No disposals logged yet.</p>}
        {disposals.map(d => { const r = records.find(x => x.id === d.recordId); return <div key={d.id} className="row"><div><b>{r ? `${r.system} / ${r.category}` : d.recordId}</b><br /><small>{d.date} · {d.method} · by {d.actor} · {d.recordsDestroyed.toLocaleString()} destroyed{d.certificate ? ` · cert ${d.certificate}` : ''}{d.note ? ` · ${d.note}` : ''}</small></div></div>; })}
      </section>
    </>}

    {tab === 'Data' && <section className="panel"><h2>Import / export</h2>
      <p className="hint">CSV headers: id,system,category,owner,legalBasis,collectedDate,retentionDays,records,sensitivity,legalHold,holdReason — or a JSON array of the same fields. Bad/duplicate rows are skipped and counted.</p>
      <textarea rows={8} value={importText} onChange={e => setImportText(e.target.value)} placeholder={'id,system,category,owner,legalBasis,collectedDate,retentionDays,records,sensitivity,legalHold,holdReason\ncrm,CRM,Leads,Growth,Consent,2024-01-01,730,18400,medium,no,'} />
      <div className="actions">
        <button className="primary" onClick={doImport}>Import</button>
        <button onClick={() => download('retention-audit.csv', auditCsv(records, disposals), 'text/csv')}>Audit CSV</button>
        <button onClick={() => download('retentionradar-backup.json', JSON.stringify(state, null, 2), 'application/json')}>JSON backup</button>
        <button onClick={() => { setState(sampleData()); setMsg('SAMPLE inventory restored.'); }}>Reset sample</button>
        <button onClick={() => { if (confirm('Clear all inventory and disposal log?')) setState({ records: [], disposals: [] }); }}>Clear all</button>
      </div>
    </section>}
    <footer>RetentionRadar v0.1.0 · local-first, no login, zero AI calls · plans &amp; evidences deletion — it does not delete from your systems · Backend: Python FastAPI + PostgreSQL in server/</footer>
  </div>;
}
