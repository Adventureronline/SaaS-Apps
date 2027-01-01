import { useEffect, useMemo, useRef, useState } from 'react';
import {
  TrustItem, ItemKind, LiveStatus, PRESETS, VERSION, findings, readiness, exportHtml,
  itemsCsv, sampleItems, effectiveStatus, uid, daysUntil, safeHref, publishBlockers,
  canPublish, isPublishable, realItems, sampleCount, parseImport, mergeImport,
  addRealItem, clearSample, serializeBackup, normalizeLoaded, deriveStatusUrl, fetchStatus,
  expiryState,
} from './lib';

const KEY = 'trustfolio-v1';
interface State { company: string; items: TrustItem[]; statusUrls: string[]; }
function load(): State {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return normalizeLoaded(JSON.parse(raw));
  } catch {}
  return { company: 'Acme Cloud (SAMPLE)', items: sampleItems(), statusUrls: [] };
}
function download(name: string, text: string, type = 'text/html') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
const emptyForm = { kind: 'control' as ItemKind, title: '', detail: '', owner: '', evidenceUrl: '', expires: '', region: '' };

function Evidence({ item }: { item: TrustItem }) {
  const href = safeHref(item.evidenceUrl);
  if (href) return <a href={href} target="_blank" rel="noopener noreferrer">Evidence</a>;
  if (item.evidenceUrl.trim())
    return <span>evidence link blocked (only http/https allowed): {item.evidenceUrl}</span>;
  return <em>no evidence</em>;
}

