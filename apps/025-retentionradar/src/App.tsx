import { useEffect, useMemo, useState } from 'react';
import { auditCsv, daysOverdue, deleteBy, dpdpReadiness, effectiveRecords, exportBackup,
  findings, hasReal, hasSample, isSampleRecord, isoDay, mergeImport, addRecordToState, parseImport,
  purgeSample, remainingRecords, removeDisposal, applyDisposal, sampleData, statusOf, summary,
  updateRecord, type Disposal, type RadarState, type RecordSet } from './lib';

const KEY = 'retentionradar-v1';
const uid = () => Math.random().toString(36).slice(2, 10);
function load(): RadarState {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const j = JSON.parse(raw);
      if (Array.isArray(j.records)) {
        const s: RadarState = { records: j.records, disposals: Array.isArray(j.disposals) ? j.disposals : [] };
        // legacy mixed state: real data already exists, so SAMPLE is purged
        return hasReal(s) && hasSample(s) ? purgeSample(s) : s;
      }
    }
  } catch {}
  return sampleData();
}
const download = (name: string, text: string, type = 'text/plain') => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
};
const badge = (r: RecordSet, disposals: Disposal[]) => {
  const s = statusOf(r, undefined, disposals);
  if (s === 'due-soon' && r.legalHold) return '🛡️ Due soon · HELD — do not dispose';
  return ({ 'delete-now': '🔴 Delete now', 'hold-protected': '🛡️ Hold-protected', 'due-soon': '🟠 Due soon', active: '🟢 Active', disposed: '⚪ Disposed', invalid: '⚠️ Unknown delete-by' } as any)[s];
};
const fmtCount = (n: number | null) => n === null ? 'unknown' : n.toLocaleString();
const blankForm = { system: '', category: '', owner: '', legalBasis: '', collectedDate: '', retentionDays: '365', records: '', sensitivity: 'medium', legalHold: false, holdReason: '', holdSince: '', disposed: false };

