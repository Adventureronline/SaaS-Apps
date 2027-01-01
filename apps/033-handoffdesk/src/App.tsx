import { useEffect, useMemo, useState } from 'react';
import {
  KINDS, applyQuickAction, completeness, createHandoff, decideHandoff, draft, emptyNarrative, emptyState,
  exportBackup, fetchStatuspage, filterItems, fromLocalInput, handoffMarkdown, hasSample, importBackup,
  mergeItems, mergeRotation, metrics, normalizeState, parseIcsRotation, previewImport, purgeSample,
  rotationIcs, rotationStatus, rotationWarnings, safeUrl, sampleState, toLocalInput, uid,
  type Item, type Kind, type MergeResult, type Severity, type State, type Status,
} from './lib';

const KEY = 'handoffdesk-v1';
const load = (): State => {
  try { const s = JSON.parse(localStorage.getItem(KEY) || ''); if (s?.items) return normalizeState(s); } catch { /* fresh */ }
  return sampleState();
};
const fmt = (iso: string | null | undefined) => iso ? new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'unknown';
const download = (name: string, text: string, type = 'text/plain') => {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); URL.revokeObjectURL(a.href);
};
const blankForm = { title: '', kind: 'incident' as Kind, severity: 'unknown' as Severity, status: 'open' as Status, owner: '', nextAction: '', service: '', link: '', notes: '', impact: '', mitigation: '', escalation: '', runbook: '', startedAt: '', dueAt: '', expiresAt: '', scheduledAt: '', nextUpdateAt: '' };

