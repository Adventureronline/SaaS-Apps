import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Tracked, Status, Kind, Band, BAND_LABEL, bandFor, countdownText, daysUntil,
  parsePackageJson, parseRequirements, csvToImportRows, toCsv, ImportRow,
  eolSlugFor, matchCycle, sampleItems, mergeSamples, normalizeTracked,
  formatVersion, isStaleCheck, eolLabel, eolHintFor, uid, todayISO,
  parseLockfile, LockfileResult, diffImport, applyImport, applyEolCheck,
  clearSamplesForRealAction, serializeBackup, parseBackup, safeUrl, safeReplacement,
} from './lib';
import { fetchEol, probeSunsetHeaders, enrichAll, EnrichProgress, EolResult, ProbeResult } from './live';

const LS_ITEMS = 'versiondusk-items-v1';
const LS_SETTINGS = 'versiondusk-settings-v1';
type Screen = 'board' | 'ledger' | 'import' | 'probe' | 'vault';

const STATUS_LABEL: Record<Status, string> = { watching: 'Watching', migrating: 'Migrating', done: 'Done', ignored: 'Ignored' };
const KIND_LABEL: Record<Kind, string> = { api: 'API', runtime: 'Runtime', framework: 'Framework', sdk: 'SDK / library', other: 'Other' };

function loadItems(): Tracked[] {
  let stored: Tracked[] = [];
  try {
    const raw = localStorage.getItem(LS_ITEMS);
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) stored = parsed.map(normalizeTracked).filter((i): i is Tracked => i !== null);
    }
  } catch { /* corrupted storage: start clean rather than crash */ }
  if (stored.length === 0 && new URLSearchParams(location.search).has('demo')) return sampleItems();
  return stored;
}

const blankItem = (): Tracked => ({
  id: uid(), name: '', provider: '', kind: 'api', version: '', deprecatedDate: '',
  sunsetDate: '', replacement: '', sourceUrl: '', owner: '', status: 'watching',
  notes: '', checklist: [], history: [], lastChecked: '',
  createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
});

