import { useEffect, useMemo, useState } from 'react';
import { KINDS, completeness, draft, emptyState, exportBackup, handoffMarkdown, hasSample, importBackup, mergeItems, metrics, parseImport, purgeSample, rotationIcs, rotationStatus, sampleState, uid, type Item, type Kind, type Severity, type State, type Status } from './lib';

const KEY = 'handoffdesk-v1';
const load = (): State => { try { const s = JSON.parse(localStorage.getItem(KEY) || ''); if (s?.items) return s; } catch { /* fresh */ } return sampleState(); };
const fmt = (iso: string | null) => iso ? new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'unknown';
const download = (name: string, text: string, type = 'text/plain') => {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); URL.revokeObjectURL(a.href);
};

export default function App() {
  const [state, setState] = useState<State>(load);
  const [msg, setMsg] = useState('');
  const [importText, setImportText] = useState('');
  const [editId, setEditId] = useState<string | null>(null);
  const [form, setForm] = useState({ title: '', kind: 'incident' as Kind, severity: 'unknown' as Severity, status: 'open' as Status, owner: '', nextAction: '', service: '', link: '', dueAt: '', expiresAt: '' });
  const [rot, setRot] = useState({ person: '', startsAt: '', endsAt: '' });
  const [sign, setSign] = useState({ from: '', to: '', note: '' });
  const [now, setNow] = useState(Date.now());
  useEffect(() => { localStorage.setItem(KEY, JSON.stringify(state)); }, [state]);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(t); }, []);
  const m = useMemo(() => metrics(state.items, now), [state, now]);
  const flags = useMemo(() => completeness(state.items, now), [state, now]);
  const d = useMemo(() => draft(state.items, now), [state, now]);
  const rs = useMemo(() => rotationStatus(state.rotation, now), [state, now]);
  const sample = hasSample(state);
  const flagFor = (id: string) => flags.filter(f => f.itemId === id);

  const doImport = () => {
    try {
      const r = parseImport(importText);
      if (!r.items.length) { setMsg(`Nothing imported (${r.skipped} bad rows skipped).`); return; }
      setState(s => { const merged = mergeItems(s.items, r.items); return { ...purgeSample(s), items: merged.items }; });
      setImportText(''); setMsg(`Imported ${r.items.length} items from ${r.source}, ${r.skipped} bad rows skipped. Sample data cleared.`);
    } catch (e) { setMsg(`Import failed: ${(e as Error).message}`); }
  };
  const saveItem = () => {
    if (!form.title.trim()) { setMsg('Title required.'); return; }
    const base: Item = {
      id: editId ?? uid(), kind: form.kind, title: form.title.trim(), severity: form.severity, status: form.status,
      startedAt: editId ? state.items.find(i => i.id === editId)?.startedAt ?? new Date().toISOString() : new Date().toISOString(),
      owner: form.owner.trim(), nextAction: form.nextAction.trim(), dueAt: form.dueAt ? new Date(form.dueAt).toISOString() : null,
      expiresAt: form.expiresAt ? new Date(form.expiresAt).toISOString() : null, service: form.service.trim(),
      link: form.link.trim().startsWith('http') ? form.link.trim() : '', notes: '', sample: false, source: 'manual', updatedAt: new Date().toISOString(),
    };
    setState(s => { const clean = purgeSample(s); return { ...clean, items: editId ? clean.items.map(i => i.id === editId ? base : i) : [...clean.items, base] }; });
    setEditId(null); setForm({ ...form, title: '', owner: '', nextAction: '', service: '', link: '', dueAt: '', expiresAt: '' });
    setMsg(editId ? 'Item updated.' : 'Item added. Sample data cleared.');
  };
  const startEdit = (i: Item) => {
    setEditId(i.id);
    setForm({ title: i.title, kind: i.kind, severity: i.severity, status: i.status, owner: i.owner, nextAction: i.nextAction, service: i.service, link: i.link, dueAt: i.dueAt?.slice(0, 16) ?? '', expiresAt: i.expiresAt?.slice(0, 16) ?? '' });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const signOff = () => {
    if (!sign.from.trim() || !sign.to.trim()) { setMsg('Sign-off needs both names.'); return; }
    const openIds = state.items.filter(i => !i.sample && i.status !== 'resolved').map(i => i.id);
    setState(s => ({ ...purgeSample(s), handoffs: [{ id: uid(), from: sign.from.trim(), to: sign.to.trim(), createdAt: new Date().toISOString(), acceptedAt: new Date().toISOString(), note: sign.note.trim(), itemIds: openIds, sample: false }, ...s.handoffs.filter(h => !h.sample)] }));
    setMsg(`Handoff accepted: ${sign.from} → ${sign.to}, ${openIds.length} open items signed over.`);
  };
  const md = () => handoffMarkdown(state, sign.from || rs.current?.person || '', sign.to || rs.next?.person || '', now);

  return (
    <div className="app">
      <header>
        <div className="baton" aria-hidden>◐</div>
        <div>
          <h1>HandoffDesk</h1>
          <p>On-call handoff that drops nothing — open items, expiring silences, sign-off.</p>
        </div>
        <div className="clock">
          <strong>{rs.current ? `On call: ${rs.current.person}` : 'On call: unknown'}</strong>
          <span>{rs.current ? `handoff in ${Math.max(0, Math.floor((rs.countdownMs ?? 0) / 3600000))}h ${Math.floor(((rs.countdownMs ?? 0) % 3600000) / 60000)}m` : rs.next ? `next: ${rs.next.person} ${fmt(rs.next.startsAt)}` : 'no rotation set'}</span>
        </div>
      </header>
      {sample && <div className="banner">SAMPLE shift loaded — labelled everywhere, excluded from metrics, auto-cleared on your first real import/add. <button onClick={() => setState(purgeSample(state))}>Clear sample</button> <button onClick={() => setState(emptyState())}>Start blank</button></div>}
      {msg && <div className="msg" role="status">{msg}</div>}
      <section className="stats">
        <div><b>{m ? m.open : '—'}</b><span>open items{m ? '' : ' (no real data yet)'}</span></div>
        <div><b>{m ? m.sev1Open : '—'}</b><span>SEV1 open</span></div>
        <div><b>{m ? m.criticalFlags : '—'}</b><span>critical gaps</span></div>
        <div><b>{d.expiringSilences.length}</b><span>silences expiring &lt;24h</span></div>
      </section>

      <section className="card">
        <h2>Completeness check</h2>
        {flags.length === 0 ? <p>{m ? 'No gaps — handoff looks complete.' : 'No real items yet — nothing to check (not a pass).'}</p> :
          <ul className="flags">{flags.map((f, i) => <li key={i} className={f.level}><b>{f.level.toUpperCase()}</b> {state.items.find(x => x.id === f.itemId)?.title} — {f.reason}</li>)}</ul>}
      </section>

      <section className="card">
        <h2>Handoff draft (auto-built from open items)</h2>
        <pre className="draft">{md()}</pre>
        <div className="row">
          <button onClick={() => { navigator.clipboard?.writeText(md()); setMsg('Handoff note copied.'); }}>Copy Markdown</button>
          <button onClick={() => download('handoff.md', md(), 'text/markdown')}>Download .md</button>
        </div>
        <h3>Receiver sign-off</h3>
        <div className="grid">
          <input placeholder="From (outgoing)" value={sign.from} onChange={e => setSign({ ...sign, from: e.target.value })} />
          <input placeholder="To (incoming)" value={sign.to} onChange={e => setSign({ ...sign, to: e.target.value })} />
          <input placeholder="Note (optional)" value={sign.note} onChange={e => setSign({ ...sign, note: e.target.value })} />
          <button className="primary" onClick={signOff}>Accept handoff ✓</button>
        </div>
        {state.handoffs.length > 0 && <ul className="history">{state.handoffs.map(h => <li key={h.id}>{fmt(h.acceptedAt ?? h.createdAt)} — {h.from} → {h.to} · {h.itemIds.length} open items{h.note ? ` · ${h.note}` : ''}{h.sample ? ' [SAMPLE]' : ''}</li>)}</ul>}
      </section>

      <section className="card">
        <h2>{editId ? 'Edit item' : 'Add item'}</h2>
        <div className="grid">
          <input placeholder="Title *" value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} />
          <select value={form.kind} onChange={e => setForm({ ...form, kind: e.target.value as Kind })}>{KINDS.map(k => <option key={k}>{k}</option>)}</select>
          <select value={form.severity} onChange={e => setForm({ ...form, severity: e.target.value as Severity })}>{['sev1', 'sev2', 'sev3', 'sev4', 'unknown'].map(k => <option key={k}>{k}</option>)}</select>
          <select value={form.status} onChange={e => setForm({ ...form, status: e.target.value as Status })}>{['open', 'acknowledged', 'monitoring', 'resolved', 'unknown'].map(k => <option key={k}>{k}</option>)}</select>
          <input placeholder="Owner" value={form.owner} onChange={e => setForm({ ...form, owner: e.target.value })} />
          <input placeholder="Next action" value={form.nextAction} onChange={e => setForm({ ...form, nextAction: e.target.value })} />
          <input placeholder="Service" value={form.service} onChange={e => setForm({ ...form, service: e.target.value })} />
          <input placeholder="Link https://…" value={form.link} onChange={e => setForm({ ...form, link: e.target.value })} />
          <label>Due <input type="datetime-local" value={form.dueAt} onChange={e => setForm({ ...form, dueAt: e.target.value })} /></label>
          <label>Silence expires <input type="datetime-local" value={form.expiresAt} onChange={e => setForm({ ...form, expiresAt: e.target.value })} /></label>
          <button className="primary" onClick={saveItem}>{editId ? 'Save changes' : 'Add item'}</button>
          {editId && <button onClick={() => setEditId(null)}>Cancel edit</button>}
        </div>
        <h3>Import shift log (CSV/JSON — PagerDuty/Opsgenie columns recognised)</h3>
        <textarea rows={4} placeholder={'id,title,severity,status,created_at,assigned_to,next_action\nPD1,API latency,sev2,triggered,2027-01-01T09:00:00Z,Sam,Check pool'} value={importText} onChange={e => setImportText(e.target.value)} />
        <div className="row"><button onClick={doImport}>Import</button>
          <label className="file">From file<input type="file" accept=".csv,.json,.txt" hidden onChange={async e => { const f = e.target.files?.[0]; if (f) setImportText(await f.text()); }} /></label></div>
      </section>

      <section className="card">
        <h2>Shift log ({state.items.length})</h2>
        {state.items.length === 0 && <p>No items. Add one or import your shift log — empty is unknown, not “all clear”.</p>}
        <ul className="items">
          {state.items.map(i => (
            <li key={i.id} className={i.status === 'resolved' ? 'done' : ''}>
              <span className={`sev ${i.severity}`}>{i.severity.toUpperCase()}</span>
              <div className="grow">
                <b>{i.title}</b>{i.sample && <em className="tag">SAMPLE</em>}
                <small>{i.kind} · {i.status} · since {fmt(i.startedAt)} · owner {i.owner || 'UNKNOWN'} · next: {i.nextAction || 'NOT SET'}{i.expiresAt ? ` · silence until ${fmt(i.expiresAt)}` : ''}{i.dueAt ? ` · due ${fmt(i.dueAt)}` : ''} · {i.source}</small>
                {flagFor(i.id).map((f, x) => <small key={x} className={`flag ${f.level}`}>⚠ {f.reason}</small>)}
              </div>
              {i.link && <a href={i.link} target="_blank" rel="noreferrer">link</a>}
              <button onClick={() => startEdit(i)}>Edit</button>
              <button onClick={() => setState(s => ({ ...s, items: s.items.filter(x => x.id !== i.id) }))}>Delete</button>
            </li>))}
        </ul>
      </section>

      <section className="card">
        <h2>Rotation</h2>
        <ul className="items">{state.rotation.map(r => <li key={r.id}><div className="grow"><b>{r.person}</b>{r.sample && <em className="tag">SAMPLE</em>}<small>{fmt(r.startsAt)} → {fmt(r.endsAt)} · {r.source}</small></div>
          <button onClick={() => setState(s => ({ ...s, rotation: s.rotation.filter(x => x.id !== r.id) }))}>Delete</button></li>)}</ul>
        <div className="grid">
          <input placeholder="Person" value={rot.person} onChange={e => setRot({ ...rot, person: e.target.value })} />
          <label>Starts <input type="datetime-local" value={rot.startsAt} onChange={e => setRot({ ...rot, startsAt: e.target.value })} /></label>
          <label>Ends <input type="datetime-local" value={rot.endsAt} onChange={e => setRot({ ...rot, endsAt: e.target.value })} /></label>
          <button onClick={() => {
            if (!rot.person.trim() || !rot.startsAt || !rot.endsAt || rot.endsAt <= rot.startsAt) { setMsg('Rotation needs person and ends after starts.'); return; }
            setState(s => { const c = purgeSample(s); return { ...c, rotation: [...c.rotation, { id: uid(), person: rot.person.trim(), startsAt: new Date(rot.startsAt).toISOString(), endsAt: new Date(rot.endsAt).toISOString(), sample: false, source: 'manual' }] }; });
            setRot({ person: '', startsAt: '', endsAt: '' }); setMsg('Rotation added. Sample cleared.');
          }}>Add shift</button>
          <button onClick={() => download('oncall-rotation.ics', rotationIcs(state.rotation), 'text/calendar')}>Export .ics</button>
        </div>
      </section>

      <section className="card">
        <h2>Backup</h2>
        <div className="row">
          <button onClick={() => download('handoffdesk-backup.json', exportBackup(state), 'application/json')}>Export backup JSON</button>
          <label className="file">Restore backup<input type="file" accept=".json" hidden onChange={async e => {
            const f = e.target.files?.[0]; if (!f) return;
            try { setState(importBackup(await f.text())); setMsg('Backup restored.'); } catch (err) { setMsg(`Restore failed: ${(err as Error).message}`); }
          }} /></label>
          <button onClick={() => setState(sampleState())}>Reload SAMPLE</button>
        </div>
        <p className="fine">Local-first: data stays on this device. No login, no tracking. Links http/https only.</p>
      </section>
    </div>
  );
}