export default function App() {
  const [state, setState] = useState<State>(load);
  const [msg, setMsg] = useState('');
  const [importText, setImportText] = useState('');
  const [preview, setPreview] = useState<{ merged: MergeResult; skipped: number; source: string } | null>(null);
  const [undoState, setUndoState] = useState<State | null>(null);
  const [editId, setEditId] = useState<string | null>(null);
  const [form, setForm] = useState(blankForm);
  const [rot, setRot] = useState({ person: '', startsAt: '', endsAt: '', role: 'primary' as 'primary' | 'secondary' });
  const [icsText, setIcsText] = useState('');
  const [sign, setSign] = useState({ from: '', to: '', note: '', override: '' });
  const [statuspage, setStatuspage] = useState('');
  const [search, setSearch] = useState(''); const [fKind, setFKind] = useState(''); const [fStatus, setFStatus] = useState(''); const [fSev, setFSev] = useState('');
  const [assignTo, setAssignTo] = useState('');
  const [now, setNow] = useState(Date.now());
  useEffect(() => { localStorage.setItem(KEY, JSON.stringify(state)); }, [state]);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(t); }, []);
  const m = useMemo(() => metrics(state.items, now), [state, now]);
  const flags = useMemo(() => completeness(state.items, now), [state, now]);
  const d = useMemo(() => draft(state.items, now), [state, now]);
  const rs = useMemo(() => rotationStatus(state.rotation, now), [state, now]);
  const rotWarn = useMemo(() => rotationWarnings(state.rotation, now), [state, now]);
  const sample = hasSample(state);
  const narrative = state.narrative ?? emptyNarrative();
  const visible = filterItems(state.items, search, fKind, fStatus, fSev);
  const flagFor = (id: string) => flags.filter(f => f.itemId === id);
  const criticalCount = flags.filter(f => f.level === 'critical').length;

  const doPreview = () => {
    try {
      const r = previewImport(state, importText);
      if (!r.items.length) { setMsg(`Nothing to import (${r.skipped} bad rows skipped).`); setPreview(null); return; }
      setPreview({ merged: r.merged, skipped: r.skipped, source: r.source });
      setMsg(`Preview: +${r.merged.added} new, ${r.merged.updated} updated, ${r.merged.unchanged} unchanged, ${r.merged.stale} stale/older ignored, ${r.skipped} bad rows. Review then Apply.`);
    } catch (e) { setMsg(`Import failed: ${(e as Error).message}`); }
  };
  const applyPreview = () => {
    if (!preview) return;
    setUndoState(state);
    setState(s => ({ ...purgeSample(s), items: preview.merged.items }));
    setPreview(null); setImportText('');
    setMsg(`Import applied from ${preview.source}. Sample cleared. Undo available below.`);
  };
  const saveItem = () => {
    if (!form.title.trim()) { setMsg('Title required.'); return; }
    const existing = editId ? state.items.find(i => i.id === editId) : undefined;
    const base: Item = {
      ...(existing ?? { id: uid(), sample: false, source: 'manual', carriedCount: 0, firstCarriedAt: null, snoozedUntil: null, resolvedAt: null }),
      id: editId ?? uid(), kind: form.kind, title: form.title.trim(), severity: form.severity, status: form.status,
      // Edit preserves the exact start instant, notes and source unless changed here
      startedAt: fromLocalInput(form.startedAt) ?? existing?.startedAt ?? new Date().toISOString(),
      owner: form.owner.trim(), nextAction: form.nextAction.trim(),
      dueAt: fromLocalInput(form.dueAt), expiresAt: fromLocalInput(form.expiresAt),
      scheduledAt: fromLocalInput(form.scheduledAt), nextUpdateAt: fromLocalInput(form.nextUpdateAt),
      service: form.service.trim(), link: safeUrl(form.link), notes: form.notes.trim(),
      impact: form.impact.trim(), mitigation: form.mitigation.trim(), escalation: form.escalation.trim(),
      runbook: safeUrl(form.runbook) || form.runbook.trim(),
      sample: false, source: existing && !existing.sample ? existing.source : 'manual',
      resolvedAt: form.status === 'resolved' ? existing?.resolvedAt ?? new Date().toISOString() : null,
      updatedAt: new Date().toISOString(), presentFields: undefined,
    };
    if (form.link.trim() && !base.link) { setMsg('Link rejected: only http/https without credentials is stored.'); return; }
    setState(s => { const clean = purgeSample(s); return { ...clean, items: editId && clean.items.some(i => i.id === editId) ? clean.items.map(i => i.id === editId ? base : i) : [...clean.items, base] }; });
    setEditId(null); setForm(blankForm);
    setMsg(editId ? 'Item updated (start time, notes, source preserved).' : 'Item added. Sample data cleared.');
  };
  const startEdit = (i: Item) => {
    if (i.sample && !window.confirm('This is a SAMPLE item. Editing converts it to real data and clears the rest of the sample. Continue?')) return;
    setEditId(i.id);
    setForm({
      title: i.title, kind: i.kind, severity: i.severity, status: i.status, owner: i.owner, nextAction: i.nextAction,
      service: i.service, link: i.link, notes: i.notes, impact: i.impact ?? '', mitigation: i.mitigation ?? '',
      escalation: i.escalation ?? '', runbook: i.runbook ?? '',
      startedAt: toLocalInput(i.startedAt), dueAt: toLocalInput(i.dueAt), expiresAt: toLocalInput(i.expiresAt),
      scheduledAt: toLocalInput(i.scheduledAt), nextUpdateAt: toLocalInput(i.nextUpdateAt),
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const quick = (i: Item, action: 'ack' | 'resolve' | 'reopen' | 'snooze4h' | 'snooze24h') => {
    if (i.sample && !window.confirm('SAMPLE item: this converts it to real data and clears the rest of the sample. Continue?')) return;
    setState(s => { const clean = purgeSample(s); const items = clean.items.some(x => x.id === i.id) ? clean.items : [...clean.items, i]; return { ...clean, items: items.map(x => x.id === i.id ? applyQuickAction(x, action, Date.now(), assignTo) : x) }; });
  };
  const signOff = () => {
    if (sample && !state.items.some(i => !i.sample)) { setMsg('Only SAMPLE data loaded — add/import real items first; sample never signs off.'); return; }
    try {
      const h = createHandoff(state, sign.from, sign.to, sign.note, sign.override);
      setState(s => ({ ...purgeSample(s), handoffs: [h, ...s.handoffs.filter(x => !x.sample)] }));
      setMsg(`Handoff created (pending): ${h.from} → ${h.to}, ${h.itemIds.length} open items in immutable snapshot. Receiver accepts or declines below.`);
    } catch (e) { setMsg((e as Error).message); }
  };
  const decide = (id: string, decision: 'accepted' | 'declined') => {
    try {
      setState(s => decideHandoff(s, id, decision));
      setMsg(decision === 'accepted' ? 'Handoff accepted — unresolved items carried forward (age keeps counting).' : 'Handoff declined — snapshot kept for the record.');
    } catch (e) { setMsg((e as Error).message); }
  };
  const md = () => handoffMarkdown(state, sign.from || rs.current?.person || '', sign.to || rs.next?.person || '', now);
  const copyMd = async () => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(md()); setMsg('Handoff note copied.');
    } catch { setMsg('Copy failed (clipboard blocked/unavailable) — use Download .md instead. Nothing was copied.'); }
  };
  const fetchSp = async () => {
    setMsg('Fetching Statuspage summary…');
    const r = await fetchStatuspage(statuspage);
    if (!r.ok) { setMsg(`Statuspage: ${r.error} (checked ${r.checkedAt})`); return; }
    setUndoState(state);
    setState(s => { const merged = mergeItems(s.items, r.items); return { ...purgeSample(s), items: merged.items }; });
    setMsg(`Statuspage ${r.pageName}: ${r.items.length} non-operational/incident/maintenance items imported with provenance (checked ${r.checkedAt}). Undo available.`);
  };

  return (
    <div className="app">
      <header>
        <div className="baton" aria-hidden>◐</div>
        <div>
          <h1>HandoffDesk</h1>
          <p>On-call handoff that drops nothing — open items, expiring silences, sign-off. v0.2.0</p>
        </div>
        <div className="clock">
          <strong>{rs.current ? `On call: ${rs.current.person}` : 'On call: unknown'}</strong>
          <span>{rs.secondary ? `secondary: ${rs.secondary.person} · ` : ''}{rs.current ? `handoff in ${Math.max(0, Math.floor((rs.countdownMs ?? 0) / 3600000))}h ${Math.floor(((rs.countdownMs ?? 0) % 3600000) / 60000)}m` : rs.next ? `next: ${rs.next.person} ${fmt(rs.next.startsAt)}` : 'no rotation set'}</span>
        </div>
      </header>
      {sample && <div className="banner">SAMPLE shift loaded — labelled everywhere, excluded from metrics/exports, auto-cleared on your first real import/add.
        <button onClick={() => { if (window.confirm('Clear the SAMPLE shift?')) setState(purgeSample(state)); }}>Clear sample</button>
        <button onClick={() => { if (window.confirm('Start blank? This removes the sample shift.')) setState(emptyState()); }}>Start blank</button></div>}
      {msg && <div className="msg" role="status">{msg}</div>}
      {undoState && <div className="msg">Import applied. <button onClick={() => { setState(undoState); setUndoState(null); setMsg('Import undone — previous state restored.'); }}>Undo import</button></div>}
      <section className="stats">
        <div><b>{m ? m.open : '—'}</b><span>open items{m ? '' : ' (no real data yet)'}</span></div>
        <div><b>{m ? m.sev1Open : '—'}</b><span>SEV1 open</span></div>
        <div><b>{m ? m.criticalFlags : '—'}</b><span>critical gaps</span></div>
        <div><b>{m ? m.carried : '—'}</b><span>carried across shifts</span></div>
        <div><b>{d.expiringSilences.length + d.expiredSilences.length}</b><span>silences expiring/expired</span></div>
      </section>

      <section className="card">
        <h2>Completeness check</h2>
        {flags.length === 0 ? <p>{m ? 'No gaps — handoff looks complete.' : 'No real items yet — nothing to check (not a pass).'}</p> :
          <ul className="flags">{flags.map((f, i) => <li key={i} className={f.level}><b>{f.level.toUpperCase()}</b> {state.items.find(x => x.id === f.itemId)?.title} — {f.reason}</li>)}</ul>}
      </section>

      <section className="card">
        <h2>Shift narrative</h2>
        <div className="grid">
          <textarea rows={2} placeholder="Summary of the shift" value={narrative.summary} onChange={e => setState(s => ({ ...s, narrative: { ...narrative, summary: e.target.value } }))} />
          <textarea rows={2} placeholder="Customer impact" value={narrative.customerImpact} onChange={e => setState(s => ({ ...s, narrative: { ...narrative, customerImpact: e.target.value } }))} />
          <textarea rows={2} placeholder="Risks for next shift" value={narrative.risks} onChange={e => setState(s => ({ ...s, narrative: { ...narrative, risks: e.target.value } }))} />
          <textarea rows={2} placeholder="Asks of next shift" value={narrative.asks} onChange={e => setState(s => ({ ...s, narrative: { ...narrative, asks: e.target.value } }))} />
        </div>
      </section>

      <section className="card">
        <h2>Handoff draft (auto-built from open items)</h2>
        <pre className="draft">{md()}</pre>
        <div className="row">
          <button onClick={copyMd}>Copy Markdown</button>
          <button onClick={() => download('handoff.md', md(), 'text/markdown')}>Download .md</button>
        </div>
        <h3>Receiver sign-off {criticalCount > 0 && <span className="flag critical">({criticalCount} critical gaps — override reason required)</span>}</h3>
        <div className="grid">
          <input placeholder="From (outgoing)" value={sign.from} onChange={e => setSign({ ...sign, from: e.target.value })} />
          <input placeholder="To (incoming, must differ)" value={sign.to} onChange={e => setSign({ ...sign, to: e.target.value })} />
          <input placeholder="Note (optional)" value={sign.note} onChange={e => setSign({ ...sign, note: e.target.value })} />
          <input placeholder="Override reason (required if critical gaps)" value={sign.override} onChange={e => setSign({ ...sign, override: e.target.value })} />
          <button className="primary" onClick={signOff}>Create handoff (pending)</button>
        </div>
        {state.handoffs.length > 0 && <ul className="history">{state.handoffs.map(h => (
          <li key={h.id}>{fmt(h.createdAt)} — {h.from} → {h.to} · {h.itemIds.length} open items · <b>{(h.status ?? (h.acceptedAt ? 'accepted' : 'pending')).toUpperCase()}</b>
            {h.decidedAt ? ` ${fmt(h.decidedAt)}` : ''}{h.criticalGaps ? ` · ${h.criticalGaps} critical gaps` : ''}{h.overrideReason ? ` · override: ${h.overrideReason}` : ''}{h.note ? ` · ${h.note}` : ''}{h.sample ? ' [SAMPLE]' : ''}
            {(h.status ?? 'pending') === 'pending' && !h.sample && <> <button onClick={() => decide(h.id, 'accepted')}>Accept</button> <button onClick={() => decide(h.id, 'declined')}>Decline</button></>}
          </li>))}</ul>}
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
          <input placeholder="Link https://… (no credentials)" value={form.link} onChange={e => setForm({ ...form, link: e.target.value })} />
          <input placeholder="Customer impact" value={form.impact} onChange={e => setForm({ ...form, impact: e.target.value })} />
          <input placeholder="Mitigation / workaround" value={form.mitigation} onChange={e => setForm({ ...form, mitigation: e.target.value })} />
          <input placeholder="Escalation path" value={form.escalation} onChange={e => setForm({ ...form, escalation: e.target.value })} />
          <input placeholder="Runbook link/name" value={form.runbook} onChange={e => setForm({ ...form, runbook: e.target.value })} />
          <textarea rows={2} placeholder="Notes" value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} />
          <label>Started <input type="datetime-local" step={1} value={form.startedAt} onChange={e => setForm({ ...form, startedAt: e.target.value })} /></label>
          <label>Due <input type="datetime-local" step={1} value={form.dueAt} onChange={e => setForm({ ...form, dueAt: e.target.value })} /></label>
          <label>Silence expires <input type="datetime-local" step={1} value={form.expiresAt} onChange={e => setForm({ ...form, expiresAt: e.target.value })} /></label>
          <label>Scheduled <input type="datetime-local" step={1} value={form.scheduledAt} onChange={e => setForm({ ...form, scheduledAt: e.target.value })} /></label>
          <label>Next update <input type="datetime-local" step={1} value={form.nextUpdateAt} onChange={e => setForm({ ...form, nextUpdateAt: e.target.value })} /></label>
          <button className="primary" onClick={saveItem}>{editId ? 'Save changes' : 'Add item'}</button>
          {editId && <button onClick={() => { setEditId(null); setForm(blankForm); }}>Cancel edit</button>}
        </div>
        <h3>Import shift log (CSV/TSV/JSON/NDJSON — PagerDuty/Opsgenie/incident.io shapes recognised)</h3>
        <textarea rows={4} placeholder={'incident_id,summary,priority,status,created_at,assigned_to,next_action\nPD1,API latency,P2,triggered,2027-01-01T09:00:00Z,Sam,Check pool'} value={importText} onChange={e => { setImportText(e.target.value); setPreview(null); }} />
        <div className="row"><button onClick={doPreview}>Preview import</button>
          {preview && <button className="primary" onClick={applyPreview}>Apply import</button>}
          <label className="file">From file<input type="file" accept=".csv,.tsv,.json,.ndjson,.txt" hidden onChange={async e => { const f = e.target.files?.[0]; if (f) { setImportText(await f.text()); setPreview(null); } }} /></label></div>
        {preview && <ul className="history">{preview.merged.changes.slice(0, 50).map((c, i) => <li key={i}>{c.action.toUpperCase()} — {c.title}{c.fields.length ? ` (${c.fields.join(', ')})` : ''}</li>)}</ul>}
        <h3>Statuspage (public summary)</h3>
        <div className="row">
          <input placeholder="https://status.example.com" value={statuspage} onChange={e => setStatuspage(e.target.value)} />
          <button onClick={fetchSp}>Fetch summary/incidents/maintenances</button>
        </div>
        <p className="fine">HTTPS public pages only; private/credential URLs rejected. Fetch failure = unknown, nothing imported.</p>
      </section>

      <section className="card">
        <h2>Shift log ({visible.length}/{state.items.length})</h2>
        <div className="grid">
          <input placeholder="Search title/owner/service/notes…" value={search} onChange={e => setSearch(e.target.value)} />
          <select value={fKind} onChange={e => setFKind(e.target.value)}><option value="">all kinds</option>{KINDS.map(k => <option key={k}>{k}</option>)}</select>
          <select value={fStatus} onChange={e => setFStatus(e.target.value)}><option value="">all statuses</option><option value="open-all">open (any)</option>{['open', 'acknowledged', 'monitoring', 'resolved', 'unknown'].map(k => <option key={k}>{k}</option>)}</select>
          <select value={fSev} onChange={e => setFSev(e.target.value)}><option value="">all severities</option>{['sev1', 'sev2', 'sev3', 'sev4', 'unknown'].map(k => <option key={k}>{k}</option>)}</select>
          <input placeholder="Assign-to for quick actions" value={assignTo} onChange={e => setAssignTo(e.target.value)} />
        </div>
        {state.items.length === 0 && <p>No items. Add one or import your shift log — empty is unknown, not “all clear”.</p>}
        <ul className="items">
          {visible.map(i => (
            <li key={i.id} className={i.status === 'resolved' ? 'done' : ''}>
              <span className={`sev ${i.severity}`}>{i.severity.toUpperCase()}</span>
              <div className="grow">
                <b>{i.title}</b>{i.sample && <em className="tag">SAMPLE</em>}{(i.carriedCount ?? 0) > 0 && <em className="tag">CARRIED ×{i.carriedCount}</em>}
                <small>{i.kind} · {i.status} · since {fmt(i.startedAt)} · owner {i.owner || 'UNKNOWN'} · next: {i.nextAction || 'NOT SET'}
                  {i.impact ? ` · impact: ${i.impact}` : ''}{i.mitigation ? ` · mitigation: ${i.mitigation}` : ''}
                  {i.snoozedUntil ? ` · snoozed until ${fmt(i.snoozedUntil)}` : ''}{i.expiresAt ? ` · silence until ${fmt(i.expiresAt)}` : ''}
                  {i.dueAt ? ` · due ${fmt(i.dueAt)}` : ''}{i.scheduledAt ? ` · scheduled ${fmt(i.scheduledAt)}` : ''} · {i.source}</small>
                {i.notes && <small>{i.notes}</small>}
                {flagFor(i.id).map((f, x) => <small key={x} className={`flag ${f.level}`}>⚠ {f.reason}</small>)}
              </div>
              {safeUrl(i.link) && <a href={safeUrl(i.link)} target="_blank" rel="noreferrer">link</a>}
              {i.status !== 'resolved' && <button onClick={() => quick(i, 'ack')}>Ack</button>}
              {i.status !== 'resolved' && <button onClick={() => quick(i, 'snooze4h')}>Snooze 4h</button>}
              {i.status !== 'resolved'
                ? <button onClick={() => quick(i, 'resolve')}>Resolve</button>
                : <button onClick={() => quick(i, 'reopen')}>Reopen</button>}
              <button onClick={() => startEdit(i)}>Edit</button>
              <button onClick={() => { if (window.confirm(`Delete “${i.title}”?`)) setState(s => ({ ...s, items: s.items.filter(x => x.id !== i.id) })); }}>Delete</button>
            </li>))}
        </ul>
      </section>

      <section className="card">
        <h2>Rotation</h2>
        {rotWarn.length > 0 && <ul className="flags">{rotWarn.map((w, i) => <li key={i} className="warning">{w}</li>)}</ul>}
        <ul className="items">{state.rotation.map(r => <li key={r.id}><div className="grow"><b>{r.person}</b>{r.sample && <em className="tag">SAMPLE</em>}<small>{r.role ?? 'primary'} · {fmt(r.startsAt)} → {fmt(r.endsAt)} · {r.source}</small></div>
          <button onClick={() => setState(s => ({ ...s, rotation: s.rotation.filter(x => x.id !== r.id) }))}>Delete</button></li>)}</ul>
        <div className="grid">
          <input placeholder="Person" value={rot.person} onChange={e => setRot({ ...rot, person: e.target.value })} />
          <select value={rot.role} onChange={e => setRot({ ...rot, role: e.target.value as 'primary' | 'secondary' })}><option value="primary">primary</option><option value="secondary">secondary</option></select>
          <label>Starts <input type="datetime-local" value={rot.startsAt} onChange={e => setRot({ ...rot, startsAt: e.target.value })} /></label>
          <label>Ends <input type="datetime-local" value={rot.endsAt} onChange={e => setRot({ ...rot, endsAt: e.target.value })} /></label>
          <button onClick={() => {
            if (!rot.person.trim() || !rot.startsAt || !rot.endsAt || rot.endsAt <= rot.startsAt) { setMsg('Rotation needs person and ends after starts.'); return; }
            setState(s => { const c = purgeSample(s); return { ...c, rotation: [...c.rotation, { id: uid(), person: rot.person.trim(), startsAt: new Date(rot.startsAt).toISOString(), endsAt: new Date(rot.endsAt).toISOString(), sample: false, source: 'manual', role: rot.role }] }; });
            setRot({ person: '', startsAt: '', endsAt: '', role: 'primary' }); setMsg('Rotation added. Sample cleared.');
          }}>Add shift</button>
          <button onClick={() => {
            const real = state.rotation.filter(r => !r.sample);
            if (!real.length) { setMsg('No real rotation to export — SAMPLE shifts are never exported.'); return; }
            download('oncall-rotation.ics', rotationIcs(state.rotation), 'text/calendar');
          }}>Export .ics</button>
        </div>
        <h3>Import rotation .ics (bounded recurrence)</h3>
        <textarea rows={3} placeholder="Paste .ics calendar…" value={icsText} onChange={e => setIcsText(e.target.value)} />
        <div className="row">
          <button onClick={() => {
            try {
              const r = parseIcsRotation(icsText);
              if (!r.rotation.length) { setMsg(`No shifts imported from .ics (${r.skipped} skipped).`); return; }
              setUndoState(state);
              setState(s => { const merged = mergeRotation(s.rotation, r.rotation); return { ...purgeSample(s), rotation: merged.rotation }; });
              setIcsText(''); setMsg(`.ics rotation imported: ${r.rotation.length} shifts (${r.skipped} skipped/sample). Undo available.`);
            } catch (e) { setMsg(`.ics import failed: ${(e as Error).message}`); }
          }}>Import .ics</button>
          <label className="file">From file<input type="file" accept=".ics,text/calendar" hidden onChange={async e => { const f = e.target.files?.[0]; if (f) setIcsText(await f.text()); }} /></label>
        </div>
      </section>

      <section className="card">
        <h2>Backup</h2>
        <div className="row">
          <button onClick={() => download('handoffdesk-backup.json', exportBackup(state), 'application/json')}>Export backup JSON</button>
          <label className="file">Restore backup<input type="file" accept=".json" hidden onChange={async e => {
            const f = e.target.files?.[0]; if (!f) return;
            if (!window.confirm('Restore backup? This replaces current data.')) return;
            try { setUndoState(state); setState(importBackup(await f.text())); setMsg('Backup restored. Undo available.'); } catch (err) { setMsg(`Restore failed: ${(err as Error).message}`); }
          }} /></label>
          <button onClick={() => {
            const hasReal = state.items.some(i => !i.sample) || state.rotation.some(r => !r.sample);
            if (hasReal && !window.confirm('Reload SAMPLE? This REPLACES your real data with the sample shift.')) return;
            setUndoState(state); setState(sampleState()); setMsg('SAMPLE shift loaded. Undo available.');
          }}>Reload SAMPLE</button>
        </div>
        <p className="fine">Local-first: data stays on this device. No login, no tracking. Links http/https only, credential URLs rejected.</p>
      </section>
    </div>
  );
}
