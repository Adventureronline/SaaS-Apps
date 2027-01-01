import { useEffect, useMemo, useState } from 'react';
import { applyLiveCheck, blankEntry, daysUntil, entryFromOpenRouter, entryFromRow, formatPricePer1M,
  hfApiUrl, hfUrl, isValidHfId, licenceClass, lintModel, makeBackup, markCheckFailed, mergeEntries,
  nextId, normalizeEntry, normalizeLookupInput, OPENROUTER_MODELS_URL, parseBackup, parseCsv,
  parseHfModel, parseIdList, parseOpenRouterModels, registerStats, reviewAgenda, reviewText,
  riskTier, safeUrl, samples, searchOpenRouter, TIER_ORDER, toCsv, todayISO,
  type ApprovalStatus, type HfMeta, type ModelEntry, type OpenRouterModel } from './lib';

const LS_ITEMS = 'modeldocket.items.v1';
const LS_SETTINGS = 'modeldocket.settings.v1';
type Tab = 'cabinet' | 'review' | 'lookup' | 'import' | 'vault';

const IS_DEMO = new URLSearchParams(location.search).has('demo');
/** Give every entry a unique id (imports/restores can collide). */
function uniqueIds(list: ModelEntry[]): ModelEntry[] {
  const seen = new Set<string>(); const out: ModelEntry[] = [];
  for (const m of list) {
    const id = m.id && !seen.has(m.id) ? m.id : nextId(out);
    seen.add(id); out.push(id === m.id ? m : { ...m, id });
  }
  return out;
}
function loadItems(): ModelEntry[] {
  try {
    const raw = localStorage.getItem(LS_ITEMS);
    if (raw) {
      const data = JSON.parse(raw);
      if (Array.isArray(data))
        return uniqueIds(data.map(d => normalizeEntry(d)).filter(Boolean) as ModelEntry[]);
    }
  } catch { /* corrupted storage falls through to empty/demo */ }
  if (IS_DEMO) return samples();
  return [];
}
const fmtNum = (n: number | null) => n === null ? '—' : n.toLocaleString('en-US');
const download = (name: string, text: string, type = 'text/plain') => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click();
  URL.revokeObjectURL(a.href);
};

async function fetchHf(id: string): Promise<HfMeta> {
  let res: Response;
  try {
    res = await fetch(hfApiUrl(id), { signal: AbortSignal.timeout(15000) });
  } catch {
    throw new Error('Could not reach Hugging Face (offline or timed out). Your register still works — try the lookup again when connected.');
  }
  if (res.status === 404 || res.status === 401 || res.status === 403)
    throw new Error(`"${id}" not found, gated, or private on Hugging Face (HTTP ${res.status}). Check the exact model ID — nothing was invented.`);
  if (res.status === 429)
    throw new Error('Hugging Face is rate-limiting lookups right now (HTTP 429). Wait a minute and try again.');
  if (!res.ok) throw new Error(`Hugging Face lookup failed (HTTP ${res.status}).`);
  const meta = parseHfModel(await res.json());
  if (!meta) throw new Error('Unexpected response from Hugging Face.');
  return meta;
}
async function fetchOpenRouter(): Promise<OpenRouterModel[]> {
  let res: Response;
  try {
    res = await fetch(OPENROUTER_MODELS_URL, { signal: AbortSignal.timeout(20000) });
  } catch {
    throw new Error('Could not reach OpenRouter (offline or timed out) — provider pricing is unknown right now, not zero. Try again when connected.');
  }
  if (!res.ok) throw new Error(`OpenRouter lookup failed (HTTP ${res.status}) — provider pricing unknown, nothing invented.`);
  const models = parseOpenRouterModels(await res.json());
  if (!models.length) throw new Error('OpenRouter returned no models — pricing unknown, nothing invented.');
  return models;
}
const entryFromHf = (meta: HfMeta): ModelEntry => ({
  ...blankEntry(), name: meta.hfId.split('/').pop() || meta.hfId, provider: meta.provider,
  hfId: meta.hfId, licence: meta.licence, sourceUrl: hfUrl(meta.hfId),
  lastModified: meta.lastModified, downloads: meta.downloads,
  downloadsAllTime: meta.downloadsAllTime, likes: meta.likes,
  pipelineTag: meta.pipelineTag, gated: meta.gated,
  liveCheckedAt: new Date().toISOString(),
  notes: 'Pre-filled from live Hugging Face metadata. Add owner, purpose, approval and a review date before relying on this card.',
  history: [{ at: new Date().toISOString(), actor: 'lookup', action: `Pre-filled from live Hugging Face metadata${meta.gated ? ' (gated model)' : ''}` }],
});