export default function App() {
  const [items, setItems] = useState<Tracked[]>(loadItems);
  const [screen, setScreen] = useState<Screen>('board');
  const [editing, setEditing] = useState<Tracked | null>(null);
  const [bandFilter, setBandFilter] = useState<Band | 'all'>('all');
  const [query, setQuery] = useState('');
  const [toast, setToast] = useState('');
  const [notify, setNotify] = useState<boolean>(() => {
    try { return JSON.parse(localStorage.getItem(LS_SETTINGS) ?? '{}').notify ?? false; } catch { return false; }
  });

  useEffect(() => { try { localStorage.setItem(LS_ITEMS, JSON.stringify(items)); } catch { /* storage full/blocked: keep working in-memory */ } }, [items]);
  useEffect(() => { try { localStorage.setItem(LS_SETTINGS, JSON.stringify({ notify })); } catch { /* ignore */ } }, [notify]);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(''), 4200); return () => clearTimeout(t); }, [toast]);

  const active = items.filter(i => !i.sample && i.status !== 'done' && i.status !== 'ignored');
  const sampleActive = items.filter(i => i.sample && i.status !== 'done' && i.status !== 'ignored');
  const [enriching, setEnriching] = useState<EnrichProgress | null>(null);
  const enrichStop = useRef(false);
  const counts = useMemo(() => {
    const c: Record<Band, number> = { sunset: 0, critical: 0, soon: 0, watch: 0, calm: 0, unknown: 0 };
    for (const i of active) c[bandFor(i)]++;
    return c;
  }, [items]);

  const sorted = useMemo(() => [...items].sort((a, b) => {
    const da = daysUntil(a.sunsetDate), db = daysUntil(b.sunsetDate);
    if (da === null && db === null) return a.name.localeCompare(b.name);
    if (da === null) return 1; if (db === null) return -1;
    return da - db;
  }), [items]);

  const visible = sorted.filter(i =>
    query.trim() === '' ||
    `${i.name} ${i.provider} ${i.version} ${i.owner} ${i.replacement} ${STATUS_LABEL[i.status]}`.toLowerCase().includes(query.trim().toLowerCase()));

  function save(item: Tracked, note: string) {
    const now = new Date().toISOString();
    const clean = { ...item, sourceUrl: safeUrl(item.sourceUrl), replacement: safeReplacement(item.replacement) };
    const next = { ...clean, updatedAt: now, history: [...item.history, { at: now, note }] };
    const isNew = !items.some(p => p.id === item.id);
    setItems(prev => {
      // First real add auto-clears SAMPLE records (adopting a sample keeps it).
      const base = isNew && !next.sample ? clearSamplesForRealAction(prev).items : prev;
      return base.some(p => p.id === item.id) ? base.map(p => p.id === item.id ? next : p) : [next, ...base];
    });
    setEditing(null);
    setToast(note);
    if (notify) void scheduleNotifications([next, ...items.filter(i => i.id !== item.id)]); // refresh reminders
  }

  function remove(id: string) {
    setItems(prev => prev.filter(i => i.id !== id));
    setEditing(null);
    setToast('Removed from the dusk ledger.');
  }

  function addImportRows(rows: ImportRow[], opts: { updateChanged: boolean; removeMissing: boolean }) {
    const result = applyImport(items, rows, opts);
    setItems(() => result.items);
    const parts = [
      result.added ? `${result.added} added` : '',
      result.updated ? `${result.updated} version-updated (sunset reset to unknown until live check)` : '',
      result.removed ? `${result.removed} removed (no longer in import)` : '',
      result.unchanged ? `${result.unchanged} unchanged` : '',
      result.samplesCleared ? `${result.samplesCleared} SAMPLE records cleared` : '',
    ].filter(Boolean);
    setToast(parts.length ? `Import applied: ${parts.join(' · ')}.` : 'Nothing changed — this import matches your ledger.');
    setScreen('board');
  }

  async function enrichEverything() {
    if (enriching) return;
    enrichStop.current = false;
    setEnriching({ done: 0, total: 0, current: '' });
    const summary = await enrichAll(items, {
      onProgress: setEnriching,
      shouldStop: () => enrichStop.current,
    });
    // A real bulk live check auto-clears SAMPLE records.
    const purged = clearSamplesForRealAction(summary.items);
    setItems(() => purged.items);
    setEnriching(null);
    const parts = [
      summary.dated ? `${summary.dated} dated` : '',
      summary.unpublished ? `${summary.unpublished} checked, EOL not published (unknown)` : '',
      summary.alreadyEol ? `${summary.alreadyEol} already end-of-life (no exact date)` : '',
      summary.noCycle ? `${summary.noCycle} no matching cycle (unknown)` : '',
      summary.noSource ? `${summary.noSource} no live EOL source` : '',
      summary.failed ? `${summary.failed} fetch failed (unknown, not safe)` : '',
      purged.cleared ? `${purged.cleared} SAMPLE cleared` : '',
      summary.stopped ? 'stopped early' : '',
    ].filter(Boolean);
    setToast(`Live check all: ${parts.length ? parts.join(' · ') : 'nothing to check'}. Source: endoflife.date, checked ${todayISO()}.`);
  }

  async function enrich(item: Tracked) {
    const slug = eolSlugFor(item.name);
    if (!slug) { setToast(eolHintFor(item.name) ?? `No known endoflife.date product for “${item.name}”. Add the sunset date manually with a source link — it stays unknown until then.`); return; }
    try {
      const res = await fetchEol(slug);
      const { item: next, outcome, cycle, eol } = applyEolCheck(item, res.cycles, res.sourceUrl, res.checkedAt);
      setItems(prev => {
        // First real live check auto-clears SAMPLE records (the checked
        // record itself is kept and adopted if it was a sample).
        const base = clearSamplesForRealAction(prev, item.id).items;
        return base.map(p => p.id === item.id ? { ...next, sample: false } : p);
      });
      setToast(outcome === 'dated'
        ? `${item.name} ${formatVersion(item.version)}: EOL ${eol} (${countdownText(next)}), source endoflife.date, checked ${res.checkedAt.slice(0, 10)}.`
        : outcome === 'already-eol'
          ? `${item.name}: cycle ${cycle?.cycle} is already end-of-life (exact date not published) — checked live ${res.checkedAt.slice(0, 10)}.`
          : outcome === 'unpublished'
            ? `${item.name}: cycle ${cycle?.cycle} checked live — EOL not published, so the date stays unknown${item.sunsetDate ? '; your existing date was kept' : ''}.`
            : `${item.name}: no endoflife.date cycle matches version “${item.version || '—'}” — unknown, no date guessed. Check the version or add a vendor source date.`);
    } catch (e) {
      setToast(`${e instanceof Error ? e.message : 'Live EOL check failed.'} The date stays unknown — a failed check never means safe.`);
    }
  }

  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden>◐</span>
          <div>
            <h1>VersionDusk</h1>
            <p>Know before it breaks.</p>
          </div>
        </div>
        <nav className="topnav" aria-label="Primary">
          {(['board', 'ledger', 'import', 'probe', 'vault'] as Screen[]).map(s => (
            <button key={s} className={screen === s ? 'nav on' : 'nav'} onClick={() => setScreen(s)}>
              {{ board: 'Dusk Board', ledger: 'Ledger', import: 'Import', probe: 'Probe', vault: 'Vault' }[s]}
            </button>
          ))}
        </nav>
        <button className="btn amber" onClick={() => setEditing(blankItem())}>+ Track</button>
      </header>

      <main>
        {screen === 'board' && (
          <Board items={active} samples={sampleActive} total={items.filter(i => !i.sample).length} counts={counts}
            sorted={sorted.filter(i => !i.sample)} enriching={enriching}
            onEnrichAll={enrichEverything} onStopEnrich={() => { enrichStop.current = true; }}
            bandFilter={bandFilter}
            setBandFilter={setBandFilter} onEdit={setEditing} onImport={() => setScreen('import')}
            onTrack={() => setEditing(blankItem())} onLedger={() => setScreen('ledger')}
            onSamples={() => {
              const merged = mergeSamples(items, sampleItems());
              setItems(() => merged.items);
              setToast(merged.added ? `${merged.added} labelled samples added — illustrative dates, clear them in Vault.` : 'Samples are already on the board — no duplicates added.');
            }}
            onClearSamples={() => { setItems(prev => prev.filter(i => !i.sample)); setToast('Sample records cleared. Your own records were kept.'); }}
            onEnrich={enrich} />
        )}
        {screen === 'ledger' && (
          <section className="panel">
            <div className="panel-head">
              <h2>Dependency ledger</h2>
              <span className="muted small">{items.filter(i => !i.sample).length} real · {items.filter(i => i.sample).length} SAMPLE (not counted in totals)</span>
              <button className="btn small" disabled={Boolean(enriching) || active.length === 0} onClick={enrichEverything}>
                {enriching ? `Checking ${enriching.done}/${enriching.total}…` : 'Check all live'}</button>
              <input className="search" placeholder="Search name, provider, version, owner…" value={query} onChange={e => setQuery(e.target.value)} />
            </div>
            {items.length === 0
              ? <div className="empty"><h3>Your ledger is empty</h3><p className="muted">Import a package.json / requirements.txt, or track one API or runtime by hand. Nothing leaves this device.</p>
                  <div className="card-actions"><button className="btn amber small" onClick={() => setScreen('import')}>Import dependencies</button>
                  <button className="btn small ghost" onClick={() => setEditing(blankItem())}>Track manually</button></div></div>
              : visible.length === 0 && <div className="empty"><h3>No matches for “{query}”</h3>
                  <p className="muted">{items.length} record{items.length === 1 ? '' : 's'} tracked — try a name, provider, version, owner or replacement.</p>
                  <button className="btn small ghost" onClick={() => setQuery('')}>Clear search</button></div>}
            <div className="rows">
              {visible.map(i => <ItemRow key={i.id} item={i} onEdit={() => setEditing(i)} onEnrich={() => enrich(i)} />)}
            </div>
          </section>
        )}
        {screen === 'import' && <ImportScreen onAdd={addImportRows} existing={items} />}
        {screen === 'probe' && <ProbeScreen items={items.filter(i => !i.sample)}
          onLiveCheck={() => setItems(prev => clearSamplesForRealAction(prev).items)}
          onSaveProbe={(item, patch, note) => save({ ...item, ...patch }, note)} />}
        {screen === 'vault' && (
          <Vault items={items} setItems={setItems} notify={notify} setNotify={setNotify} toast={setToast} />
        )}
      </main>

      <nav className="tabbar" aria-label="Mobile">
        {(['board', 'ledger', 'import', 'probe', 'vault'] as Screen[]).map(s => (
          <button key={s} className={screen === s ? 'tab on' : 'tab'} onClick={() => setScreen(s)}>
            <span aria-hidden>{{ board: '◐', ledger: '☰', import: '⇥', probe: '◎', vault: '⬢' }[s]}</span>
            {{ board: 'Board', ledger: 'Ledger', import: 'Import', probe: 'Probe', vault: 'Vault' }[s]}
          </button>
        ))}
      </nav>

      {editing && (
        <Editor item={editing} onClose={() => setEditing(null)}
          onSave={it => save(it, items.some(p => p.id === it.id) ? `Saved ${it.name}.` : `Now tracking ${it.name}.`)}
          onDelete={items.some(p => p.id === editing.id) ? () => remove(editing.id) : undefined} />
      )}
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}

