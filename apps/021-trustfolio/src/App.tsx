import { useEffect, useMemo, useState } from 'react';
import { TrustItem, ItemKind, PRESETS, findings, readiness, exportHtml, parseStatus, itemsCsv, sampleItems, effectiveStatus, uid, daysUntil } from './lib';

const KEY = 'trustfolio-v1';
function load(): { company: string; items: TrustItem[] } {
  try { const raw = localStorage.getItem(KEY); if (raw) return JSON.parse(raw); } catch {}
  return { company: 'Acme Cloud (SAMPLE)', items: sampleItems() };
}
function download(name: string, text: string, type = 'text/html') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
export default function App() {
  const [state, setState] = useState(load);
  const [tab, setTab] = useState<'folio'|'content'|'publish'>('folio');
  const [statuses, setStatuses] = useState<Record<string,string>>({});
  const [msg, setMsg] = useState('Sample folio loaded — replace with your real controls, certs and subprocessors.');
  const [form, setForm] = useState({ kind: 'control' as ItemKind, title: '', detail: '', owner: '', evidenceUrl: '', expires: '', region: '' });
  useEffect(() => { localStorage.setItem(KEY, JSON.stringify(state)); }, [state]);
  const f = useMemo(() => findings(state.items), [state.items]);
  const score = readiness(state.items);
  const pub = state.items.filter(i => effectiveStatus(i) === 'published');
  async function checkStatus() {
    setMsg('Checking live status presets…');
    const out: Record<string,string> = {};
    await Promise.all(PRESETS.map(async p => {
      try { const r = await fetch(p.url); const j = await r.json(); const s = parseStatus(j); out[p.name] = `${s.indicator} — ${s.description}`; }
      catch { out[p.name] = 'unknown — check failed (never shown as operational)'; }
    }));
    setStatuses(out); setMsg('Live status checked just now. Unknown stays unknown.');
  }
  function add() {
    if (!form.title.trim()) { setMsg('Title required.'); return; }
    const item: TrustItem = { id: uid(), ...form, status: 'draft' };
    setState(s => ({ ...s, items: [item, ...s.items] }));
    setForm({ ...form, title: '', detail: '', evidenceUrl: '', expires: '' });
    setMsg('Added as draft — publish only with evidence + owner.');
  }
  const setStatus = (id: string, status: TrustItem['status']) =>
    setState(s => ({ ...s, items: s.items.map(i => i.id === id ? { ...i, status } : i) }));
  return (
    <div className="app">
      <header>
        <div className="seal">TF</div>
        <div><h1>TRUSTFOLIO</h1><p>Your customer trust center — controls, certs, subprocessors, live status. Publish only what you can evidence.</p></div>
        <nav>{(['folio','content','publish'] as const).map(t => <button key={t} className={tab===t?'on':''} onClick={() => setTab(t)}>{t==='folio'?'Folio':t==='content'?'Content':'Publish'}</button>)}</nav>
      </header>
      <div className="msg">{msg}</div>
      {tab === 'folio' && <>
        <section className="cards">
          <div className="card big"><b>{score}%</b><span>publish-ready (published + evidence + owner)</span></div>
          <div className="card"><b>{pub.length}</b><span>published items in export</span></div>
          <div className="card"><b>{f.filter(x=>x.level==='high').length}</b><span>high findings</span></div>
          <div className="card"><b>{state.items.filter(i=>{const d=daysUntil(i.expires);return d!==null&&d<=30&&d>=0}).length}</b><span>expiring ≤30d</span></div>
        </section>
        <section className="panel"><h2>Fix before publishing</h2>
          {f.length ? f.map((x,i)=><p key={i} className={'finding '+x.level}>{x.level.toUpperCase()} · {x.text}</p>) : <p>Clean — every published item has evidence and an owner.</p>}
        </section>
        <section className="panel"><h2>Live service status</h2>
          <button className="primary" onClick={checkStatus}>Check all live</button>
          {Object.entries(statuses).map(([n,s])=><p key={n}><strong>{n}</strong>: {s}</p>)}
          {!Object.keys(statuses).length && <p>Presets: {PRESETS.map(p=>p.name).join(', ')}. Vendor-reported; a failed check is unknown, never operational.</p>}
        </section>
        <section className="grid">{pub.map(i=>(
          <article key={i.id} className="item"><span className="kind">{i.kind}</span><h3>{i.title}</h3><p>{i.detail}</p>
          <p className="meta">{i.region} {i.expires?`· valid to ${i.expires}`:''} {i.evidenceUrl?<a href={i.evidenceUrl} target="_blank" rel="noreferrer">Evidence</a>:<em>no evidence</em>}</p></article>))}
        </section>
      </>}
      {tab === 'content' && <>
        <section className="panel"><h2>Add item (starts as draft)</h2>
          <div className="form">
            <select value={form.kind} onChange={e=>setForm({...form,kind:e.target.value as ItemKind})}>
              <option value="control">Control</option><option value="certification">Certification</option><option value="subprocessor">Subprocessor</option><option value="policy">Policy</option>
            </select>
            <input placeholder="Title" value={form.title} onChange={e=>setForm({...form,title:e.target.value})} />
            <input placeholder="Detail customers will read" value={form.detail} onChange={e=>setForm({...form,detail:e.target.value})} />
            <input placeholder="Owner" value={form.owner} onChange={e=>setForm({...form,owner:e.target.value})} />
            <input placeholder="Evidence URL" value={form.evidenceUrl} onChange={e=>setForm({...form,evidenceUrl:e.target.value})} />
            <input type="date" value={form.expires} onChange={e=>setForm({...form,expires:e.target.value})} />
            <input placeholder="Region (subprocessors)" value={form.region} onChange={e=>setForm({...form,region:e.target.value})} />
            <button className="primary" onClick={add}>Add draft</button>
          </div>
        </section>
        <section className="grid">{state.items.map(i=>(
          <article key={i.id} className="item"><span className="kind">{i.kind} · {effectiveStatus(i)}</span><h3>{i.title}</h3><p>{i.detail}</p>
          <p className="meta">Owner {i.owner||'—'} {i.expires?`· expires ${i.expires}`:''}</p>
          <div className="row">
            {i.status!=='published' && <button onClick={()=>setStatus(i.id,'published')}>Publish</button>}
            {i.status==='published' && <button onClick={()=>setStatus(i.id,'draft')}>Unpublish</button>}
            <button onClick={()=>{ if(confirm('Delete this item?')) setState(s=>({...s,items:s.items.filter(x=>x.id!==i.id)})); }}>Delete</button>
          </div></article>))}
        </section>
      </>}
      {tab === 'publish' && <section className="panel"><h2>Publish your trust center</h2>
        <label>Company name <input value={state.company} onChange={e=>setState(s=>({...s,company:e.target.value}))} /></label>
        <p>Export generates a real standalone HTML page — only published, unexpired items, everything escaped. Host it anywhere static. Drafts and expired certs never leak into the page.</p>
        <div className="row">
          <button className="primary" onClick={()=>download('trust-center.html', exportHtml(state.company, state.items, statuses))}>Download trust-center.html</button>
          <button onClick={()=>download('trustfolio-items.csv', itemsCsv(state.items), 'text/csv')}>Export CSV</button>
          <button onClick={()=>download('trustfolio-backup.json', JSON.stringify(state,null,2), 'application/json')}>JSON backup</button>
          <button onClick={()=>{ if(confirm('Reset to sample folio?')) setState({company:'Acme Cloud (SAMPLE)', items: sampleItems()}); }}>Reset sample</button>
        </div>
        <h3>Preview (generated page)</h3>
        <iframe title="Trust center preview" sandbox="" srcDoc={exportHtml(state.company, state.items, statuses)} />
      </section>}
      <footer>TrustFolio v0.1.0 · local-first, no login · claims are yours — evidence links make them credible · Python FastAPI + PostgreSQL in server/</footer>
    </div>
  );
}