export default function App() {
  const [tab, setTab] = useState('Radar');
  const [state, setState] = useState<RadarState>(load);
  const samplePresent = hasSample(state);
  const [msg, setMsg] = useState(() => hasSample(load())
    ? 'SAMPLE inventory loaded — import or add your real data and the sample is cleared automatically. Nothing leaves this device.'
    : 'Your inventory is loaded. Nothing leaves this device.');
  const [importText, setImportText] = useState('');
  const [form, setForm] = useState(blankForm);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [disp, setDisp] = useState({ recordId: '', method: '', actor: '', recordsDestroyed: '', certificate: '', note: '' });
  useEffect(() => { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch {} }, [state]);
  const { records, disposals } = state;
  const sum = useMemo(() => summary(records, undefined, disposals), [records, disposals]);
  const finds = useMemo(() => findings(records, disposals), [records, disposals]);
  const dpdp = useMemo(() => dpdpReadiness(records, undefined, disposals), [records, disposals]);
  const shown = effectiveRecords(records);
  const sorted = [...shown].sort((a, b) => (daysOverdue(b) ?? -1) - (daysOverdue(a) ?? -1));
  const sampleOnly = sum.sampleOnly;

  const formRecord = (id: string): RecordSet | null => {
    if (!form.system.trim() || !form.category.trim()) { setMsg('System and category are required.'); return null; }
    if (form.legalHold && !form.holdReason.trim()) { setMsg('A legal hold requires a reason/matter.'); return null; }
    const retention = form.retentionDays.trim() === '' ? null : parseInt(form.retentionDays);
    const count = form.records.trim() === '' ? null : parseInt(form.records);
    return { id, system: form.system.trim(), category: form.category.trim(), owner: form.owner.trim(),
      legalBasis: form.legalBasis.trim(), collectedDate: form.collectedDate,
      retentionDays: retention !== null && Number.isFinite(retention) && retention >= 0 ? retention : null,
      records: count !== null && Number.isFinite(count) && count >= 0 ? count : null,
      sensitivity: form.sensitivity as any, legalHold: form.legalHold,
      holdReason: form.legalHold ? form.holdReason.trim() : '',
      holdSince: form.legalHold ? (form.holdSince || isoDay(Date.now())) : '',
      disposed: form.disposed, source: 'Manual entry', checkedAt: isoDay(Date.now()) };
  };
  const addRecord = () => {
    const r = formRecord(uid()); if (!r) return;
    const { state: next, purgedSample } = addRecordToState(state, r);
    setState(next); setForm(blankForm);
    setMsg(`Added ${r.system} / ${r.category} — status: ${badge(r, [])}.${purgedSample ? ' SAMPLE data cleared.' : ''}${r.retentionDays === null ? ' Retention is unknown, so delete-by cannot be calculated yet.' : ''}`);
  };
  const startEdit = (r: RecordSet) => {
    setEditingId(r.id);
    setForm({ system: r.system, category: r.category, owner: r.owner, legalBasis: r.legalBasis,
      collectedDate: r.collectedDate, retentionDays: r.retentionDays === null ? '' : String(r.retentionDays),
      records: r.records === null ? '' : String(r.records), sensitivity: r.sensitivity,
      legalHold: r.legalHold, holdReason: r.holdReason, holdSince: r.holdSince, disposed: r.disposed });
    setTab('Inventory'); setMsg(`Editing ${r.system} / ${r.category} — blank retention/count stays unknown, never 0.`);
  };
  const saveEdit = () => {
    if (!editingId) return;
    const r = formRecord(editingId); if (!r) return;
    setState(s => updateRecord(s, editingId, r));
    setEditingId(null); setForm(blankForm);
    setMsg(`Saved ${r.system} / ${r.category} — status: ${badge(r, disposals)}.`);
  };
  const toggleHold = (r: RecordSet) => {
    if (!r.legalHold) {
      const reason = prompt(`Legal hold reason / matter for ${r.system} / ${r.category} (required):`) ?? '';
      if (!reason.trim()) { setMsg('Hold not placed — a reason/matter is required.'); return; }
      setState(s => updateRecord(s, r.id, { legalHold: true, holdReason: reason.trim(), holdSince: isoDay(Date.now()) }));
      setMsg(`🛡️ Hold placed on ${r.system}. Deletion is paused even if past delete-by or due soon.`);
    } else {
      if (!confirm(`Release legal hold on ${r.system} / ${r.category}? If past delete-by it becomes delete-now.`)) return;
      setState(s => updateRecord(s, r.id, { legalHold: false, holdReason: '', holdSince: '' }));
      setMsg(`Hold released on ${r.system}.`);
    }
  };
  const logDisposal = () => {
    const r = records.find(x => x.id === disp.recordId) ?? sorted[0];
    if (!r) { setMsg('Add a record set first.'); return; }
    if (!disp.method.trim() || !disp.actor.trim()) { setMsg('Method and actor are required for disposal evidence.'); return; }
    const amount = disp.recordsDestroyed.trim() === '' ? null : parseInt(disp.recordsDestroyed);
    const d: Disposal = { id: uid(), recordId: r.id, date: isoDay(Date.now()), method: disp.method.trim(),
      actor: disp.actor.trim(), recordsDestroyed: amount !== null && Number.isFinite(amount) ? amount : null,
      certificate: disp.certificate.trim(), note: disp.note.trim(), source: 'Manual entry', checkedAt: isoDay(Date.now()) };
    const res = applyDisposal(state, d);
    if (!res.ok) { setMsg(`⛔ Disposal blocked for ${r.system}: ${res.reason}`); return; }
    setState(res.state);
    setMsg(`Disposal logged for ${r.system}. ${res.reason}`);
  };
  const doImport = () => {
    try {
      const imp = parseImport(importText, { checkedAt: isoDay(Date.now()) });
      if (!imp.records.length && !imp.disposals.length) { setMsg('Nothing importable found — check the CSV headers / JSON shape.'); return; }
      const merged = mergeImport(state, imp);
      setState(merged.state); setImportText('');
      const lifecycle = imp.format === 's3-lifecycle' || imp.format === 'azure-lifecycle';
      setMsg(merged.restored
        ? `Backup restored: ${imp.records.length} record sets and ${imp.disposals.length} disposals${imp.sample ? ' (SAMPLE backup)' : ''}.`
        : `Imported ${imp.records.length} record sets (${imp.format}): ${merged.added} new, ${merged.updated} updated (deduped)${imp.skipped ? `, skipped ${imp.skipped} bad/duplicate rows` : ''}.${merged.purgedSample ? ' SAMPLE data cleared.' : ''}${lifecycle ? ' Lifecycle policies carry no collected date or record count — those stay unknown until you Edit each set.' : ''}`);
    } catch (e: any) { setMsg(`Import failed: ${e.message}`); }
  };
  const exportTag = sampleOnly ? 'SAMPLE-' : '';

  return <div className="app">
    <header>
      <div className="radar" aria-hidden>◎</div>
      <div><h1>RETENTIONRADAR</h1><p>What data do we keep, how long may we keep it, and what's past its delete date?</p></div>
      <nav>{['Radar', 'Inventory', 'Holds', 'Disposal', 'Data'].map(t => <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{t}</button>)}</nav>
    </header>
    {samplePresent && <div className="ticker">SAMPLE data{sampleOnly ? '' : ' present but excluded from totals'} — import or add real data to clear it. Exports are labelled SAMPLE.</div>}
    <div className="ticker">{sampleOnly ? 'SAMPLE · ' : ''}{sum.deleteNow} delete-now · {sum.holdProtected} hold-protected · {sum.dueSoon} due ≤30d{sum.heldDueSoon ? ` · ${sum.heldDueSoon} held due ≤30d (do not dispose)` : ''} · {sum.recordsOverdue.toLocaleString()} records overdue · {sum.recordsHeld.toLocaleString()} held{sum.unknownCountSets ? ` · ${sum.unknownCountSets} set(s) with unknown count excluded from record totals` : ''}</div>
    <p className="msg" role="status">{msg}</p>

    {tab === 'Radar' && <>
      <section className="cards">
        <div className="card red"><b>{sum.deleteNow}</b><span>delete now{sampleOnly ? ' (SAMPLE)' : ''}</span></div>
        <div className="card amber"><b>{sum.holdProtected}</b><span>hold-protected (do NOT delete)</span></div>
        <div className="card"><b>{sum.dueSoon}</b><span>due within 30 days{sum.heldDueSoon ? ` (+${sum.heldDueSoon} held)` : ''}</span></div>
        <div className="card"><b>{sum.total}</b><span>record sets tracked{sum.invalid ? ` · ${sum.invalid} unknown delete-by` : ''}</span></div>
      </section>
      <section className="panel"><h2>India DPDP readiness</h2>
        <p>{dpdp.message}</p><p className="hint">{dpdp.source}</p>
      </section>
      <section className="panel"><h2>Sweep findings — act in this order</h2>
        {finds.length === 0 && <p>No findings. Everything is within retention or properly held.</p>}
        {finds.map((f, i) => <div key={i} className={`finding ${f.severity}`}><b>{f.severity.toUpperCase()}</b> {f.message}</div>)}
      </section>
    </>}

    {tab === 'Inventory' && <>
      <section className="panel"><h2>{editingId ? 'Edit record set' : 'Add record set'}</h2><div className="grid">
        {(['system', 'category', 'owner', 'legalBasis'] as const).map(k => <label key={k}>{k}<input value={(form as any)[k]} onChange={e => setForm({ ...form, [k]: e.target.value })} /></label>)}
        <label>collected date<input type="date" value={form.collectedDate} onChange={e => setForm({ ...form, collectedDate: e.target.value })} /></label>
        <label>retention days (blank = unknown)<input type="number" min="0" value={form.retentionDays} onChange={e => setForm({ ...form, retentionDays: e.target.value })} /></label>
        <label>records (blank = unknown)<input type="number" min="0" value={form.records} onChange={e => setForm({ ...form, records: e.target.value })} /></label>
        <label>sensitivity<select value={form.sensitivity} onChange={e => setForm({ ...form, sensitivity: e.target.value })}>{['low', 'medium', 'high', 'special', 'unknown'].map(s => <option key={s}>{s}</option>)}</select></label>
        <label>legal hold<select value={form.legalHold ? 'yes' : 'no'} onChange={e => setForm({ ...form, legalHold: e.target.value === 'yes' })}><option value="no">no</option><option value="yes">yes — deletion paused</option></select></label>
        {form.legalHold && <>
          <label>hold reason / matter<input value={form.holdReason} onChange={e => setForm({ ...form, holdReason: e.target.value })} /></label>
          <label>hold since<input type="date" value={form.holdSince} onChange={e => setForm({ ...form, holdSince: e.target.value })} /></label>
        </>}
        <label>disposed<select value={form.disposed ? 'yes' : 'no'} onChange={e => setForm({ ...form, disposed: e.target.value === 'yes' })}><option value="no">no</option><option value="yes">yes</option></select></label>
      </div>
      {editingId
        ? <div className="actions"><button className="primary" onClick={saveEdit}>Save changes</button>
            <button onClick={() => { setEditingId(null); setForm(blankForm); }}>Cancel edit</button></div>
        : <button className="primary" onClick={addRecord}>Add to radar</button>}
      </section>
      <section className="panel"><h2>Inventory by days overdue</h2>
        {sorted.length === 0 && <p>No record sets yet — add one above or import in Data.</p>}
        {sorted.map(r => { const db = deleteBy(r); const od = daysOverdue(r); const rem = remainingRecords(r, disposals); return <div key={r.id} className="row">
          <div><b>{r.system}</b> / {r.category}{isSampleRecord(r) ? ' · SAMPLE' : ''}<br />
            <small>owner {r.owner || '—'} · basis {r.legalBasis || '—'} · collected {r.collectedDate || 'unknown'} · keep {r.retentionDays === null ? 'unknown' : `${r.retentionDays}d`} · delete-by {db === null ? 'unknown' : isoDay(db)} · {fmtCount(r.records)} records{rem !== null && r.records !== null && rem !== r.records ? ` · ${rem.toLocaleString()} remaining` : ''} · {r.sensitivity}
            {(r.source || r.checkedAt) && <><br />source: {r.source || 'unknown'} · checked {r.checkedAt || 'unknown'}</>}</small></div>
          <span className="badge">{badge(r, disposals)}{od ? ` · ${od}d over` : ''}</span>
          <button onClick={() => startEdit(r)}>Edit</button>
          <button onClick={() => toggleHold(r)}>{r.legalHold ? 'Release hold' : 'Place hold'}</button>
          <button onClick={() => { if (confirm(`Remove ${r.system} / ${r.category} from inventory?`)) setState(s => ({ records: s.records.filter(x => x.id !== r.id), disposals: s.disposals.filter(d => d.recordId !== r.id) })); }}>Remove</button>
        </div>; })}
      </section>
    </>}

    {tab === 'Holds' && <section className="panel"><h2>Legal holds — deletion paused</h2>
      {shown.filter(r => r.legalHold).length === 0 && <p>No legal holds. Overdue data with no hold is delete-now.</p>}
      {shown.filter(r => r.legalHold).map(r => { const od = daysOverdue(r); const db = deleteBy(r); return <div key={r.id} className="row"><div><b>{r.system}</b> / {r.category}<br />
        <small>{r.holdReason || 'no reason recorded'} · since {r.holdSince || 'unknown'} · {db === null ? 'delete-by unknown' : od && od > 0 ? `${od}d past delete-by` : `delete-by ${isoDay(db)}`} — protected, not deletable, do not schedule disposal</small></div>
        <span className="badge">{badge(r, disposals)}</span>
        <button onClick={() => startEdit(r)}>Edit</button>
        <button onClick={() => toggleHold(r)}>Release hold</button></div>; })}
      <p className="hint">Rule: a hold always wins over retention — overdue, due-soon, or active. Releasing a hold on overdue data makes it delete-now immediately.</p>
    </section>}

    {tab === 'Disposal' && <>
      <section className="panel"><h2>Log a disposal</h2><div className="grid">
        <label>record set<select value={disp.recordId} onChange={e => setDisp({ ...disp, recordId: e.target.value })}><option value="">(most overdue)</option>{sorted.map(r => { const rem = remainingRecords(r, disposals); return <option key={r.id} value={r.id}>{r.system} / {r.category}{r.legalHold ? ' — HELD' : ''}{rem !== null ? ` — ${rem.toLocaleString()} remaining` : ' — remaining unknown'}</option>; })}</select></label>
        {(['method', 'actor', 'certificate', 'note'] as const).map(k => <label key={k}>{k}<input value={(disp as any)[k]} onChange={e => setDisp({ ...disp, [k]: e.target.value })} placeholder={k === 'method' ? 'e.g. Crypto-shredding' : ''} /></label>)}
        <label>records destroyed<input type="number" min="1" value={disp.recordsDestroyed} onChange={e => setDisp({ ...disp, recordsDestroyed: e.target.value })} /></label>
      </div><button className="primary" onClick={logDisposal}>Log disposal</button>
      <p className="hint">Held record sets are blocked here and in the server API (409). Partial disposals accumulate and decrement the remaining count; the set is disposed only when the cumulative total covers it.</p></section>
      <section className="panel"><h2>Disposal log</h2>
        {disposals.length === 0 && <p>No disposals logged yet.</p>}
        {disposals.map(d => { const r = records.find(x => x.id === d.recordId); return <div key={d.id} className="row"><div><b>{r ? `${r.system} / ${r.category}` : d.recordId}</b>{d.sample ? ' · SAMPLE' : ''}<br />
          <small>{d.date} · {d.method} · by {d.actor} · {fmtCount(d.recordsDestroyed)} destroyed{d.certificate ? ` · cert ${d.certificate}` : ''}{d.note ? ` · ${d.note}` : ''}
          {(d.source || d.checkedAt) && <><br />source: {d.source || 'unknown'} · checked {d.checkedAt || 'unknown'}</>}</small></div>
          <button onClick={() => { if (confirm('Remove this disposal entry? The remaining count is restored.')) { setState(s => removeDisposal(s, d.id)); setMsg('Disposal entry removed — remaining count restored.'); } }}>Undo</button></div>; })}
      </section>
    </>}

    {tab === 'Data' && <section className="panel"><h2>Import / export</h2>
      <p className="hint">Accepted: CSV (id,system,category,owner,legalBasis,collectedDate,retentionDays,records,sensitivity,legalHold,holdReason), RoPA CSV (Processing activity, System, Lawful basis, Retention period like “7 years”/“Indefinite”), JSON array, AWS S3 lifecycle configuration JSON, Azure Blob lifecycle policy JSON, or a RetentionRadar JSON backup (restores record sets + disposals). Blank retention/count stays unknown, never 0. Re-importing the same ids updates in place instead of double-counting. First real import clears SAMPLE data. Imported sets carry source + checked-at provenance.</p>
      <textarea rows={8} value={importText} onChange={e => setImportText(e.target.value)} placeholder={'id,system,category,owner,legalBasis,collectedDate,retentionDays,records,sensitivity,legalHold,holdReason\ncrm,CRM,Leads,Growth,Consent,2024-01-01,730,18400,medium,no,'} />
      <div className="actions">
        <button className="primary" onClick={doImport}>Import</button>
        <button onClick={() => download(`retention-audit-${exportTag}${isoDay(Date.now())}.csv`, auditCsv(records, disposals), 'text/csv')}>Audit CSV{sampleOnly ? ' (SAMPLE)' : ''}</button>
        <button onClick={() => download(`retentionradar-${exportTag}backup.json`, exportBackup(state), 'application/json')}>JSON backup{sampleOnly ? ' (SAMPLE)' : ''}</button>
        <button onClick={() => { setState(sampleData()); setEditingId(null); setMsg('SAMPLE inventory restored.'); }}>Reset sample</button>
        <button onClick={() => { if (confirm('Clear all inventory and disposal log?')) { setState({ records: [], disposals: [] }); setMsg('Cleared. No record sets tracked.'); } }}>Clear all</button>
      </div>
    </section>}
    <footer>RetentionRadar v0.2.0 · local-first, no login, zero AI calls · plans &amp; evidences deletion — it does not delete from your systems · Backend: Python FastAPI + PostgreSQL in server/</footer>
  </div>;
}
