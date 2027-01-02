import { useEffect, useMemo, useRef, useState } from 'react';
import { State, Ticket, sampleState, summarize, evaluate, parseImport, mergeTickets,
  exportBackup, restoreBackup, reportMarkdown, uid, fmtH, Priority, Status } from './lib';

const KEY = 'slawatch-v1';
function load(): State {
  try { const raw = localStorage.getItem(KEY); if (raw) { const s = JSON.parse(raw);
    if (Array.isArray(s.tickets) && Array.isArray(s.policies)) return s; } } catch { /* fall through */ }
  return sampleState();
}
const download = (name: string, text: string) => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' })); a.download = name; a.click();
  URL.revokeObjectURL(a.href);
};
const badge = (s: string) => <span className={`badge ${s}`}>{s}</span>;

export default function App() {
  const [state, setState] = useState<State>(load);
  const [msg, setMsg] = useState('');
  const [preview, setPreview] = useState<{ tickets: Ticket[]; skipped: { row: number; reason: string }[] } | null>(null);
  const [filter, setFilter] = useState('all');
  const [form, setForm] = useState({ key: '', title: '', priority: 'P3' as Priority, team: '', status: 'open' as Status });
  const [editId, setEditId] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const backupRef = useRef<HTMLInputElement>(null);
  useEffect(() => { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { setMsg('Storage full — export a backup now.'); } }, [state]);

  const now = new Date();
  const sum = useMemo(() => summarize(state.tickets, state.policies, state.calendar, now), [state]);
  const hasSample = state.tickets.some(t => t.sample);
  const rows = state.tickets.map(t => ({ t, ev: evaluate(t, state.policies, state.calendar, now) }))
    .filter(x => filter === 'all' || x.ev.overall === filter);

  const onFile = async (f: File) => { const r = parseImport(await f.text(), f.name); setPreview(r);
    setMsg(`Preview: ${r.tickets.length} ticket(s), ${r.skipped.length} skipped. Confirm to import.`); };
  const confirmImport = () => { if (!preview) return;
    const m = mergeTickets(state.tickets, preview.tickets);
    setState(s => ({ ...s, tickets: m.tickets })); setPreview(null);
    setMsg(`Imported: ${m.added} added, ${m.updated} updated${hasSample ? ', SAMPLE purged' : ''}.`); };
  const addManual = () => {
    if (!form.title.trim()) { setMsg('Title required.'); return; }
    if (editId) { setState(s => ({ ...s, tickets: s.tickets.map(t => t.id === editId
      ? { ...t, key: form.key || t.key, title: form.title, priority: form.priority, team: form.team, status: form.status } : t) }));
      setEditId(null); setMsg('Ticket updated.'); }
    else { const t: Ticket = { id: uid(), key: form.key || `MAN-${Date.now().toString(36).toUpperCase()}`,
      title: form.title, priority: form.priority, status: form.status, team: form.team, assignee: '',
      createdAt: new Date().toISOString(), firstResponseAt: null, resolvedAt: null, pausedMinutes: 0,
      pauseStartedAt: form.status === 'paused' ? new Date().toISOString() : null, source: 'manual', checkedAt: new Date().toISOString() };
      setState(s => ({ ...s, tickets: [...s.tickets.filter(x => !x.sample), t] }));
      setMsg(hasSample ? 'Added — SAMPLE purged.' : 'Added.'); }
    setForm({ key: '', title: '', priority: 'P3', team: '', status: 'open' });
  };

  return <main>
    <header>
      <div className="watch" aria-hidden><div className="hand" /></div>
      <div><h1>SLAWatch</h1><p>Internal SLA monitor — breach, at-risk, met, or honestly unknown. Paused clocks freeze; cancelled tickets never count.</p></div>
    </header>
    {hasSample && <p className="sample">SAMPLE data shown — excluded from all metrics and exports. First real import or manual ticket purges it.</p>}
    {msg && <p className="msg" role="status">{msg}</p>}

    <section className="cards">
      <div className="card big"><span>Attainment</span><strong>{sum.attainmentPct == null ? 'unknown' : sum.attainmentPct + '%'}</strong>
        <small>over {sum.attainmentDenominator} resolved with known clocks</small></div>
      {[['Breach', sum.breach], ['At risk', sum.atRisk], ['Met / on track', sum.met], ['Unknown', sum.unknown], ['Paused', sum.paused], ['Cancelled (excluded)', sum.excluded]]
        .map(([k, v]) => <div className="card" key={k as string}><span>{k}</span><strong>{v}</strong></div>)}
    </section>

    <section className="panel"><h2>Import tickets</h2>
      <p>Jira JSON/CSV or ServiceNow export (number, short_description, priority, state, opened_at…). Preview first; re-import updates by key, never duplicates.</p>
      <input ref={fileRef} type="file" accept=".csv,.json,.ndjson,.txt" hidden
        onChange={e => e.target.files?.[0] && onFile(e.target.files[0])} />
      <button onClick={() => fileRef.current?.click()}>Choose file…</button>
      {preview && <div className="preview"><p>{preview.tickets.length} ready, {preview.skipped.length} skipped
        {preview.skipped.slice(0, 5).map(s => ` · row ${s.row}: ${s.reason}`).join('')}</p>
        <button onClick={confirmImport}>Confirm import</button> <button onClick={() => setPreview(null)}>Cancel</button></div>}
    </section>

    <section className="panel"><h2>{editId ? 'Edit ticket' : 'Add ticket'}</h2>
      <div className="form">
        <input placeholder="Key (optional)" value={form.key} onChange={e => setForm({ ...form, key: e.target.value })} />
        <input placeholder="Title" value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} />
        <select value={form.priority} onChange={e => setForm({ ...form, priority: e.target.value as Priority })}>
          {['P1','P2','P3','P4','unknown'].map(p => <option key={p}>{p}</option>)}</select>
        <select value={form.status} onChange={e => setForm({ ...form, status: e.target.value as Status })}>
          {['open','in-progress','paused','resolved','closed','cancelled','unknown'].map(p => <option key={p}>{p}</option>)}</select>
        <input placeholder="Team" value={form.team} onChange={e => setForm({ ...form, team: e.target.value })} />
        <button onClick={addManual}>{editId ? 'Save' : 'Add'}</button>
      </div>
    </section>

    <section className="panel"><h2>SLA policies (business hours, Mon–Fri {state.calendar.startHour}:00–{state.calendar.endHour}:00)</h2>
      <div className="form">{state.policies.map((p, i) => <label key={p.priority}>{p.priority} response / resolution
        <input type="number" min="0.25" step="0.25" value={p.responseHours} aria-label={`${p.priority} response hours`}
          onChange={e => setState(s => ({ ...s, policies: s.policies.map((x, j) => j === i ? { ...x, responseHours: +e.target.value } : x) }))} />
        <input type="number" min="0.25" step="0.25" value={p.resolutionHours} aria-label={`${p.priority} resolution hours`}
          onChange={e => setState(s => ({ ...s, policies: s.policies.map((x, j) => j === i ? { ...x, resolutionHours: +e.target.value } : x) }))} />
      </label>)}</div>
    </section>

    <section className="panel"><h2>Tickets</h2>
      <div className="form">{['all','breach','at-risk','met','unknown','excluded'].map(f =>
        <button key={f} className={filter === f ? 'on' : ''} onClick={() => setFilter(f)}>{f}</button>)}</div>
      {rows.length === 0 && <p>No tickets in this view{hasSample ? ' (sample excluded from metrics, shown under all)' : ''}.</p>}
      <ul className="list">{rows.map(({ t, ev }) => <li key={t.id}>
        <div><strong>{t.key}</strong> {t.title} {t.sample && <span className="badge sample-b">SAMPLE</span>} {badge(ev.overall)}
          {ev.paused && badge('paused')}</div>
        <small>{t.priority} · {t.status} · {t.team || 'no team'}{t.assignee ? ` · ${t.assignee}` : ''} · source {t.source}</small>
        <small>{ev.reasons.join(' · ')}</small>
        {!t.sample && <div className="actions">
          <button onClick={() => { setEditId(t.id); setForm({ key: t.key, title: t.title, priority: t.priority, team: t.team, status: t.status }); }}>Edit</button>
          <button onClick={() => confirm(`Delete ${t.key}?`) && setState(s => ({ ...s, tickets: s.tickets.filter(x => x.id !== t.id) }))}>Delete</button>
        </div>}
      </li>)}</ul>
    </section>

    <section className="grid">
      <div className="panel"><h2>Team leaderboard</h2>
        {sum.teams.length === 0 ? <p>No real data yet — attainment unknown, never 0%.</p> :
        <table><thead><tr><th>Team</th><th>Tickets</th><th>Breaches</th><th>Unknown</th><th>Attainment</th></tr></thead>
        <tbody>{sum.teams.map(t => <tr key={t.team}><td>{t.team}</td><td>{t.total}</td><td>{t.breach}</td><td>{t.unknown}</td>
          <td>{t.attainmentPct == null ? 'unknown' : t.attainmentPct + '%'}</td></tr>)}</tbody></table>}
      </div>
      <div className="panel"><h2>Aging (open)</h2>
        {sum.aging.map(a => <div className="bar-row" key={a.bucket}><span>{a.bucket}</span>
          <div className="bar"><i style={{ width: `${Math.min(100, a.count * 20)}%` }} /></div><b>{a.count}</b></div>)}
        <h2>Breach reasons</h2>
        {sum.breaches.length === 0 ? <p>No breaches in real data.</p> :
          <ul>{sum.breaches.map(b => <li key={b.ticket.id}><strong>{b.ticket.key}</strong> — {b.reasons.join('; ')}</li>)}</ul>}
      </div>
    </section>

    <section className="panel"><h2>Export &amp; backup</h2>
      <div className="form">
        <button onClick={() => download('slawatch-report.md', reportMarkdown(state))}>Download report (.md)</button>
        <button onClick={() => download('slawatch-backup.json', exportBackup(state))}>Export backup</button>
        <input ref={backupRef} type="file" accept=".json" hidden onChange={async e => { const f = e.target.files?.[0]; if (!f) return;
          if (!confirm('Restore backup? This replaces current real data.')) return;
          try { setState(restoreBackup(await f.text())); setMsg('Backup restored.'); }
          catch { setMsg('Restore failed: not an SLAWatch backup.'); } }} />
        <button onClick={() => backupRef.current?.click()}>Restore backup…</button>
        <button onClick={() => confirm('Reload SAMPLE data? Real data will be replaced.') && setState(sampleState())}>Reload sample</button>
        <button onClick={() => confirm('Clear all real tickets?') && setState(s => ({ ...s, tickets: [] }))}>Clear</button>
      </div>
      <p><small>Resolution clock excludes paused time ({fmtH(60)} = 1h). Unknown timestamps are never counted as met; cancelled tickets are excluded from every denominator.</small></p>
    </section>
  </main>;
}