export default function App() {
  const [state, setState] = useState<State>(load);
  const [tab, setTab] = useState<'folio' | 'content' | 'publish'>('folio');
  const [statuses, setStatuses] = useState<LiveStatus[]>([]);
  const [customUrl, setCustomUrl] = useState('');
  const [msg, setMsg] = useState('Sample folio loaded — it is labelled SAMPLE and excluded from readiness, totals and exports. Your first real add/import clears it automatically.');
  const [form, setForm] = useState(emptyForm);
  const [editingId, setEditingId] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => { localStorage.setItem(KEY, JSON.stringify(state)); }, [state]);

  const real = realItems(state.items);
  const samples = sampleCount(state.items);
  const f = useMemo(() => findings(state.items), [state.items]);
  const score = readiness(state.items);
  const pub = state.items.filter(i => isPublishable(i));
  const previewItems = pub.length ? pub : state.items.filter(i => i.sample && i.status === 'published' && expiryState(i) !== 'expired');

  async function checkStatus() {
    setMsg('Checking live status…');
    const targets = [
      ...PRESETS,
      ...state.statusUrls.map(u => ({ name: new URL(u).hostname, url: u })),
    ];
    const out = await Promise.all(targets.map(p => fetchStatus(p.name, p.url)));
    setStatuses(out);
    setMsg(`Live status checked at ${new Date().toISOString()} — source + checked-at shown per service. Unknown stays unknown.`);
  }
  async function addCustomStatus() {
    const derived = deriveStatusUrl(customUrl);
    if (!derived) { setMsg('Statuspage URL rejected: it must be a valid https:// URL (http, javascript: and credential URLs are blocked).'); return; }
    if (!state.statusUrls.includes(derived))
      setState(s => ({ ...s, statusUrls: [...s.statusUrls, derived] }));
    setCustomUrl('');
    const st = await fetchStatus(new URL(derived).hostname, derived);
    setStatuses(prev => [...prev.filter(x => x.source !== derived), st]);
    setMsg(st.indicator === 'unknown'
      ? `Custom status ${derived} could not be checked — shown as unknown with checked-at ${st.checkedAt}, never operational.`
      : `Custom status added from ${derived} (checked ${st.checkedAt}).`);
  }
  function save() {
    if (!form.title.trim()) { setMsg('Title required.'); return; }
    if (editingId) {
      const orig = state.items.find(i => i.id === editingId);
      if (!orig) { setEditingId(null); return; }
      let updated: TrustItem = { ...orig, ...form, title: form.title.trim() };
      let note = 'Saved.';
      if (updated.status === 'published' && !canPublish(updated)) {
        updated = { ...updated, status: 'draft' };
        note = `Saved as draft — publish blocked: ${publishBlockers(updated).join('; ')}`;
      }
      setState(s => ({ ...s, items: s.items.map(i => i.id === editingId ? updated : i) }));
      setEditingId(null); setForm(emptyForm); setMsg(note);
      return;
    }
    const item: TrustItem = { id: uid(), ...form, title: form.title.trim(), status: 'draft', source: 'manual' };
    const { items, clearedSample } = addRealItem(state.items, item);
    setState(s => ({
      ...s, items,
      company: clearedSample && /\(SAMPLE\)/i.test(s.company) ? '' : s.company,
    }));
    setForm({ ...emptyForm, kind: form.kind });
    const blockers = publishBlockers(item);
    setMsg(`${clearedSample ? `Cleared ${clearedSample} SAMPLE item(s). ` : ''}Added as draft.${blockers.length ? ' Before publishing: ' + blockers.join('; ') + '.' : ' Ready to publish.'}`);
  }
  function startEdit(i: TrustItem) {
    setEditingId(i.id);
    setForm({ kind: i.kind, title: i.title, detail: i.detail, owner: i.owner, evidenceUrl: i.evidenceUrl, expires: i.expires, region: i.region });
    setTab('content');
    setMsg(`Editing "${i.title}" in place.`);
  }
  function publish(i: TrustItem) {
    const blockers = publishBlockers(i);
    if (blockers.length) { setMsg(`Cannot publish "${i.title}": ${blockers.join('; ')}.`); return; }
    setState(s => ({ ...s, items: s.items.map(x => x.id === i.id ? { ...x, status: 'published' as const } : x) }));
    setMsg(`Published "${i.title}".`);
  }
  const unpublish = (id: string) =>
    setState(s => ({ ...s, items: s.items.map(i => i.id === id ? { ...i, status: 'draft' as const } : i) }));

  async function importFile(file: File) {
    const text = await file.text();
    const parsed = parseImport(text, file.name);
    if (!parsed.items.length) { setMsg(`Import failed: ${parsed.notes.join(' ') || 'no items found'}`); return; }
    const merged = mergeImport(state.items, parsed.items);
    setState(s => ({
      items: merged.items,
      company: parsed.company && !/\(SAMPLE\)/i.test(parsed.company) ? parsed.company
        : (merged.clearedSample && /\(SAMPLE\)/i.test(s.company) ? '' : s.company),
      statusUrls: [...new Set([...s.statusUrls, ...parsed.statusUrls])],
    }));
    setMsg(`Imported ${merged.added} item(s), skipped ${merged.skipped} duplicate(s)` +
      `${merged.clearedSample ? `, cleared ${merged.clearedSample} SAMPLE item(s)` : ''}.` +
      (parsed.notes.length ? ' Notes: ' + parsed.notes.join(' ') : ''));
  }

  return (
    <div className="app">
      <header>
        <div className="seal">TF</div>
        <div><h1>TRUSTFOLIO</h1><p>Your customer trust center — controls, certs, subprocessors, live status. Publish only what you can evidence.</p></div>
        <nav>{(['folio', 'content', 'publish'] as const).map(t => <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{t === 'folio' ? 'Folio' : t === 'content' ? 'Content' : 'Publish'}</button>)}</nav>
      </header>
      <div className="msg">{msg}</div>
      {samples > 0 && <div className="msg"><strong>{samples} SAMPLE item(s)</strong> loaded for preview only — excluded from readiness, totals and every export. Adding or importing your first real item clears them, or{' '}
        <button onClick={() => { setState(s => ({ ...s, items: clearSample(s.items), company: /\(SAMPLE\)/i.test(s.company) ? '' : s.company })); setMsg('Sample cleared.'); }}>clear sample now</button></div>}

      {tab === 'folio' && <>
        <section className="cards">
          <div className="card big"><b>{score === null ? '—' : score + '%'}</b><span>publish-ready (real items only; — = no real data yet, unknown is never 0%)</span></div>
          <div className="card"><b>{pub.length}</b><span>publishable items in export (sample/blocked excluded)</span></div>
          <div className="card"><b>{f.filter(x => x.level === 'high').length}</b><span>high findings (real items)</span></div>
          <div className="card"><b>{real.filter(i => { const d = daysUntil(i.expires); return d !== null && d <= 30 && d >= 0; }).length}</b><span>real items expiring ≤30d</span></div>
        </section>
        <section className="panel"><h2>Fix before publishing</h2>
          {!real.length
            ? <p>No real items yet — sample data never counts here. Add or import your controls, certs and subprocessors in Content.</p>
            : f.length ? f.map((x, i) => <p key={i} className={'finding ' + x.level}>{x.level.toUpperCase()} · {x.text}</p>)
            : <p>Clean — every published item has safe evidence, an owner and a valid expiry date.</p>}
        </section>
        <section className="panel"><h2>Live service status</h2>
          <div className="row">
            <button className="primary" onClick={checkStatus}>Check all live</button>
          </div>
          <div className="form" style={{ marginTop: 10 }}>
            <input placeholder="Your Statuspage URL, e.g. https://status.example.com" value={customUrl} onChange={e => setCustomUrl(e.target.value)} />
            <button onClick={addCustomStatus}>Add + check custom status</button>
          </div>
          {statuses.map(s => <p key={s.source}><strong>{s.name}</strong>: {s.indicator} — {s.description}<br />
            <span className="meta">source {s.source} · checked {s.checkedAt}</span></p>)}
          {!statuses.length && <p>Presets: {PRESETS.map(p => p.name).join(', ')}{state.statusUrls.length ? ` + custom: ${state.statusUrls.join(', ')}` : ''}. Vendor-reported; a failed check is unknown with a checked-at time, never operational.</p>}
        </section>
        <section className="grid">{previewItems.map(i => (
          <article key={i.id} className="item"><span className="kind">{i.kind}{i.sample ? ' · SAMPLE' : ''}</span><h3>{i.title}</h3><p>{i.detail}</p>
            <p className="meta">{i.region} {i.expires ? `· valid to ${i.expires}` : '· expiry unknown'} · <Evidence item={i} /></p></article>))}
        </section>
        {!previewItems.length && <p>Nothing publishable yet — items need a safe http/https evidence link and a valid future expiry date.</p>}
      </>}

      {tab === 'content' && <>
        <section className="panel"><h2>{editingId ? 'Edit item' : 'Add item (starts as draft)'}</h2>
          <div className="form">
            <select value={form.kind} onChange={e => setForm({ ...form, kind: e.target.value as ItemKind })}>
              <option value="control">Control</option><option value="certification">Certification</option><option value="subprocessor">Subprocessor</option><option value="policy">Policy</option>
            </select>
            <input placeholder="Title" value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} />
            <input placeholder="Detail customers will read" value={form.detail} onChange={e => setForm({ ...form, detail: e.target.value })} />
            <input placeholder="Owner" value={form.owner} onChange={e => setForm({ ...form, owner: e.target.value })} />
            <input placeholder="Evidence URL (http/https only)" value={form.evidenceUrl} onChange={e => setForm({ ...form, evidenceUrl: e.target.value })} />
            <input type="date" aria-label="Expiry / review date (required to publish)" value={form.expires} onChange={e => setForm({ ...form, expires: e.target.value })} />
            <input placeholder="Region (subprocessors)" value={form.region} onChange={e => setForm({ ...form, region: e.target.value })} />
            <button className="primary" onClick={save}>{editingId ? 'Save changes' : 'Add draft'}</button>
            {editingId && <button onClick={() => { setEditingId(null); setForm(emptyForm); }}>Cancel edit</button>}
          </div>
          <p className="meta">Publish gate: safe http/https evidence link + a valid, unexpired expiry/review date are required. Unknown or invalid expiry blocks publishing — it never counts as valid.</p>
          {form.evidenceUrl.trim() && !safeHref(form.evidenceUrl) &&
            <p className="finding high">Evidence link blocked: only http/https URLs become links. This value will render as plain text and cannot publish.</p>}
        </section>
        <section className="panel"><h2>Import / restore</h2>
          <p>Import CSV or JSON — including a TrustFolio JSON backup (restore). Re-importing the same file adds no duplicates. First real import clears SAMPLE. Secret-like fields (keys/tokens) are dropped, never stored or exported.</p>
          <div className="row">
            <input ref={fileRef} type="file" accept=".json,.csv,application/json,text/csv" style={{ display: 'none' }}
              onChange={e => { const file = e.target.files?.[0]; if (file) importFile(file); e.target.value = ''; }} />
            <button className="primary" onClick={() => fileRef.current?.click()}>Import CSV / JSON backup</button>
            {samples > 0 && <button onClick={() => { setState(s => ({ ...s, items: clearSample(s.items) })); setMsg('Sample cleared.'); }}>Clear sample</button>}
          </div>
          <p className="meta">CSV columns: kind,title,detail,owner,status,evidence,expires,region</p>
        </section>
        <section className="grid">{state.items.map(i => {
          const blockers = publishBlockers(i);
          return (
            <article key={i.id} className="item">
              <span className="kind">{i.kind} · {effectiveStatus(i)}{i.sample ? ' · SAMPLE' : ''}</span>
              <h3>{i.title}</h3><p>{i.detail}</p>
              <p className="meta">Owner {i.owner || '—'} · {i.expires ? `expires ${i.expires}` : 'expiry unknown'} · <Evidence item={i} />{i.source ? ` · source ${i.source}` : ''}</p>
              {i.status !== 'published' && blockers.length > 0 &&
                <p className="finding high">Cannot publish yet: {blockers.join('; ')}</p>}
              {i.status === 'published' && blockers.length > 0 &&
                <p className="finding high">Blocked from export: {blockers.join('; ')}</p>}
              <div className="row">
                {i.status !== 'published' &&
                  <button disabled={blockers.length > 0} title={blockers.join('; ')} onClick={() => publish(i)}>Publish</button>}
                {i.status === 'published' && <button onClick={() => unpublish(i.id)}>Unpublish</button>}
                <button onClick={() => startEdit(i)}>Edit</button>
                <button onClick={() => { if (confirm('Delete this item?')) setState(s => ({ ...s, items: s.items.filter(x => x.id !== i.id) })); }}>Delete</button>
              </div>
            </article>);
        })}
        </section>
        {!state.items.length && <p>No items. Add one above or import a CSV/JSON backup.</p>}
      </>}

      {tab === 'publish' && <section className="panel"><h2>Publish your trust center</h2>
        <label>Company name <input value={state.company} placeholder="Your company" onChange={e => setState(s => ({ ...s, company: e.target.value }))} /></label>
        <p>Export generates a real standalone HTML page — only publishable items (published + safe http/https evidence + valid unexpired date), everything escaped, live status with source + checked-at. Sample, draft, expired, unknown-expiry and blocked items never leak into the page, CSV or backup.</p>
        <div className="row">
          <button className="primary" onClick={() => download('trust-center.html', exportHtml(state.company || 'Your company', state.items, statuses))}>Download trust-center.html</button>
          <button onClick={() => download('trustfolio-items.csv', itemsCsv(state.items), 'text/csv')}>Export CSV (real only)</button>
          <button onClick={() => download('trustfolio-backup.json', serializeBackup(state.company, state.items, state.statusUrls), 'application/json')}>JSON backup (real only, re-importable)</button>
          <button onClick={() => fileRef.current?.click()}>Restore backup / import</button>
          <button onClick={() => { if (confirm('Reset to sample folio? Your real items will be replaced.')) setState({ company: 'Acme Cloud (SAMPLE)', items: sampleItems(), statusUrls: [] }); }}>Reset sample</button>
        </div>
        <input ref={fileRef} type="file" accept=".json,.csv,application/json,text/csv" style={{ display: 'none' }}
          onChange={e => { const file = e.target.files?.[0]; if (file) importFile(file); e.target.value = ''; }} />
        <h3>Preview (generated page)</h3>
        <iframe title="Trust center preview" sandbox="" srcDoc={exportHtml(state.company || 'Your company', state.items, statuses)} />
      </section>}
      <footer>TrustFolio v{VERSION} · local-first, no login · claims are yours — evidence links make them credible · Python FastAPI + PostgreSQL in server/</footer>
    </div>
  );
}