export default function App() {
  const [items, setItems] = useState<ModelEntry[]>(loadItems);
  const [tab, setTab] = useState<Tab>('cabinet');
  const [editing, setEditing] = useState<ModelEntry | null>(null);
  const [dossier, setDossier] = useState<ModelEntry | null>(null);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | ApprovalStatus>('all');
  const [sort, setSort] = useState<'review' | 'tier' | 'name'>('review');
  const [actor, setActor] = useState(() => { try { return JSON.parse(localStorage.getItem(LS_SETTINGS) ?? '{}').actor ?? ''; } catch { return ''; } });
  const [notify, setNotify] = useState(() => { try { return JSON.parse(localStorage.getItem(LS_SETTINGS) ?? '{}').notify ?? false; } catch { return false; } });
  const [toast, setToast] = useState('');
  const [stamp, setStamp] = useState('');

  useEffect(() => { try { localStorage.setItem(LS_ITEMS, JSON.stringify(items)); } catch { /* quota: export a backup */ } }, [items]);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(''), 4500); return () => clearTimeout(t); }, [toast]);
  useEffect(() => { localStorage.setItem(LS_SETTINGS, JSON.stringify({ actor, notify })); }, [actor, notify]);
  useEffect(() => { if (notify) void scheduleAlerts(items); }, [notify, items]);

  const agenda = useMemo(() => reviewAgenda(items), [items]);
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter(m => (statusFilter === 'all' || m.approvalStatus === statusFilter) &&
      (!q || [m.id, m.name, m.provider, m.owner, m.hfId, m.purpose, m.licence, m.approvalStatus, m.approver].join(' ').toLowerCase().includes(q)))
      .sort((a, b) => sort === 'name' ? a.name.localeCompare(b.name)
        : sort === 'tier' ? TIER_ORDER[riskTier(a)] - TIER_ORDER[riskTier(b)]
        : (a.reviewDate || '9999').localeCompare(b.reviewDate || '9999'));
  }, [items, query, statusFilter, sort]);

  const save = (e: ModelEntry) => {
    const now = new Date().toISOString();
    const cleared = !e.sample ? items.filter(m => m.sample && m.id !== e.id).length : 0;
    setItems(prev => {
      const base = !e.sample ? prev.filter(m => !m.sample || m.id === e.id) : prev;
      if (e.id && base.some(x => x.id === e.id))
        return base.map(x => x.id === e.id ? { ...e, checkDiff: [], updatedAt: now,
          history: [...x.history, { at: now, actor: actor || 'you', action: 'Edited' }] } : x);
      const withId = { ...e, checkDiff: [], id: e.id || nextId(base), updatedAt: now,
        history: e.history.length ? e.history : [{ at: now, actor: actor || 'you', action: 'Registered' }] };
      return [...base, withId];
    });
    setEditing(null);
    setToast(`Catalogued ${e.name}${cleared ? ` · ${cleared} SAMPLE card(s) auto-cleared (first real entry)` : ''}`);
  };
  const recheck = async (m: ModelEntry) => {
    try {
      let entry: ModelEntry; let diff: string[];
      if (m.hfId) {
        const meta = await fetchHf(m.hfId);
        ({ entry, diff } = applyLiveCheck(m, { licence: meta.licence, gated: meta.gated,
          downloads: meta.downloads, downloadsAllTime: meta.downloadsAllTime, likes: meta.likes,
          lastModified: meta.lastModified, source: 'Hugging Face' }));
      } else if (m.providerModelId) {
        const found = (await fetchOpenRouter()).find(x => x.id.toLowerCase() === m.providerModelId.toLowerCase());
        if (!found) throw new Error(`"${m.providerModelId}" is no longer listed on OpenRouter — pricing/deprecation unknown, stored values kept.`);
        ({ entry, diff } = applyLiveCheck(m, { pricePromptPer1M: found.pricePromptPer1M,
          priceCompletionPer1M: found.priceCompletionPer1M, deprecationDate: found.expirationDate,
          source: 'OpenRouter' }));
      } else { setToast('No Hugging Face or OpenRouter ID on this card — add one to enable live re-check.'); return; }
      setItems(prev => prev.map(x => x.id === m.id ? entry : x));
      setToast(diff.length ? `Re-check ${m.name}: ${diff.join('; ')}` : `Re-check ${m.name}: no changes`);
    } catch (err: any) {
      setItems(prev => prev.map(x => x.id === m.id ? markCheckFailed(x, err.message) : x));
      setToast(err.message);
    }
  };
  const act = (m: ModelEntry, action: string, patch: Partial<ModelEntry>) => {
    const now = new Date().toISOString();
    setItems(prev => prev.map(x => x.id === m.id ? { ...x, ...patch, updatedAt: now,
      history: [...x.history, { at: now, actor: actor || 'you', action }] } : x));
    if (action.startsWith('Approved')) { setStamp(m.id); setTimeout(() => setStamp(''), 1600); }
    setToast(`${action}: ${m.name}`);
  };
  const approve = (m: ModelEntry) => {
    if (!actor.trim()) { setToast('Set your name in the Vault first — an approval needs a named approver.'); setTab('vault'); return; }
    act(m, 'Approved', { approvalStatus: 'approved', approver: actor.trim(), approvalVerified: true });
  };
  const sampleCount = items.filter(m => m.sample).length;
  const stats = registerStats(items); // real entries only — samples never in totals

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand"><div className="seal-logo">MD</div>
          <div><h1>ModelDocket</h1><p>AI model inventory · every model, catalogued &amp; governed</p></div>
        </div>
        <nav className="tabs">
          {(['cabinet', 'review', 'lookup', 'import', 'vault'] as Tab[]).map(t =>
            <button key={t} aria-pressed={tab === t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
              {t === 'cabinet' ? 'Cabinet' : t === 'review' ? `Review (${stats.needReview})` : t[0].toUpperCase() + t.slice(1)}
            </button>)}
        </nav>
        <button className="primary" onClick={() => setEditing(blankEntry())}>+ Register model</button>
      </header>

      <div className="notice">ModelDocket answers <strong>which AI models are we using, who approved them, and which are risky or forgotten?</strong> Risk tiers are a heuristic, not a compliance score or legal advice. A clean lint means <em>no configured rules triggered</em>.</div>
      {toast && <div className="toast" onClick={() => setToast('')}>{toast}</div>}

      {tab === 'cabinet' && (
        <main>
          {items.length > 0 && (
            <div className="stats" aria-label="Register summary">
              <span><strong>{stats.catalogued}</strong> catalogued{stats.samples ? ` (+${stats.samples} SAMPLE, not counted)` : ''}</span>
              <span><strong>{stats.needReview}</strong> need review</span>
              <span className={stats.overdue ? 'bad' : ''}><strong>{stats.overdue}</strong> review overdue</span>
              <span className={stats.unowned ? 'bad' : ''}><strong>{stats.unowned}</strong> unowned</span>
              <span className={stats.deprecating ? 'bad' : ''}><strong>{stats.deprecating}</strong> deprecating ≤90d</span>
            </div>
          )}
          {sampleCount > 0 && (
            <div className="sample-banner">
              <span><strong>{sampleCount} labelled SAMPLE card{sampleCount > 1 ? 's' : ''}</strong> — real model names and licences, invented owners/approvals/review dates. Explore freely; they are not your register.</span>
              <button onClick={() => setItems(prev => prev.filter(m => !m.sample))}>Clear samples</button>
            </div>
          )}
          <div className="toolbar">
            <div className="chips">
              {(['all', 'proposed', 'approved', 'conditional', 'rejected', 'retired'] as const).map(s =>
                <button key={s} className={`chip ${statusFilter === s ? 'on' : ''}`} onClick={() => setStatusFilter(s)}>
                  {s === 'all' ? `All · ${stats.catalogued}${stats.samples ? ` +${stats.samples} SAMPLE` : ''}` : `${s} · ${items.filter(m => !m.sample && m.approvalStatus === s).length}`}
                </button>)}
            </div>
            <input className="search" placeholder="Search model, provider, owner…" value={query} onChange={e => setQuery(e.target.value)} />
            <select value={sort} onChange={e => setSort(e.target.value as any)}>
              <option value="review">Sort: review date</option><option value="tier">Sort: risk tier</option><option value="name">Sort: name</option>
            </select>
          </div>
          {items.length === 0 ? (
            <div className="empty">
              <h2>The cabinet is empty — here is the whole job</h2>
              <ol className="steps">
                <li><strong>Catalogue</strong> each AI model you use: live Hugging Face / OpenRouter lookup, manual card, or import.</li>
                <li><strong>Name an owner</strong>, what it is for, who approved it, and a review date.</li>
                <li><strong>Work the Review tab</strong> — ModelDocket flags unowned, unapproved, overdue and risky-licence cards, worst first.</li>
              </ol>
              <div className="row">
                <button className="primary" onClick={() => setTab('lookup')}>Live model lookup</button>
                <button onClick={() => setEditing(blankEntry())}>Register manually</button>
                <button onClick={() => setTab('import')}>Import register</button>
                <button onClick={() => setItems(samples())}>Load labelled samples</button>
              </div>
              <p className="muted">Local-first: no login, nothing leaves this device except the optional Hugging Face lookup you trigger.</p>
            </div>
          ) : visible.length === 0 ? (
            <div className="empty"><h2>No cards match</h2>
              <p>Nothing in the cabinet matches that search/filter.</p>
              <div className="row"><button onClick={() => { setQuery(''); setStatusFilter('all'); }}>Clear search &amp; filter</button></div>
            </div>
          ) : (
            <div className="grid">
              {visible.map(m => {
                const flags = lintModel(m, items); const tier = riskTier(m);
                return (
                  <article key={m.id} className={`card tier-${tier}`}>
                    <div className="card-head">
                      <span className="cat-no">{m.id}{m.sample && <span className="sample">SAMPLE</span>}</span>
                      <span className={`grade grade-${tier}`} title="Heuristic risk tier">{tier}</span>
                    </div>
                    <h3>{m.name}</h3>
                    <p className="sub">{m.provider || 'provider unknown'}{m.version ? ` · ${m.version}` : ''}{m.pipelineTag ? ` · ${m.pipelineTag}` : ''}</p>
                    <p className="purpose">{m.purpose || 'Purpose not recorded.'}</p>
                    <dl>
                      <div><dt>Owner</dt><dd>{m.owner || <em className="bad">none</em>}</dd></div>
                      <div><dt>Data</dt><dd>{m.dataSensitivity} · {m.autonomy}</dd></div>
                      <div><dt>Licence</dt><dd className={licenceClass(m.licence) !== 'permissive' ? 'bad' : ''}>{m.licence} ({licenceClass(m.licence)})</dd></div>
                      <div><dt>Review</dt><dd>{m.reviewDate || '—'} <span className="muted">({reviewText(m)})</span></dd></div>
                      {m.deprecationDate && <div><dt>Deprecation/EOL</dt><dd className={(daysUntil(m.deprecationDate) ?? 999) <= 90 ? 'bad' : ''}>{m.deprecationDate}</dd></div>}
                      {(m.pricePromptPer1M !== null || m.priceCompletionPer1M !== null) &&
                        <div><dt>Price in/out</dt><dd>{formatPricePer1M(m.pricePromptPer1M)} / {formatPricePer1M(m.priceCompletionPer1M)}<br /><span className="muted">{m.priceSource || 'source unknown'} · checked {m.priceCheckedAt.slice(0, 10) || 'unknown'}</span></dd></div>}
                      {m.gated && <div><dt>Gated</dt><dd>yes</dd></div>}
                      {m.downloads !== null && <div><dt>Downloads · 30d</dt><dd>{fmtNum(m.downloads)}</dd></div>}
                      {m.lastModified && <div><dt>Upstream</dt><dd>{m.lastModified.slice(0, 10)}</dd></div>}
                      {m.liveCheckedAt && <div><dt>Last live check</dt><dd>{m.liveCheckedAt.slice(0, 10)}</dd></div>}
                    </dl>
                    {flags.length > 0 && <p className="lint">⚑ {flags.length} warning{flags.length>1?'s':''} · {flags[0].message}</p>}
                    {m.checkDiff.length > 0 && <p className="unverified">Changed since last check: {m.checkDiff.join('; ')}</p>}
                    {m.liveCheckError && <p className="unverified">Last re-check failed — values may be stale: {m.liveCheckError}</p>}
                    {m.approvalVerified === false && (m.approvalStatus === 'approved' || m.approvalStatus === 'conditional') &&
                      <p className="unverified">Approval imported — not verified</p>}
                    <div className="gauge" title={`Data sensitivity: ${m.dataSensitivity}`}>
                      <span>Sensitivity</span>
                      {[0,1,2,3,4].map(i => <i key={i} className={i <= ['public','internal','confidential','personal','sensitive'].indexOf(m.dataSensitivity) ? 'on' : ''} />)}
                      <em>{m.dataSensitivity}</em>
                    </div>
                    <div className="card-foot">
                      <div className="row">
                        <button onClick={() => setEditing(m)}>Open card</button>
                        <button onClick={() => setDossier(m)}>Dossier</button>
                        {(m.hfId || m.providerModelId) && !m.sample &&
                          <button onClick={() => void recheck(m)}>Re-check live</button>}
                        {m.approvalStatus === 'proposed' &&
                          <button className="approve" onClick={() => approve(m)}>Approve</button>}
                      </div>
                      <div className={`seal seal-${stamp === m.id ? 'approved' : m.approvalStatus} ${stamp === m.id ? 'stamp-in' : ''}`}
                        style={{ transform: `rotate(${(m.id.split('').reduce((a,c)=>a+c.charCodeAt(0),0)%13)-6}deg)` }}
                        aria-label={`Approval status: ${m.approvalStatus}`}>
                        {stamp === m.id ? 'APPROVED' : m.approvalStatus.toUpperCase()}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </main>
      )}

      {tab === 'review' && (
        <main>
          <h2 className="page-title">Review agenda</h2>
          <p className="muted">Governance problems, worst first. Work the list; each decision is recorded in the model's history.</p>
          {agenda.length === 0 ? <div className="empty"><h2>No configured rules triggered</h2><p>That is not the same as “acceptable risk” — it means the lint found nothing to flag.</p></div> :
            agenda.map(({ model: m, flags }) => (
              <article key={m.id} className="agenda-row">
                <div><strong>{m.id} — {m.name}</strong>{m.sample && <span className="sample">SAMPLE</span>} <span className={`grade grade-${riskTier(m)}`}>{riskTier(m)}</span>
                  <ul>{flags.map(f => <li key={f.rule}><span className={`sev sev-${f.severity}`}>{f.severity}</span> {f.message}</li>)}</ul>
                </div>
                <div className="row">
                  <button onClick={() => setEditing(m)}>Fix</button>
                  <button onClick={() => { if (confirm(`Retire ${m.name}? It stays in the register, marked retired.`)) act(m, 'Retired', { approvalStatus: 'retired' }); }}>Retire</button>
                </div>
              </article>
            ))}
        </main>
      )}

      {tab === 'lookup' && <Lookup onUse={e => setEditing(e)} onBulk={entries => {
        const r = mergeEntries(items, entries); setItems(r.items);
        setToast(`Catalogued ${r.added} model(s) from live lookup${r.skipped ? ` · ${r.skipped} duplicate(s) skipped` : ''}${r.samplesCleared ? ` · ${r.samplesCleared} SAMPLE card(s) auto-cleared` : ''}`);
        setTab('cabinet');
      }} />}

      {tab === 'import' && <Import onImport={entries => {
        const r = mergeEntries(items, entries); setItems(r.items);
        setToast(`Imported ${r.added} entr${r.added === 1 ? 'y' : 'ies'} (approvals not verified)${r.skipped ? ` · ${r.skipped} duplicate(s) skipped — re-import adds nothing twice` : ''}${r.samplesCleared ? ` · ${r.samplesCleared} SAMPLE card(s) auto-cleared` : ''}`);
        setTab('cabinet');
      }} />}

      {tab === 'vault' && (
        <main className="vault">
          <h2 className="page-title">Vault</h2>
          <section><h3>Your name (recorded as actor)</h3>
            <input value={actor} onChange={e => setActor(e.target.value)} placeholder="e.g. A. Rahman, AI Governance" />
            <p className="muted">Used as the named approver when you approve a card, and recorded in each card's history. It is a record, not a signature.</p></section>
          <section><h3>Review alerts</h3>
            <label className="row"><input type="checkbox" checked={notify} onChange={e => setNotify(e.target.checked)} />
              Notify 30/14/7/1 days before a review date (Android local notifications; web fallback while open)</label></section>
          <section><h3>Export</h3><div className="row">
            <button disabled={!stats.catalogued} onClick={() => download('modeldocket-register.csv', toCsv(items), 'text/csv')}>CSV register</button>
            <button disabled={!stats.catalogued} onClick={() => download('modeldocket-backup.json', makeBackup(items), 'application/json')}>JSON backup</button>
            <span className="muted">Exports contain real entries only (SAMPLE cards excluded), secrets redacted, unsafe links dropped.</span>
            <button onClick={() => window.print()}>Print full inventory</button>
          </div></section>
          <section><h3>Restore</h3>
            <input type="file" accept=".json" onChange={async e => {
              const f = e.target.files?.[0]; if (!f) return;
              try {
                const entries = uniqueIds(parseBackup(await f.text()));
                if (!entries.length) throw new Error('no entries');
                if (confirm(`Restore ${entries.length} entries? This replaces the ${items.length} currently on this device.`)) {
                  setItems(entries); setToast(`Restored ${entries.length} entries`);
                }
              } catch { setToast('That file is not a ModelDocket JSON backup.'); }
              e.target.value = '';
            }} /></section>
          <section><h3>Samples &amp; danger zone</h3><div className="row">
            <button onClick={() => setItems(prev => [...prev.filter(m => !m.sample), ...samples()])}>Load labelled samples</button>
            <button disabled={!sampleCount} onClick={() => setItems(prev => prev.filter(m => !m.sample))}>Clear samples ({sampleCount})</button>
            <button className="danger" onClick={() => { if (confirm('Delete ALL entries on this device?')) setItems([]); }}>Delete everything</button>
          </div></section>
          <section><h3>Privacy</h3>
            <p className="muted">Local-first: the register lives on this device, no login, no account. The only network calls are the optional Hugging Face and OpenRouter public-metadata lookups you trigger (no key). They cannot see private deployments. Move data between PC and phone with JSON backup/restore.</p></section>
          <div className="print-only"><h2>Model inventory — {todayISO()}</h2>
            {items.map(m => <p key={m.id}>{m.sample ? 'SAMPLE · ' : ''}{m.id} · {m.name} · {m.provider} · {m.approvalStatus} · owner {m.owner || '—'} · licence {m.licence} ({licenceClass(m.licence)}) · review {m.reviewDate || '—'}{m.deprecationDate ? ` · EOL ${m.deprecationDate}` : ''} · tier {riskTier(m)}</p>)}
          </div>
        </main>
      )}

      {editing && <Editor entry={editing} all={items} onClose={() => setEditing(null)} onSave={save}
        onDelete={id => { setItems(prev => prev.filter(m => m.id !== id)); setEditing(null); }} />}
      {dossier && (
        <div className="overlay" onClick={() => setDossier(null)}>
          <div className="dossier" onClick={e => e.stopPropagation()}>
            <div className="row spread"><h2>{dossier.id} — {dossier.name}</h2><button onClick={() => setDossier(null)}>Close</button></div>
            <p className="muted">Model dossier · generated {todayISO()} · heuristic tier {riskTier(dossier)} · not legal/compliance advice{dossier.sample ? ' · SAMPLE scenario, not a real register entry' : ''}</p>
            <dl className="dossier-dl">
              {[['Provider', dossier.provider], ['Version', dossier.version], ['Hugging Face ID', dossier.hfId],
                ['Owner', dossier.owner], ['Purpose', dossier.purpose], ['Data sensitivity', dossier.dataSensitivity],
                ['Autonomy', dossier.autonomy], ['Human oversight', dossier.humanOversight],
                ['Approval', `${dossier.approvalStatus}${dossier.approver ? ' by ' + dossier.approver : ''}${dossier.approvalVerified === false ? ' (imported, not verified)' : ''}`],
                ['Licence', `${dossier.licence} (${licenceClass(dossier.licence)})`], ['Deployment', dossier.deployment],
                ['Review date', `${dossier.reviewDate} (${reviewText(dossier)})`],
                ['Deprecation/EOL date', dossier.deprecationDate],
                ['OpenRouter ID', dossier.providerModelId],
                ['Price prompt/completion', `${formatPricePer1M(dossier.pricePromptPer1M)} / ${formatPricePer1M(dossier.priceCompletionPer1M)} (${dossier.priceSource || 'source unknown'}, checked ${dossier.priceCheckedAt.slice(0, 10) || 'unknown'})`],
                ['Gated', dossier.gated === undefined ? '' : dossier.gated ? 'yes' : 'no'],
                ['Last live check', dossier.liveCheckedAt.slice(0, 10)],
                ['Changed since last check', dossier.checkDiff.join('; ')],
                ['Source', safeUrl(dossier.sourceUrl)], ['Upstream last modified', dossier.lastModified],
                ['Downloads (30 days / all time) / likes', `${fmtNum(dossier.downloads)} / ${fmtNum(dossier.downloadsAllTime ?? null)} / ${fmtNum(dossier.likes)}`],
                ['Notes', dossier.notes]].map(([k, v]) =>
                <div key={k}><dt>{k}</dt><dd>{v || '—'}</dd></div>)}
            </dl>
            <h3>Lint</h3>
            {lintModel(dossier, items).length === 0 ? <p>No configured rules triggered.</p> :
              <ul>{lintModel(dossier, items).map(f => <li key={f.rule}>[{f.severity}] {f.message}</li>)}</ul>}
            <h3>History</h3>
            <ul>{dossier.history.map((h, i) => <li key={i}>{h.at.slice(0, 10)} · {h.actor} · {h.action}{h.note ? ` — ${h.note}` : ''}</li>)}</ul>
            <button className="primary" onClick={() => window.print()}>Print dossier</button>
          </div>
        </div>
      )}
      <footer>ModelDocket v0.3.0 · App #004 of the SaaS 200 campaign · local-first, no login · risk tiers are a heuristic, not a compliance score</footer>
    </div>
  );
}

function Lookup({ onUse, onBulk }: { onUse: (e: ModelEntry) => void; onBulk: (e: ModelEntry[]) => void }) {
  const [id, setId] = useState('sentence-transformers/all-MiniLM-L6-v2');
  const [meta, setMeta] = useState<HfMeta | null>(null);
  const [bulk, setBulk] = useState('');
  const [bulkResult, setBulkResult] = useState<{ ok: ModelEntry[]; errors: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [orQuery, setOrQuery] = useState('');
  const [orModels, setOrModels] = useState<OpenRouterModel[] | null>(null);
  const [orError, setOrError] = useState('');
  const runOpenRouter = async () => {
    setOrError(''); setBusy(true);
    try { setOrModels(await fetchOpenRouter()); }
    catch (e: any) { setOrModels(null); setOrError(e.message); }
    finally { setBusy(false); }
  };
  const run = async () => {
    setError(''); setMeta(null);
    const normalized = normalizeLookupInput(id);
    if (!normalized || !isValidHfId(normalized)) {
      setError('That does not look like a Hugging Face model ID or URL (expected owner/model-name, e.g. Qwen/Qwen3-8B).'); return;
    }
    setId(normalized); setBusy(true);
    try { setMeta(await fetchHf(normalized)); } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };
  const runBulk = async () => {
    const ids = parseIdList(bulk); const ok: ModelEntry[] = []; const errors: string[] = [];
    if (!ids.length) { setBulkResult({ ok, errors: ['No valid model IDs found — paste one owner/model-name (or Hugging Face URL) per line.'] }); return; }
    if (ids.length > 25) errors.push(`Only the first 25 of ${ids.length} IDs were looked up.`);
    setBusy(true);
    for (const x of ids.slice(0, 25)) {
      try { ok.push(entryFromHf(await fetchHf(x))); } catch (e: any) { errors.push(e.message); }
    }
    setBusy(false); setBulkResult({ ok, errors });
  };
  return (
    <main className="panel">
      <h2 className="page-title">Live Hugging Face lookup</h2>
      <p className="muted">Real public metadata, no key: licence, downloads (trailing 30 days, as Hugging Face counts them — automated pulls included), likes, last modified, task. Paste a model ID or a huggingface.co URL. Public data only — it cannot see private deployments; gated models show their public card, private/missing ones return an honest error.</p>
      <div className="row">
        <input className="grow" value={id} onChange={e => setId(e.target.value)} placeholder="owner/model-name"
          onKeyDown={e => { if (e.key === 'Enter' && !busy) void run(); }} aria-label="Hugging Face model ID" />
        <button className="primary" disabled={busy} onClick={run}>{busy ? 'Looking up…' : 'Look up live'}</button>
      </div>
      {error && <p className="error">{error}</p>}
      {meta && (
        <article className="card lookup-card">
          <h3>{meta.hfId}</h3>
          <dl>
            <div><dt>Licence</dt><dd className={licenceClass(meta.licence) !== 'permissive' ? 'bad' : ''}>{meta.licence} ({licenceClass(meta.licence)})</dd></div>
            <div><dt>Task</dt><dd>{meta.pipelineTag || '—'}</dd></div>
            <div><dt>Downloads · 30 days</dt><dd>{fmtNum(meta.downloads)}</dd></div>
            <div><dt>Downloads · all time</dt><dd>{fmtNum(meta.downloadsAllTime)}</dd></div>
            <div><dt>Likes</dt><dd>{fmtNum(meta.likes)}</dd></div>
            <div><dt>Last modified</dt><dd>{meta.lastModified.slice(0, 10) || '—'}</dd></div>
            <div><dt>Gated</dt><dd>{meta.gated ? 'yes' : 'no'}</dd></div>
          </dl>
          <div className="row">
            <button className="primary" onClick={() => onUse(entryFromHf(meta))}>Register this model</button>
            <a href={hfUrl(meta.hfId)} target="_blank" rel="noreferrer">Open on Hugging Face</a>
          </div>
        </article>
      )}
      <h3>Provider models &amp; live pricing — OpenRouter</h3>
      <p className="muted">Live catalogue from openrouter.ai (no key): model IDs, prompt/completion pricing per 1M tokens, context length and expiration (deprecation) dates where published, with source and checked-at. OpenRouter does not publish licences, so those cards start as licence <strong>unknown</strong> until you verify provider terms. If the fetch fails, pricing is shown as unknown — never zero.</p>
      <div className="row">
        <input className="grow" value={orQuery} onChange={e => setOrQuery(e.target.value)}
          placeholder="Search provider models, e.g. gpt-4o, claude, llama" aria-label="OpenRouter model search"
          onKeyDown={e => { if (e.key === 'Enter' && !busy) void runOpenRouter(); }} />
        <button className="primary" disabled={busy} onClick={runOpenRouter}>{busy ? 'Fetching…' : 'Fetch live catalogue'}</button>
      </div>
      {orError && <p className="error">{orError}</p>}
      {orModels && (
        <div>
          <p>{orModels.length} live models · source OpenRouter · checked {orModels[0]?.checkedAt.slice(0, 10)} · showing {searchOpenRouter(orModels, orQuery).length} match(es)</p>
          <ul>{searchOpenRouter(orModels, orQuery).map(m => (
            <li key={m.id}><strong>{m.name}</strong> ({m.id}) · in {formatPricePer1M(m.pricePromptPer1M)} · out {formatPricePer1M(m.priceCompletionPer1M)}
              {m.contextLength ? ` · context ${m.contextLength.toLocaleString('en-US')}` : ''}
              {m.expirationDate ? ` · expires/EOL ${m.expirationDate}` : ''}{' '}
              <button onClick={() => onUse(entryFromOpenRouter(m))}>Register</button></li>))}
          </ul>
          {searchOpenRouter(orModels, orQuery).length === 0 && <p className="muted">No live model matches that search.</p>}
        </div>
      )}
      <h3>Bulk: paste a list of model IDs</h3>
      <textarea rows={5} value={bulk} onChange={e => setBulk(e.target.value)}
        placeholder={'org/model-a\nhttps://huggingface.co/org/model-b\ngpt2'} />
      <div className="row"><button disabled={busy} onClick={runBulk}>Look up all (max 25)</button></div>
      {bulkResult && (
        <div>
          <p>{bulkResult.ok.length} found live{bulkResult.errors.length ? `, ${bulkResult.errors.length} problem(s) below` : ''}.</p>
          <ul>{bulkResult.ok.map(e => <li key={e.hfId}>{e.hfId} · {e.licence} · {fmtNum(e.downloads)} downloads (30d)</li>)}</ul>
          {bulkResult.errors.map((e, i) => <p key={i} className="error">{e}</p>)}
          {bulkResult.ok.length > 0 &&
            <button className="primary" onClick={() => onBulk(bulkResult.ok)}>Catalogue {bulkResult.ok.length} model(s)</button>}
        </div>
      )}
    </main>
  );
}

function Import({ onImport }: { onImport: (e: ModelEntry[]) => void }) {
  const [text, setText] = useState('');
  const [preview, setPreview] = useState<ModelEntry[] | null>(null);
  const [error, setError] = useState('');
  const parse = (raw: string) => {
    setError('');
    try {
      const trimmed = raw.trim();
      if (trimmed.startsWith('[')) {
        const data = JSON.parse(trimmed);
        if (!Array.isArray(data)) throw new Error('JSON must be an array of entries.');
        const now = new Date().toISOString();
        const entries = (data.map((d: any) => normalizeEntry(d, now)).filter(Boolean) as ModelEntry[])
          .map(e => ({ ...e,
            approvalVerified: e.approvalStatus === 'approved' || e.approvalStatus === 'conditional' ? false : e.approvalVerified,
            history: [...e.history, { at: now, actor: 'import', action: 'Imported (approval not verified)' }] }));
        if (!entries.length) throw new Error('No entries with a name or Hugging Face ID found in that JSON.');
        setPreview(entries);
      } else {
        const entries = parseCsv(raw).map(r => entryFromRow(r)).filter(Boolean) as ModelEntry[];
        if (!entries.length) throw new Error('No rows with a name/model column found. Header row required.');
        setPreview(entries);
      }
    } catch (e: any) { setError(e.message); setPreview(null); }
  };
  return (
    <main className="panel">
      <h2 className="page-title">Import register</h2>
      <p className="muted">Paste CSV (header row: name, provider, version, hfId, owner, purpose, dataSensitivity, approvalStatus, licence, reviewDate…) or a JSON array. Dry-run preview first; imported approvals are recorded as <strong>not verified</strong>, missing fields stay missing and get flagged.</p>
      <textarea rows={8} value={text} onChange={e => setText(e.target.value)} placeholder="name,provider,owner,licence,reviewDate&#10;Support Bot,ExampleAI,,unknown,2027-01-01" />
      <div className="row">
        <button onClick={() => parse(text)}>Preview import</button>
        <input type="file" accept=".csv,.json,.txt" onChange={async e => {
          const f = e.target.files?.[0]; if (!f) return;
          const raw = await f.text(); setText(raw); parse(raw);
        }} />
      </div>
      {error && <p className="error">{error}</p>}
      {preview && (
        <div>
          <p>{preview.length} entr{preview.length === 1 ? 'y' : 'ies'} ready:</p>
          <ul>{preview.slice(0, 20).map((e, i) => <li key={i}>{e.name} · {e.provider || '—'} · owner {e.owner || 'none'} · {e.licence}</li>)}</ul>
          {preview.length > 20 && <p className="muted">…and {preview.length - 20} more (preview truncated, import is not).</p>}
          <button className="primary" onClick={() => onImport(preview)}>Import {preview.length}</button>
        </div>
      )}
    </main>
  );
}

function Editor({ entry, all, onClose, onSave, onDelete }:
  { entry: ModelEntry; all: ModelEntry[]; onClose: () => void; onSave: (e: ModelEntry) => void; onDelete: (id: string) => void }) {
  const [e, setE] = useState<ModelEntry>(entry);
  const set = (k: keyof ModelEntry, v: any) => setE(prev => ({ ...prev, [k]: v }));
  const field = (label: string, k: keyof ModelEntry, props: any = {}) => (
    <label>{label}<input value={(e as any)[k] ?? ''} onChange={ev => set(k, ev.target.value)} {...props} /></label>
  );
  const select = (label: string, k: keyof ModelEntry, options: string[]) => (
    <label>{label}<select value={(e as any)[k]} onChange={ev => set(k, ev.target.value)}>
      {options.map(o => <option key={o} value={o}>{o}</option>)}</select></label>
  );
  return (
    <div className="overlay" onClick={onClose}>
      <div className="editor flip-in" onClick={ev => ev.stopPropagation()}>
        <div className="row spread"><h2>{e.id ? `${e.id} — catalogue card` : 'New catalogue card'}</h2>
          <span className={`grade grade-${riskTier(e)}`}>{riskTier(e)} tier</span></div>
        <div className="form-grid">
          {field('Model name *', 'name')}{field('Provider', 'provider')}
          {field('Version (pin it)', 'version', { placeholder: 'e.g. v2.2.2' })}{field('Hugging Face ID', 'hfId')}
          {field('OpenRouter ID', 'providerModelId', { placeholder: 'e.g. openai/gpt-4o' })}
          {field('Deprecation / EOL date', 'deprecationDate', { type: 'date' })}
          {field('Owner', 'owner')}{field('Purpose / use case', 'purpose')}
          {select('Data sensitivity', 'dataSensitivity', ['public', 'internal', 'confidential', 'personal', 'sensitive'])}
          {select('Autonomy', 'autonomy', ['assistive', 'supervised', 'autonomous'])}
          {field('Human oversight', 'humanOversight', { placeholder: 'who checks outputs, how' })}
          {select('Approval status', 'approvalStatus', ['proposed', 'approved', 'conditional', 'rejected', 'retired'])}
          {field('Approver', 'approver')}{field('Licence', 'licence')}
          {select('Deployment', 'deployment', ['api', 'self-hosted', 'embedded', 'unknown'])}
          {field('Review date', 'reviewDate', { type: 'date' })}
          {field('Source URL', 'sourceUrl')}
        </div>
        {(e.pricePromptPer1M !== null || e.priceCompletionPer1M !== null || e.priceSource) &&
          <p className="muted">Live pricing: prompt {formatPricePer1M(e.pricePromptPer1M)}, completion {formatPricePer1M(e.priceCompletionPer1M)} · source {e.priceSource || 'unknown'} · checked {e.priceCheckedAt.slice(0, 10) || 'unknown'}{e.liveCheckedAt ? ` · last live check ${e.liveCheckedAt.slice(0, 10)}` : ''}. Use “Re-check live” on the card to refresh.</p>}
        {e.checkDiff.length > 0 && <p className="unverified">Changed since last check: {e.checkDiff.join('; ')} — saving this card acknowledges the change.</p>}
        <label>Notes<textarea rows={3} value={e.notes} onChange={ev => set('notes', ev.target.value)} /></label>
        <div className="row checks">
          <label className="check"><input type="checkbox" checked={!!e.sample}
            onChange={ev => set('sample', ev.target.checked || undefined)} /> Labelled SAMPLE card</label>
          {(e.approvalStatus === 'approved' || e.approvalStatus === 'conditional') &&
            <label className="check"><input type="checkbox" checked={e.approvalVerified !== false}
              onChange={ev => set('approvalVerified', ev.target.checked)} /> I verified this approval record</label>}
        </div>
        {(() => { const flags = lintModel(e, all.length ? all : [e]); return flags.length > 0 && (
          <div className="editor-lint"><strong>Governance warnings on this card</strong>
            <ul>{flags.map(f => <li key={f.rule}><span className={`sev sev-${f.severity}`}>{f.severity}</span> {f.message}</li>)}</ul>
          </div>); })()}
        {e.history.length > 0 && <><h3>History</h3>
          <ul className="history">{e.history.map((h, i) => <li key={i}>{h.at.slice(0, 10)} · {h.actor} · {h.action}</li>)}</ul></>}
        <div className="row spread">
          <div className="row">
            <button className="primary" disabled={!e.name.trim()} onClick={() => onSave(e)}>Save card</button>
            <button onClick={onClose}>Cancel</button>
          </div>
          {e.id && <button className="danger" onClick={() => { if (confirm('Delete this entry?')) onDelete(e.id); }}>Delete</button>}
        </div>
      </div>
    </div>
  );
}

const webNotified = new Set<string>();
async function scheduleAlerts(items: ModelEntry[]) {
  const due = items.filter(m => !m.sample && m.reviewDate && m.approvalStatus !== 'retired')
    .flatMap(m => [30, 14, 7, 1].map(days => ({ m, days,
      at: new Date(Date.parse(m.reviewDate + 'T09:00:00') - days * 86400000) })))
    .filter(x => x.at.getTime() > Date.now());
  try {
    const { LocalNotifications } = await import('@capacitor/local-notifications');
    const perm = await LocalNotifications.requestPermissions();
    if (perm.display !== 'granted') throw new Error('no permission');
    const pending = await LocalNotifications.getPending();
    const own = pending.notifications.filter(n => n.id >= 4000 && n.id < 5000);
    if (own.length) await LocalNotifications.cancel({ notifications: own });
    if (due.length) await LocalNotifications.schedule({ notifications: due.map((x, i) => ({
      id: 4000 + i, title: 'ModelDocket review due',
      body: `${x.m.name} review in ${x.days} day(s) (${x.m.reviewDate})`,
      schedule: { at: x.at } })) });
  } catch {
    // Web fallback: notify now about anything due within 7 days, while open.
    if ('Notification' in window) {
      if (Notification.permission === 'default') await Notification.requestPermission().catch(() => 'denied');
      if (Notification.permission === 'granted') {
        for (const m of items.filter(x => !x.sample)) {
          const d = m.reviewDate ? daysUntil(m.reviewDate) : null;
          const key = `${m.id}:${m.reviewDate}`;
          if (d !== null && d >= 0 && d <= 7 && !webNotified.has(key)) {
            webNotified.add(key);
            new Notification('ModelDocket review due', { body: `${m.name} review in ${d} day(s)` });
          }
        }
      }
    }
  }
}