function Board({ items, samples, total, counts, sorted, enriching, onEnrichAll, onStopEnrich, bandFilter, setBandFilter, onEdit, onImport, onTrack, onLedger, onSamples, onClearSamples, onEnrich }: {
  items: Tracked[]; samples: Tracked[]; total: number; counts: Record<Band, number>; sorted: Tracked[];
  enriching: EnrichProgress | null; onEnrichAll: () => void; onStopEnrich: () => void;
  bandFilter: Band | 'all'; setBandFilter: (b: Band | 'all') => void;
  onEdit: (i: Tracked) => void; onImport: () => void; onTrack: () => void; onLedger: () => void;
  onSamples: () => void; onClearSamples: () => void; onEnrich: (i: Tracked) => void;
}) {
  if (total === 0 && samples.length === 0) {
    return (
      <section className="hero">
        <div className="hero-sun" aria-hidden />
        <p className="eyebrow">API deprecation &amp; version sunset tracker</p>
        <h2>What will break, when — and what to do about it.</h2>
        <p>Every API, runtime and library version you depend on eventually gets retired.
          VersionDusk puts those deadlines on one board, checks official lifecycle data live,
          and tracks your migration before production finds out the hard way.</p>
        <ol className="steps">
          <li><strong>1 · Import</strong><span>Paste package.json or requirements.txt — parsed on this device.</span></li>
          <li><strong>2 · Check live</strong><span>Real endoflife.date deadlines + Deprecation/Sunset header probes.</span></li>
          <li><strong>3 · Migrate</strong><span>Replacement, owner, checklist and 90/30/14/7-day alerts.</span></li>
        </ol>
        <div className="hero-actions">
          <button className="btn amber big" onClick={onImport}>Import project files</button>
          <button className="btn ghost big" onClick={onSamples}>See labelled samples</button>
          <button className="btn ghost big" onClick={onTrack}>Track one manually</button>
        </div>
        <p className="muted small">Local-first, no account, no cloud. Honest limit: unknown dates stay unknown —
          VersionDusk never invents a deadline, and a blocked header probe never proves an API is safe.</p>
      </section>
    );
  }
  if (items.length === 0 && total > 0) {
    return (
      <section className="hero compact">
        <div className="hero-sun small-sun" aria-hidden />
        <h2>A calm sky. 🌙</h2>
        <p>All {total} tracked record{total === 1 ? ' is' : 's are'} done or ignored — nothing active is heading for sunset.
          They are still in your ledger if you need the history.</p>
        <div className="hero-actions">
          <button className="btn amber big" onClick={onLedger}>Open ledger</button>
          <button className="btn ghost big" onClick={onImport}>Import more</button>
        </div>
      </section>
    );
  }
  const shown = sorted.filter(i => i.status !== 'done' && i.status !== 'ignored' && (bandFilter === 'all' || bandFor(i) === bandFilter));
  const dated = items.filter(i => daysUntil(i.sunsetDate) !== null)
    .sort((a, b) => (daysUntil(a.sunsetDate) ?? 0) - (daysUntil(b.sunsetDate) ?? 0));
  const next = dated.find(i => (daysUntil(i.sunsetDate) ?? -1) >= 0);
  const overdue = counts.sunset;
  const sampleCount = samples.length;
  return (
    <>
      {total === 0 && (
        <div className="sample-banner" role="note"><span><strong>No real dependencies yet.</strong> The SAMPLE records below are a preview only — excluded from every total, timeline and alert. Import a lockfile or track one manually and they clear automatically.</span></div>
      )}
      {total > 0 && (<>
      <section className="summary" aria-label="Sunset summary">
        <div className="sum-card"><span className="sum-num">{items.length}</span><span>active dependencies</span></div>
        <div className={`sum-card${overdue ? ' alert' : ''}`}><span className="sum-num">{overdue + counts.critical}</span><span>sunset or ≤30 days</span></div>
        <div className="sum-card"><span className="sum-num">{counts.unknown}</span><span>no date yet — enrich</span></div>
        <div className="sum-card wide"><span className="sum-next">{next ? `${next.name} · ${countdownText(next)}` : 'No future sunset dated'}</span>
          <span>{next ? `next deadline ${next.sunsetDate}${next.replacement ? ` → ${next.replacement}` : ''}` : 'run a live EOL check to date the unknowns'}</span></div>
      </section>
      {sampleCount > 0 && (
        <div className="sample-banner" role="note">
          <span><strong>{sampleCount} SAMPLE record{sampleCount === 1 ? '' : 's'}</strong> with illustrative dates relative to today — not official deadlines. Import your real stack, then clear them.</span>
          <button className="btn small ghost" onClick={onClearSamples}>Clear samples</button>
        </div>
      )}
      <section className="panel timeline-panel">
        <div className="panel-head">
          <h2>Sunset timeline</h2>
          <span className="muted small">Today {todayISO()} · each sun = one dependency, plotted by sunset date</span>
          {enriching
            ? <span className="enrich-progress" role="status">Checking live {enriching.done}/{enriching.total}{enriching.current ? ` · ${enriching.current}` : ''} (endoflife.date, one product at a time)
                <button className="btn small ghost" onClick={onStopEnrich}>Stop</button></span>
            : <button className="btn small" disabled={items.length === 0} onClick={onEnrichAll}>Check all live ({items.length})</button>}
        </div>
        {enriching && enriching.total > 0 && (
          <div className="progress" aria-label={`Live check progress ${enriching.done} of ${enriching.total}`}>
            <div className="progress-track"><div className="progress-fill" style={{ width: `${Math.round(enriching.done / enriching.total * 100)}%` }} /></div>
            <span className="muted small">{enriching.done}/{enriching.total}</span>
          </div>
        )}
        <SunsetTimeline items={items} onEdit={onEdit} />
        <div className="bandchips" role="group" aria-label="Filter by urgency">
          <button aria-pressed={bandFilter === 'all'} className={bandFilter === 'all' ? 'chip on' : 'chip'} onClick={() => setBandFilter('all')}>All · {items.length}</button>
          {(Object.keys(BAND_LABEL) as Band[]).map(b => (
            <button key={b} aria-pressed={bandFilter === b} className={`chip band-${b}${bandFilter === b ? ' on' : ''}`} onClick={() => setBandFilter(bandFilter === b ? 'all' : b)}>
              {BAND_LABEL[b]} · {counts[b]}
            </button>
          ))}
        </div>
      </section>
      </>)}
      <section className="cards">
        {shown.map(i => {
          const doneSteps = i.checklist.filter(c => c.done).length;
          return (
          <article key={i.id} className={`card band-edge-${bandFor(i)}`}>
            <div className="card-top">
              <div>
                <h3>{i.name}{i.sample && <span className="sample-tag">SAMPLE</span>}</h3>
                <p className="muted small">{KIND_LABEL[i.kind]}{i.provider ? ` · ${i.provider}` : ''}{i.version ? ` · ${formatVersion(i.version)}` : ''}</p>
              </div>
              <span className={`pill band-${bandFor(i)}`}>{countdownText(i)}</span>
            </div>
            <dl className="facts">
              <div><dt>Sunset</dt><dd>{i.sunsetDate || 'unknown — run live check'}</dd></div>
              {i.deprecatedDate && <div><dt>Deprecated</dt><dd>{i.deprecatedDate}</dd></div>}
              {i.replacement && <div><dt>Move to</dt><dd>{i.replacement}</dd></div>}
              <div><dt>Status</dt><dd>{STATUS_LABEL[i.status]}{i.owner ? ` · ${i.owner}` : ''}</dd></div>
              {i.lastChecked && <div><dt>Last checked</dt><dd>{i.lastChecked.slice(0, 10)}{i.sourceUrl ? ` · source ${safeUrl(i.sourceUrl).replace(/^https?:\/\//, '').split('/')[0]}` : ''}{isStaleCheck(i.lastChecked) ? ' · stale, re-check' : ''}</dd></div>}
            </dl>
            {i.checklist.length > 0 && (
              <div className="progress" aria-label={`Migration ${doneSteps} of ${i.checklist.length} steps done`}>
                <div className="progress-track"><div className="progress-fill" style={{ width: `${Math.round(doneSteps / i.checklist.length * 100)}%` }} /></div>
                <span className="muted small">Migration {doneSteps}/{i.checklist.length}</span>
              </div>
            )}
            {i.notes && <p className="card-notes">{i.notes}</p>}
            <div className="card-actions">
              <button className="btn small" onClick={() => onEdit(i)}>Open</button>
              {eolSlugFor(i.name)
                ? <button className="btn small ghost" onClick={() => onEnrich(i)}>Live EOL check</button>
                : <button className="btn small ghost" onClick={() => onEnrich(i)} title="endoflife.date does not track this product">No live EOL source</button>}
              {safeUrl(i.sourceUrl) && <a className="btn small ghost" href={safeUrl(i.sourceUrl)} target="_blank" rel="noreferrer">Source ↗</a>}
            </div>
          </article>
          );
        })}
        {shown.length === 0 && total > 0 && <p className="muted">Nothing in this band. A calm sky — pick “All” to see everything.</p>}
      </section>
      {samples.length > 0 && (
        <section aria-label="Sample records">
          <h2 className="sample-heading">SAMPLE preview — not counted</h2>
          <div className="cards">
            {samples.map(i => (
              <article key={i.id} className="card sample-card">
                <div className="card-top"><div>
                  <h3>{i.name}<span className="sample-tag">SAMPLE</span></h3>
                  <p className="muted small">{KIND_LABEL[i.kind]}{i.provider ? ` · ${i.provider}` : ''}{i.version ? ` · ${formatVersion(i.version)}` : ''}</p>
                </div><span className={`pill band-${bandFor(i)}`}>{countdownText(i)}</span></div>
                <p className="card-notes">{i.notes}</p>
                <div className="card-actions">
                  <button className="btn small" onClick={() => onEdit(i)}>Open</button>
                  <button className="btn small ghost" onClick={() => onEnrich(i)}>Live EOL check (adopts it)</button>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}
    </>
  );
}

function SunsetTimeline({ items, onEdit }: { items: Tracked[]; onEdit: (i: Tracked) => void }) {
  const W = 960, H = 205, PAD = 52;
  const dated = items.map(i => ({ i, d: daysUntil(i.sunsetDate) })).filter(x => x.d !== null) as { i: Tracked; d: number }[];
  dated.sort((a, b) => a.d - b.d);
  // sqrt scale: -60d .. +730d across the arc, so near deadlines get room.
  const tOf = (d: number) => Math.min(1, Math.max(0, Math.sqrt(Math.max(0, d + 60) / 790)));
  const x = (d: number) => PAD + tOf(d) * (W - PAD * 2);
  // Exact point on the quadratic arc M PAD,158 Q W/2,-52 W-PAD,158.
  const y = (d: number) => { const t = tOf(d); return (1 - t) * (1 - t) * 158 + 2 * t * (1 - t) * -52 + t * t * 158; };
  const ticks = [-30, 0, 30, 90, 365, 730];
  // Greedy label lanes so neighbouring suns never print over each other.
  const laneEnd: number[] = [];
  const placed = dated.map(({ i, d }) => {
    const cx = x(d);
    const half = Math.min(86, 24 + i.name.length * 4.2);
    let lane = laneEnd.findIndex(end => cx - half > end + 6);
    if (lane === -1) { lane = laneEnd.length; laneEnd.push(0); }
    laneEnd[lane] = cx + half;
    return { i, d, cx, cy: y(d), lane: Math.min(lane, 3) };
  });
  return (
    <svg className="timeline" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Sunset timeline: dependencies plotted by sunset date">
      <defs>
        <linearGradient id="dusk" x1="0" x2="1">
          <stop offset="0" stopColor="#e2703a" /><stop offset=".45" stopColor="#b8567f" /><stop offset="1" stopColor="#4a3a9e" />
        </linearGradient>
      </defs>
      {[[90, 34], [210, 18], [430, 26], [640, 14], [820, 38], [905, 20], [330, 52], [740, 58]].map(([sx, sy], k) => (
        <circle key={k} cx={sx} cy={sy} r={k % 3 === 0 ? 2 : 1.3} className="star" />
      ))}
      <path d={`M ${PAD} 158 Q ${W / 2} -52 ${W - PAD} 158`} fill="none" stroke="url(#dusk)" strokeWidth="3" strokeLinecap="round" opacity=".9" />
      <line x1={PAD - 16} y1="158" x2={W - PAD + 16} y2="158" stroke="#3d3478" strokeWidth="1.5" />
      {ticks.map(d => (
        <g key={d}>
          <line x1={x(d)} y1="154" x2={x(d)} y2="162" stroke="#8f7fe8" strokeWidth="1.5" />
          <text x={x(d)} y="182" textAnchor="middle" className="tick">{d === 0 ? 'today' : d < 0 ? `${d}d` : d >= 365 ? `${d / 365}y` : `${d}d`}</text>
        </g>
      ))}
      {placed.map(({ i, d, cx, cy, lane }) => (
        <g key={i.id} className="tl-dot" tabIndex={0} role="button" aria-label={`${i.name}, ${countdownText(i)}`}
          onClick={() => onEdit(i)} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onEdit(i); } }}>
          <title>{i.name} {formatVersion(i.version)} — sunset {i.sunsetDate} ({countdownText(i)}){d < -60 ? ' · plotted at left edge' : d > 730 ? ' · plotted at right edge' : ''}</title>
          <line x1={cx} y1={cy - 10} x2={cx} y2={Math.max(24, cy - 26 - lane * 19)} stroke="#554a9e" strokeWidth="1" strokeDasharray="2 3" />
          <circle cx={cx} cy={cy} r="9" className={`dot band-fill-${bandFor(i)}`} />
          <text x={Math.min(W - 70, Math.max(70, cx))} y={Math.max(16, cy - 32 - lane * 19)} textAnchor="middle" className="tl-label">
            {i.name.slice(0, 20)}
          </text>
        </g>
      ))}
      {dated.length === 0 && <text x={W / 2} y="96" textAnchor="middle" className="tick">No sunset dates yet — run a live EOL check or add a source date.</text>}
    </svg>
  );
}

function ItemRow({ item, onEdit, onEnrich }: { item: Tracked; onEdit: () => void; onEnrich: () => void }) {
  const done = item.checklist.filter(c => c.done).length;
  return (
    <div className="row">
      <span className={`dot band-fill-${bandFor(item)}`} aria-hidden />
      <div className="row-main">
        <strong>{item.name}{item.sample && <span className="sample-tag">SAMPLE</span>}</strong>
        <span className="muted small">{KIND_LABEL[item.kind]}{item.version ? ` · ${formatVersion(item.version)}` : ''} · {STATUS_LABEL[item.status]}
          {item.checklist.length > 0 && ` · migration ${done}/${item.checklist.length}`}
          {item.lastChecked && ` · checked ${item.lastChecked.slice(0, 10)}`}</span>
      </div>
      <span className={`pill band-${bandFor(item)}`}>{item.sunsetDate ? `${item.sunsetDate} · ${countdownText(item)}` : 'no date'}</span>
      <button className="btn small ghost" onClick={onEnrich}>{eolSlugFor(item.name) ? 'EOL' : 'No EOL source'}</button>
      <button className="btn small" onClick={onEdit}>Open</button>
    </div>
  );
}

function ImportScreen({ onAdd, existing }: {
  onAdd: (rows: ImportRow[], opts: { updateChanged: boolean; removeMissing: boolean }) => void;
  existing: Tracked[];
}) {
  const [mode, setMode] = useState<'lockfile' | 'package' | 'requirements' | 'csv'>('lockfile');
  const [text, setText] = useState('');
  const [filename, setFilename] = useState('');
  const [rows, setRows] = useState<ImportRow[] | null>(null);
  const [lockInfo, setLockInfo] = useState<LockfileResult | null>(null);
  const [error, setError] = useState('');
  const [updateChanged, setUpdateChanged] = useState(true);
  const [removeMissing, setRemoveMissing] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const diff = rows ? diffImport(existing, rows) : null;

  function preview() {
    setError(''); setLockInfo(null);
    if (!text.trim()) { setError('Paste or open a file first — a lockfile, package.json, requirements.txt, or CSV.'); setRows(null); return; }
    try {
      if (mode === 'lockfile') {
        const result = parseLockfile(text, filename);
        if (!result.rows.length) { setError(`Recognised ${result.format}, but no readable dependencies (${result.skipped} malformed entries skipped).`); setRows(null); return; }
        setLockInfo(result); setRows(result.rows); return;
      }
      const parsed = mode === 'package' ? parsePackageJson(text)
        : mode === 'requirements' ? parseRequirements(text) : csvToImportRows(text);
      if (!parsed.length) { setError('No dependencies found in that input. Check the format and try again.'); setRows(null); return; }
      setRows(parsed);
    } catch (e) {
      setError(mode === 'package'
        ? 'That is not a valid package.json object. Paste the full file contents, starting with {.'
        : e instanceof Error ? e.message : 'Could not parse that input. Check the format and try again.');
      setRows(null);
    }
  }

  const reset = () => { setRows(null); setLockInfo(null); setRemoveMissing(false); };
  return (
    <section className="panel">
      <h2>Import dependencies</h2>
      <p className="muted">Real input, parsed on this device. Lockfiles give exact installed versions:
        <strong> package-lock.json, yarn.lock, go.mod, Cargo.lock, composer.lock</strong> (auto-detected).
        Preview shows the re-import diff first — nothing changes until you confirm, and a real import clears SAMPLE records.
        Unknown sunset dates stay unknown until a live check or a source you trust fills them.</p>
      <div className="bandchips">
        {([['lockfile', 'Lockfile'], ['package', 'package.json'], ['requirements', 'requirements.txt'], ['csv', 'CSV']] as const).map(([m, label]) => (
          <button key={m} className={mode === m ? 'chip on' : 'chip'} onClick={() => { setMode(m); reset(); }}>{label}</button>
        ))}
        <button className="chip" onClick={() => fileRef.current?.click()}>Open file…</button>
        <input ref={fileRef} type="file" accept=".json,.txt,.csv,.lock,.mod" hidden onChange={async e => {
          const f = e.target.files?.[0]; if (!f) return;
          setText(await f.text()); setFilename(f.name); reset();
          const n = f.name.toLowerCase();
          if (/(package-lock\.json|yarn\.lock|go\.mod|cargo\.lock|composer\.lock)$/.test(n)) setMode('lockfile');
          else if (n.endsWith('.csv')) setMode('csv');
          else if (n.includes('requirements')) setMode('requirements');
          else setMode('package');
        }} />
        {filename && <span className="muted small">{filename}</span>}
      </div>
      <textarea className="paste" rows={9} value={text} onChange={e => { setText(e.target.value); reset(); }}
        placeholder={mode === 'lockfile' ? 'Paste package-lock.json / yarn.lock / go.mod / Cargo.lock / composer.lock here…'
          : mode === 'package' ? 'Paste package.json here…' : mode === 'requirements' ? 'django==4.2.7\nrequests>=2.31\n…' : 'name,provider,kind,version,sunsetDate,replacement,sourceUrl,owner,status,notes'} />
      {error && <p className="error">{error}</p>}
      <div className="card-actions">
        <button className="btn amber" onClick={preview}>Preview diff</button>
        {rows && diff && <button className="btn" onClick={() => onAdd(rows, { updateChanged, removeMissing })}>
          Apply: {diff.added.length} new{updateChanged && diff.changed.length ? `, ${diff.changed.length} version-updated` : ''}
          {removeMissing && diff.removed.length ? `, ${diff.removed.length} removed` : ''} ({diff.unchanged.length} unchanged)
        </button>}
      </div>
      {rows && diff && (
        <>
          <p className="muted small">
            {lockInfo ? `${lockInfo.format}: ${rows.length} dependencies${lockInfo.duplicates ? `, ${lockInfo.duplicates} exact duplicates removed` : ''}${lockInfo.skipped ? `, ${lockInfo.skipped} malformed entries skipped` : ''}. ` : `${rows.length} rows. `}
            Diff vs your ledger: <strong>{diff.added.length} new · {diff.changed.length} version-changed · {diff.removed.length} no longer present · {diff.unchanged.length} unchanged</strong>
            {existing.some(i => i.sample) ? ' · SAMPLE records will be cleared' : ''}
          </p>
          {diff.changed.length > 0 && (
            <label className="switch"><input type="checkbox" checked={updateChanged} onChange={e => setUpdateChanged(e.target.checked)} />
              Update changed versions in place (checklist/owner kept; old sunset date resets to unknown until a live check)</label>
          )}
          {diff.removed.length > 0 && (
            <label className="switch"><input type="checkbox" checked={removeMissing} onChange={e => setRemoveMissing(e.target.checked)} />
              Also remove the {diff.removed.length} previously-imported dependencies no longer in this file</label>
          )}
          <div className="rows preview-rows">
            {diff.changed.slice(0, 40).map(c => (
              <div className="row" key={`c-${c.item.id}`}><div className="row-main">
                <strong>{c.row.name}</strong>
                <span className="muted small">{c.direction}: {formatVersion(c.item.version) || 'unpinned'} → {formatVersion(c.row.version) || 'unpinned'}</span></div>
                <span className="pill band-watch">{c.direction}</span></div>
            ))}
            {diff.removed.slice(0, 40).map(i => (
              <div className="row" key={`r-${i.id}`}><div className="row-main">
                <strong>{i.name}</strong>
                <span className="muted small">{formatVersion(i.version)} · was imported from {i.origin ?? 'this file'}, absent now{removeMissing ? ' · will be removed' : ' · kept unless you opt in above'}</span></div>
                <span className="pill band-sunset">removed</span></div>
            ))}
            {diff.added.slice(0, 60).map((r, idx) => (
              <div className="row" key={`a-${idx}`}><div className="row-main"><strong>{r.name}</strong>
                <span className="muted small">{KIND_LABEL[r.kind]}{r.version ? ` · ${formatVersion(r.version)}` : ' · version not pinned'}{r.sunsetDate ? ` · sunset ${r.sunsetDate}` : ' · sunset unknown'}{eolSlugFor(r.name) ? ' · live EOL available' : ' · no live EOL source'}</span></div>
                <span className="pill band-calm">new</span></div>
            ))}
            {diff.added.length > 60 && <p className="muted small">…and {diff.added.length - 60} more new.</p>}
            {diff.unchanged.length > 0 && <p className="muted small">{diff.unchanged.length} already tracked at the same version — re-importing never duplicates them.</p>}
          </div>
        </>
      )}
    </section>
  );
}

function ProbeScreen({ items, onSaveProbe, onLiveCheck }: {
  items: Tracked[];
  onSaveProbe: (item: Tracked, patch: Partial<Tracked>, note: string) => void;
  onLiveCheck: () => void;
}) {
  const [product, setProduct] = useState('nodejs');
  const [version, setVersion] = useState('22');
  const [eol, setEol] = useState<EolResult | null>(null);
  const [url, setUrl] = useState('');
  const [probe, setProbe] = useState<ProbeResult | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [attachId, setAttachId] = useState('');

  async function runEol() {
    setBusy('eol'); setError('');
    try { setEol(await fetchEol(product)); onLiveCheck(); }
    catch (e) { setError(e instanceof Error ? e.message : 'EOL lookup failed.'); setEol(null); }
    setBusy('');
  }
  async function runProbe() {
    setBusy('probe'); setError('');
    try { setProbe(await probeSunsetHeaders(url)); onLiveCheck(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Probe failed.'); setProbe(null); }
    setBusy('');
  }

  const cycle = eol ? matchCycle(eol.cycles, version) : null;
  return (
    <div className="probe-grid">
      <section className="panel">
        <h2>Live EOL lookup</h2>
        <p className="muted">Official lifecycle data from <strong>endoflife.date</strong> (public API, no key).
          Dates are shown exactly as published — if a cycle has no EOL date, we say so.</p>
        <div className="form-grid">
          <label>Product slug<input value={product} onChange={e => setProduct(e.target.value)} placeholder="nodejs, python, react…" /></label>
          <label>Your version<input value={version} onChange={e => setVersion(e.target.value)} placeholder="20" /></label>
        </div>
        <button className="btn amber" disabled={busy === 'eol'} onClick={runEol}>{busy === 'eol' ? 'Checking…' : 'Check live'}</button>
        {eol && (
          <div className="result">
            <p className="small muted">Checked {eol.checkedAt.slice(0, 19).replace('T', ' ')} UTC · source <a href={eol.sourceUrl} target="_blank" rel="noreferrer">{eol.sourceUrl}</a></p>
            {cycle ? (
              <p><strong>{eol.product} {cycle.cycle}</strong> — released {cycle.releaseDate ?? 'not published'}, latest {cycle.latest ?? 'not published'},
                EOL <strong>{eolLabel(cycle)}</strong>
                {typeof cycle.eol === 'string' && ` (${countdownText({ sunsetDate: cycle.eol })})`}.</p>
            ) : <p>No cycle matches version “{version}”. Cycles available: {eol.cycles.map(c => c.cycle).join(', ')}.</p>}
            <div className="rows">
              {eol.cycles.slice(0, 10).map(c => (
                <div className={`row${cycle && String(c.cycle) === String(cycle.cycle) ? ' matched' : ''}`} key={c.cycle}><div className="row-main">
                  <strong>{c.cycle}{cycle && String(c.cycle) === String(cycle.cycle) ? ' · your version' : ''}</strong>
                  <span className="muted small">latest {c.latest ?? '—'} · EOL {eolLabel(c)}</span></div></div>
              ))}
            </div>
          </div>
        )}
      </section>

      <section className="panel">
        <h2>Deprecation header probe</h2>
        <p className="muted">Fetches a real API URL and reads its <code>Deprecation</code> (RFC 9745) /
          <code> Sunset</code> (RFC 8594) / <code>Link</code> headers. Browsers only see headers the server
          exposes via CORS — a blocked or empty result is reported honestly, never guessed.</p>
        <div className="form-grid">
          <label>API URL<input value={url} onChange={e => setUrl(e.target.value)} placeholder="https://api.example.com/v1/things" /></label>
        </div>
        <button className="btn amber" disabled={busy === 'probe' || !url.trim()} onClick={runProbe}>{busy === 'probe' ? 'Probing…' : 'Probe headers'}</button>
        {probe && (
          <div className="result">
            <p className="small muted">{probe.url} · HTTP {probe.status ?? '—'} · checked {probe.checkedAt.slice(0, 19).replace('T', ' ')} UTC</p>
            <dl className="facts">
              <div><dt>Deprecation</dt><dd>{probe.headers.deprecation === 'true' ? 'yes — deprecated, no date given' : probe.headers.deprecation ?? 'not visible'}</dd></div>
              <div><dt>Sunset</dt><dd>{probe.headers.sunset ?? 'not visible'}</dd></div>
              {probe.headers.links.map((l, i) => <div key={i}><dt>Link · {l.rel}</dt><dd>{l.url}</dd></div>)}
            </dl>
            <p className="small">{probe.note}</p>
            {(probe.headers.sunset || probe.headers.deprecation) && items.length > 0 && (
              <div className="attach">
                <select value={attachId} onChange={e => setAttachId(e.target.value)}>
                  <option value="">Save against a tracked dependency…</option>
                  {items.map(i => <option key={i.id} value={i.id}>{i.name} {formatVersion(i.version)}</option>)}
                </select>
                <button className="btn small" disabled={!attachId} onClick={() => {
                  const item = items.find(i => i.id === attachId); if (!item) return;
                  onSaveProbe(item, {
                    sunsetDate: /^\d{4}-\d{2}-\d{2}$/.test(probe.headers.sunset ?? '') ? probe.headers.sunset! : item.sunsetDate,
                    deprecatedDate: /^\d{4}-\d{2}-\d{2}$/.test(probe.headers.deprecation ?? '') ? probe.headers.deprecation! : item.deprecatedDate,
                    sourceUrl: item.sourceUrl || probe.headers.links.find(l => /deprecat/i.test(l.rel))?.url || probe.url,
                    replacement: item.replacement || probe.headers.links.find(l => /successor/i.test(l.rel))?.url || '',
                    lastChecked: probe.checkedAt,
                  }, `Header probe saved for ${item.name} (sunset ${probe.headers.sunset ?? '—'}).`);
                }}>Save evidence</button>
              </div>
            )}
          </div>
        )}
        {error && <p className="error">{error}</p>}
      </section>
    </div>
  );
}

function Vault({ items, setItems, notify, setNotify, toast }: {
  items: Tracked[]; setItems: (fn: (p: Tracked[]) => Tracked[]) => void;
  notify: boolean; setNotify: (b: boolean) => void; toast: (s: string) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  function download(name: string, content: string, type: string) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([content], { type }));
    a.download = name; a.click();
    URL.revokeObjectURL(a.href);
  }
  return (
    <section className="panel">
      <h2>Vault — data, alerts, privacy</h2>
      <p className="muted">Local-first: your ledger lives only on this device (browser/app storage).
        No account, no cloud sync, no analytics. Live checks go directly to endoflife.date or the API URL you probe.</p>
      <div className="vault-grid">
        <div className="vault-card">
          <h3>Backup & export</h3>
          <p className="muted small">Exports label SAMPLE records (sample column/flag) and strip unsafe links and embedded credentials. JSON backup restores exactly, including checklists, history and last-checked stamps.</p>
          <div className="card-actions">
            <button className="btn small" onClick={() => download('versiondusk-backup.json', serializeBackup(items), 'application/json')}>JSON backup</button>
            <button className="btn small" onClick={() => download('versiondusk-ledger.csv', toCsv(items), 'text/csv')}>CSV export</button>
            <button className="btn small ghost" onClick={() => fileRef.current?.click()}>Restore JSON…</button>
            <input ref={fileRef} type="file" accept=".json" hidden onChange={async e => {
              const f = e.target.files?.[0]; if (!f) return;
              try {
                const { items: clean, skipped } = parseBackup(await f.text());
                if (!clean.length) throw new Error('bad');
                setItems(() => clean);
                toast(`Restored ${clean.length} records from backup${skipped ? ` (${skipped} invalid/duplicate skipped)` : ''}.`);
              } catch { toast('That file is not a VersionDusk JSON backup.'); }
            }} />
          </div>
        </div>
        <div className="vault-card">
          <h3>Sunset alerts</h3>
          <p className="muted small">Notify 90 / 30 / 14 / 7 days before each sunset (Android local notifications; web notification fallback where permitted).</p>
          <label className="switch">
            <input type="checkbox" checked={notify} onChange={async e => {
              setNotify(e.target.checked);
              if (e.target.checked) {
                const r = await scheduleNotifications(items);
                toast(r.permission === 'denied'
                  ? 'Alerts on, but notification permission was not granted on this device — nothing will fire until you allow it.'
                  : r.scheduled
                    ? `Alerts on — ${r.count} reminders scheduled on this device.`
                    : `Alerts on — ${r.count} reminders planned. On Windows/web they only fire while VersionDusk is open; Android schedules them in the background.`);
              } else { await cancelNotifications(); toast('Alerts off — pending reminders cancelled.'); }
            }} /> Enable sunset alerts
          </label>
        </div>
        <div className="vault-card">
          <h3>Housekeeping</h3>
          <div className="card-actions">
            <button className="btn small ghost" onClick={() => { setItems(p => p.filter(i => !i.sample)); toast('Sample records cleared.'); }}>Clear samples</button>
            <button className="btn small danger" onClick={() => { if (confirm('Delete the whole ledger on this device? Export a backup first if unsure.')) { setItems(() => []); toast('Ledger cleared.'); } }}>Clear everything</button>
          </div>
          <p className="muted small">{items.length} records · {items.filter(i => i.sample).length} samples · {items.filter(i => !i.sunsetDate && i.status !== 'done' && i.status !== 'ignored').length} without a sunset date · VersionDusk v0.3.0 (App #002, N152)</p>
        </div>
      </div>
    </section>
  );
}

function Editor({ item, onClose, onSave, onDelete }: {
  item: Tracked; onClose: () => void; onSave: (i: Tracked) => void; onDelete?: () => void;
}) {
  const [draft, setDraft] = useState<Tracked>(item);
  const [step, setStep] = useState('');
  const set = (patch: Partial<Tracked>) => setDraft(d => ({ ...d, ...patch }));
  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-label={`Edit ${item.name || 'dependency'}`}>
      <div className="sheet">
        <div className="panel-head">
          <h2>{item.name ? item.name : 'Track a dependency'}</h2>
          <button className="btn small ghost" onClick={onClose}>Close ✕</button>
        </div>
        <p className="muted small">{countdownText(draft)} · every date should trace to a source link or a live check.
          {draft.origin ? ` Imported from ${draft.origin}.` : ''}{draft.lastChecked ? ` Last live check ${draft.lastChecked.slice(0, 10)}${draft.sourceUrl ? ` · source ${safeUrl(draft.sourceUrl)}` : ''}.` : ''}</p>
        {draft.sample && (
          <div className="sample-banner"><span><strong>SAMPLE record</strong> — illustrative date. Editing it into a real record? Adopt it so “clear samples” keeps it.</span>
            <button className="btn small ghost" onClick={() => set({ sample: false })}>Make it mine</button></div>
        )}
        {draft.deprecatedDate && draft.sunsetDate && draft.sunsetDate < draft.deprecatedDate && (
          <p className="error">Sunset is before the deprecated date — check those two dates.</p>
        )}
        {draft.sourceUrl && !/^https?:\/\//i.test(draft.sourceUrl) && (
          <p className="error">Source URL should start with https:// so the evidence link opens.</p>
        )}
        <div className="form-grid">
          <label>Name*<input value={draft.name} onChange={e => set({ name: e.target.value })} placeholder="Stripe API / Node.js" /></label>
          <label>Provider<input value={draft.provider} onChange={e => set({ provider: e.target.value })} /></label>
          <label>Kind<select value={draft.kind} onChange={e => set({ kind: e.target.value as Kind })}>
            {(Object.keys(KIND_LABEL) as Kind[]).map(k => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}</select></label>
          <label>Version in use<input value={draft.version} onChange={e => set({ version: e.target.value })} /></label>
          <label>Deprecated date<input type="date" value={draft.deprecatedDate} onChange={e => set({ deprecatedDate: e.target.value })} /></label>
          <label>Sunset / EOL date<input type="date" value={draft.sunsetDate} onChange={e => set({ sunsetDate: e.target.value })} /></label>
          <label>Replacement<input value={draft.replacement} onChange={e => set({ replacement: e.target.value })} placeholder="What to move to" /></label>
          <label>Owner<input value={draft.owner} onChange={e => set({ owner: e.target.value })} /></label>
          <label className="wide">Source URL (evidence)<input value={draft.sourceUrl} onChange={e => set({ sourceUrl: e.target.value })} placeholder="Vendor deprecation notice / endoflife.date page" /></label>
          <label>Status<select value={draft.status} onChange={e => set({ status: e.target.value as Status })}>
            {(Object.keys(STATUS_LABEL) as Status[]).map(s => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}</select></label>
          <label className="wide">Notes<textarea rows={3} value={draft.notes} onChange={e => set({ notes: e.target.value })} /></label>
        </div>

        <h3>Migration checklist</h3>
        <div className="checklist">
          {draft.checklist.map(c => (
            <label key={c.id} className="check">
              <input type="checkbox" checked={c.done} onChange={e =>
                set({ checklist: draft.checklist.map(x => x.id === c.id ? { ...x, done: e.target.checked } : x) })} />
              <span className={c.done ? 'done' : ''}>{c.label}</span>
              <button className="btn tiny ghost" onClick={() => set({ checklist: draft.checklist.filter(x => x.id !== c.id) })}>✕</button>
            </label>
          ))}
          <div className="attach">
            <input value={step} onChange={e => setStep(e.target.value)} placeholder="Add a migration step…"
              onKeyDown={e => { if (e.key === 'Enter' && step.trim()) { set({ checklist: [...draft.checklist, { id: uid(), label: step.trim(), done: false }] }); setStep(''); } }} />
            <button className="btn small" onClick={() => { if (step.trim()) { set({ checklist: [...draft.checklist, { id: uid(), label: step.trim(), done: false }] }); setStep(''); } }}>Add step</button>
          </div>
        </div>

        {draft.history.length > 0 && (
          <>
            <h3>History</h3>
            <ul className="history">
              {[...draft.history].reverse().slice(0, 8).map((h, i) => (
                <li key={i}><span className="muted small">{h.at.slice(0, 10)}</span> {h.note}</li>
              ))}
            </ul>
          </>
        )}

        <div className="card-actions sheet-actions">
          <button className="btn amber" disabled={!draft.name.trim() || Boolean(draft.sourceUrl && !/^https?:\/\//i.test(draft.sourceUrl))} onClick={() => onSave({ ...draft, name: draft.name.trim(), version: draft.version.trim() })}>Save</button>
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          {onDelete && <button className="btn danger" onClick={onDelete}>Delete</button>}
        </div>
      </div>
    </div>
  );
}

/** Schedule 90/30/14/7-day reminders. `scheduled` is true only where the OS
 *  really holds them (Android); on web/Windows they are a plan, not a promise. */
async function scheduleNotifications(items: Tracked[]): Promise<{ count: number; scheduled: boolean; permission: 'granted' | 'denied' | 'unknown' }> {
  const plan: { title: string; body: string; at: Date }[] = [];
  for (const i of items) {
    if (i.sample || i.status === 'done' || i.status === 'ignored' || !i.sunsetDate) continue;
    for (const lead of [90, 30, 14, 7]) {
      const at = new Date(Date.parse(i.sunsetDate + 'T09:00:00') - lead * 86400000);
      if (at.getTime() > Date.now()) plan.push({ title: `VersionDusk: ${i.name} sunsets in ${lead} days`, body: `${i.name} ${formatVersion(i.version)} ends ${i.sunsetDate}.${i.replacement ? ` Move to ${i.replacement}.` : ''}`, at });
    }
  }
  try {
    const { LocalNotifications } = await import('@capacitor/local-notifications');
    const perm = await LocalNotifications.requestPermissions();
    if (perm.display !== 'granted') return { count: plan.length, scheduled: false, permission: 'denied' };
    const pending = await LocalNotifications.getPending();
    if (pending.notifications.length) await LocalNotifications.cancel({ notifications: pending.notifications });
    if (plan.length) {
      await LocalNotifications.schedule({
        notifications: plan.map((p, idx) => ({ id: 2000 + idx, title: p.title, body: p.body, schedule: { at: p.at } })),
      });
    }
    return { count: plan.length, scheduled: true, permission: 'granted' };
  } catch {
    if ('Notification' in window && Notification.permission === 'default') {
      const r = await Notification.requestPermission();
      if (r !== 'granted') return { count: plan.length, scheduled: false, permission: 'denied' };
    }
    return { count: plan.length, scheduled: false, permission: 'Notification' in window && Notification.permission === 'granted' ? 'granted' : 'unknown' };
  }
}

async function cancelNotifications(): Promise<void> {
  try {
    const { LocalNotifications } = await import('@capacitor/local-notifications');
    const pending = await LocalNotifications.getPending();
    if (pending.notifications.length) await LocalNotifications.cancel({ notifications: pending.notifications });
  } catch { /* web/Windows: nothing was OS-scheduled */ }
}
