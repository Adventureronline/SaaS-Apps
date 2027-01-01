import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BAND_LABEL, addRealRecords, approveAndSupersede, bandFor, checkEvidenceLinks,
  checkKev, clamp15, closeWaiver, daysUntil, dedupeImportRows, dedupeWaivers,
  detectAndParseImport, effectiveStatus, evidenceLinkList, expiryText, extractCveIds,
  importRowsToWaivers, inherentScore, isOpen, lintWaiver, newWaiver, nextRegisterId,
  overdueDigest, overdueDigestCsv, overdueDigestMarkdown, parseBackup, parseKevCache,
  redactSecrets, rejectWaiver, renewWaiver, residualScore, reviewAgenda, riskKnown,
  riskLevel, riskText, sampleWaivers, sanitizeEvidenceLinks, sanitizeWaiver,
  serializeBackup, statusCounts, toCsv, todayISO,
  type Band, type EvidenceCheck, type ImportRow, type KevCheckResult,
  type Status, type Waiver,
} from './lib';

// Storage keys keep the former WaiverLedger name on purpose: renaming them
// would orphan every existing register on upgrade. Display name changed,
// data identity did not.
const LS_ITEMS = 'waiverledger.items.v1';
const LS_SETTINGS = 'waiverledger.settings.v1';
const LS_KEV_CACHE = 'waiverledger.kevCache.v1';
type View = 'register' | 'matrix' | 'review' | 'import' | 'vault';
const STATUSES: Status[] = ['draft', 'pending', 'approved', 'expired', 'closed', 'rejected'];

function loadItems(): Waiver[] {
  try {
    const raw = localStorage.getItem(LS_ITEMS);
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed))
        return dedupeWaivers(parsed.map(sanitizeWaiver).filter((w): w is Waiver => w !== null)).items;
    }
  } catch { /* fresh */ }
  if (new URLSearchParams(location.search).has('demo')) return sampleWaivers();
  return [];
}

export default function App() {
  const [items, setItems] = useState<Waiver[]>(loadItems);
  const [view, setView] = useState<View>('register');
  const [band, setBand] = useState<Band | 'all'>('all');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<'expiry' | 'risk' | 'updated'>('expiry');
  const [editing, setEditing] = useState<Waiver | null>(null);
  const [dossier, setDossier] = useState<Waiver | 'all' | null>(null);
  const [actor, setActor] = useState(() => {
    try { return JSON.parse(localStorage.getItem(LS_SETTINGS) ?? '{}').actor ?? ''; } catch { return ''; }
  });
  const [notify, setNotify] = useState(() => {
    try { return JSON.parse(localStorage.getItem(LS_SETTINGS) ?? '{}').notify ?? false; } catch { return false; }
  });
  const [toast, setToast] = useState('');
  const [kevResult, setKevResult] = useState<KevCheckResult | null>(null);
  const [kevBusy, setKevBusy] = useState(false);
  const kevCache = () => { try { return parseKevCache(localStorage.getItem(LS_KEV_CACHE)); } catch { return null; } };
  const runKevCheck = async (force = false) => {
    setKevBusy(true);
    try {
      const result = await checkKev(items, { cache: kevCache(), force });
      setKevResult(result);
      if (result.status === 'ok' && result.snapshot) {
        try { localStorage.setItem(LS_KEV_CACHE, JSON.stringify(result.snapshot)); } catch { /* cache is best-effort */ }
        setItems(result.items);
        say(result.matchedIds.length
          ? `KEV check: ${result.matchedIds.length} waiver(s) match CISA KEV and were reopened/flagged for re-approval.`
          : 'KEV check complete: no waiver CVE matches the catalog. That is not an approval.');
      } else say('KEV status unknown — feed unreachable. Unknown is not a pass; waivers unchanged.');
    } finally { setKevBusy(false); }
  };

  const storageWarned = useRef(false);
  useEffect(() => {
    try { localStorage.setItem(LS_ITEMS, JSON.stringify(items)); }
    catch {
      if (!storageWarned.current) { storageWarned.current = true;
        setToast('Warning: this device refused to save (storage full or blocked). Export a JSON backup from Vault now.'); }
    }
  }, [items]);
  // Keep scheduled expiry alerts in step with the register; turning alerts
  // off cancels pending ones instead of leaving them to fire.
  const firstNotifyRun = useRef(true);
  useEffect(() => {
    if (firstNotifyRun.current) { firstNotifyRun.current = false; return; }
    void syncNotifications(items, notify, false);
  }, [items, notify]);
  useEffect(() => { localStorage.setItem(LS_SETTINGS, JSON.stringify({ actor, notify })); }, [actor, notify]);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(''), 3600); return () => clearTimeout(t); }, [toast]);

  const say = (m: string) => setToast(m);
  // First real add purges fictional samples; editing an existing record
  // (including a sample) never purges anything.
  const upsert = (w: Waiver): number => {
    if (items.some(x => x.id === w.id)) {
      setItems(prev => prev.map(x => x.id === w.id ? w : x));
      return 0;
    }
    const { items: next, purgedSamples } = addRealRecords(items, [w]);
    setItems(next);
    return purgedSamples;
  };
  const remove = (id: string) => { setItems(prev => prev.filter(x => x.id !== id)); say(`Record ${id} deleted.`); };

  // Totals count REAL records only — samples are labelled demo data and
  // never inflate summary/band/flag totals.
  const realItems = useMemo(() => items.filter(w => !w.sample), [items]);
  const sampleCount = items.length - realItems.length;
  const agenda = useMemo(() => reviewAgenda(items), [items]);
  const flagCount = agenda.filter(a => !a.waiver.sample)
    .reduce((n, a) => n + a.flags.length, 0);
  const counts = useMemo(() => statusCounts(items), [items]);
  const bands = useMemo(() => {
    const m = new Map<Band, number>();
    for (const w of realItems) m.set(bandFor(w), (m.get(bandFor(w)) ?? 0) + 1);
    return m;
  }, [realItems]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items
      .filter(w => band === 'all' || bandFor(w) === band)
      .filter(w => !q || [w.id, w.title, w.policyRef, w.assetScope, w.riskOwner,
        w.requester, w.approver, w.reason, effectiveStatus(w)]
        .join(' ').toLowerCase().includes(q))
      // Open records first: closed history must not bury live exceptions
      // just because its expiry date is oldest.
      .sort((a, b) => (isOpen(a) ? 0 : 1) - (isOpen(b) ? 0 : 1)
        || (sort === 'risk' ? (residualScore(b) ?? -1) - (residualScore(a) ?? -1)
        : sort === 'updated' ? b.updatedAt.localeCompare(a.updatedAt)
        : (a.expiryDate || '9999').localeCompare(b.expiryDate || '9999')));
  }, [items, band, query, sort]);

  const doRenew = (w: Waiver) => {
    if (!actor.trim()) { say('Set your name (actor) in Review or Vault first — renewals are recorded with who made them.'); return; }
    if (!isOpen(w)) { say(`${w.id} is ${w.status}; only an open exception can be renewed.`); return; }
    const suggested = new Date(Date.parse(todayISO() + 'T00:00:00Z') + 90 * 86400000).toISOString().slice(0, 10);
    const expiry = prompt(`New expiry date for the renewal of ${w.id} (yyyy-mm-dd). The original stays in force until the renewal is approved; a pending renewal does NOT extend the old expiry.`, suggested);
    if (!expiry) return;
    const d = daysUntil(expiry.trim());
    if (d === null) { say('That is not a valid date (yyyy-mm-dd). Renewal not created.'); return; }
    if (d <= 0) { say('Renewal expiry must be in the future. Renewal not created.'); return; }
    const [old, fresh] = renewWaiver(w, items, actor, expiry.trim());
    setItems(prev => [fresh, ...prev.map(x => x.id === old.id ? old : x)]);
    say(`Renewal ${fresh.id} created (pending fresh approval). ${old.id} stays in force until then.`);
    setEditing(fresh);
  };

  return (
    <div className="shell">
      <header className="masthead">
        <div className="brand">
          <div className="brand-stamp" aria-hidden>WD</div>
          <div>
            <h1>WaiverDesk</h1>
            <p className="tagline">Security exception register · every waiver stamped, dated &amp; reviewed before it quietly expires</p>
          </div>
        </div>
        <nav className="tabs" aria-label="Views">
          {(['register', 'matrix', 'review', 'import', 'vault'] as View[]).map(v => (
            <button key={v} className={view === v ? 'tab active' : 'tab'} aria-pressed={view === v} onClick={() => setView(v)}>
              {v === 'review' ? `Review${flagCount ? ` (${flagCount})` : ''}` : v[0].toUpperCase() + v.slice(1)}
            </button>
          ))}
        </nav>
        <button className="btn primary" onClick={() => setEditing(newWaiver({ id: nextRegisterId(items) }))}>
          + New exception
        </button>
      </header>

      <p className="honesty">
        WaiverDesk <strong>documents decisions</strong> — it does not decide risk acceptance, verify
        approver identity, or give compliance advice. A clean lint means <em>no configured rules
        triggered</em>, not that the risk is acceptable. Network is used only when you press
        an evidence-link or CISA KEV check — a reachable link or a KEV non-match never approves a waiver.
      </p>

      {(items.length === 0 || items.some(w => w.sample)) && view === 'register' && (
        <section className="start-here" aria-label="Start here">
          <strong>Start here:</strong>
          <span><b>1</b> Load the labelled samples or import your register</span>
          <span><b>2</b> Open <button className="linklike" onClick={() => setView('review')}>Review</button> — the lint flags expired, self-approved and ownerless exceptions</span>
          <span><b>3</b> Record each decision (approve, renew, revoke, remediate) so history stays append-only</span>
        </section>
      )}
      {items.some(w => w.sample) && view === 'register' && (
        <p className="sample-banner">Showing {items.filter(w => w.sample).length} fictional SAMPLE record(s) with dates relative to today — not real exceptions.
          Samples are excluded from totals/exports and purge automatically on your first real import/add.
          <button className="btn small" onClick={() => { setItems(prev => prev.filter(x => !x.sample)); say('Samples cleared.'); }}>Clear samples</button></p>
      )}

      {items.length === 0 && view === 'register' && (
        <section className="empty">
          <div className="empty-stamp">NO ENTRIES</div>
          <h2>The desk is clear — no exceptions registered yet.</h2>
          <p>A security exception is a deliberate, time-boxed decision to waive a control.
             Register one, import your existing register (CSV or Markdown table),
             or load labelled samples to see the governance lint work.</p>
          <div className="row">
            <button className="btn primary" onClick={() => setEditing(newWaiver({ id: nextRegisterId(items) }))}>New exception</button>
            <button className="btn" onClick={() => setView('import')}>Import register</button>
            <button className="btn" onClick={() => { setItems(sampleWaivers()); say('Sample records loaded (labelled SAMPLE).'); }}>Load samples</button>
          </div>
        </section>
      )}

      {view === 'register' && items.length > 0 && (
        <main>
          <div className="summary" aria-label="Register summary">
            <button onClick={() => { setBand('all'); }}><b>{realItems.filter(w => isOpen(w)).length}</b> open{sampleCount ? ' (real only)' : ''}</button>
            <button className={(bands.get('overdue') ?? 0) ? 'alert' : ''} onClick={() => setBand('overdue')}><b>{bands.get('overdue') ?? 0}</b> expired, still open</button>
            <button onClick={() => setBand('critical')}><b>{bands.get('critical') ?? 0}</b> expiring ≤30 days</button>
            <button className={flagCount ? 'alert' : ''} onClick={() => setView('review')}><b>{flagCount}</b> lint flag{flagCount === 1 ? '' : 's'} to review</button>
          </div>
          <p className="muted small status-counts">Real-register status counts (pending/draft past expiry read expired):
            {' '}draft {counts.draft} · pending {counts.pending} · approved {counts.approved} ·
            {' '}expired {counts.expired} · closed {counts.closed} · rejected {counts.rejected}
            {sampleCount ? ` · ${sampleCount} SAMPLE excluded` : ''}</p>
          <div className="bandbar" role="group" aria-label="Expiry bands">
            <button className={band === 'all' ? 'chip active' : 'chip'} onClick={() => setBand('all')}>
              All · {items.length}{sampleCount ? ` (incl. ${sampleCount} SAMPLE)` : ''}</button>
            {(Object.keys(BAND_LABEL) as Band[]).filter(b => (bands.get(b) ?? 0) > 0).map(b => (
              <button key={b} className={`chip band-${b}${band === b ? ' active' : ''}`}
                onClick={() => setBand(band === b ? 'all' : b)}>
                {BAND_LABEL[b]} · {bands.get(b)}</button>
            ))}
            <span className="spacer" />
            <input className="search" placeholder="Search id, policy, asset, owner…"
              value={query} onChange={e => setQuery(e.target.value)} aria-label="Search" />
            <select value={sort} onChange={e => setSort(e.target.value as typeof sort)} aria-label="Sort">
              <option value="expiry">Sort: expiry</option>
              <option value="risk">Sort: residual risk</option>
              <option value="updated">Sort: recently updated</option>
            </select>
          </div>
          <div className="ledger">
            <div className="ledger-head"><span>Entry</span><span>Risk</span><span>Expiry</span><span>Stamp</span></div>
            {visible.map(w => <LedgerRow key={w.id} w={w} all={items}
              onOpen={() => setEditing(w)} onDossier={() => setDossier(w)} />)}
            {visible.length === 0 && <p className="muted pad">No entries match this filter.</p>}
          </div>
        </main>
      )}

      {view === 'matrix' && <Matrix items={items} onOpen={setEditing} />}
      {view === 'review' && <Review items={items} actor={actor} setActor={setActor}
        onOpen={setEditing} onRenew={doRenew}
        act={next => setItems(next)} say={say}
        kevResult={kevResult} kevBusy={kevBusy} onKevCheck={runKevCheck} />}
      {view === 'import' && <Import items={items} actor={actor}
        onAdd={rows => { const { items: next, purgedSamples } = addRealRecords(items, rows);
          setItems(next);
          say(`${rows.length} record(s) imported as unverified — approval not verified.${purgedSamples ? ` ${purgedSamples} SAMPLE record(s) purged.` : ''}`);
          setView('register'); }} />}
      {view === 'vault' && <Vault items={items} actor={actor} setActor={setActor}
        kevResult={kevResult} kevBusy={kevBusy} onKevCheck={runKevCheck}
        notify={notify} setNotify={async v => { setNotify(v); say(await syncNotifications(items, v, true)); }}
        onReplace={rows => { setItems(rows); say('Register restored from backup.'); }}
        onClearSamples={() => { setItems(prev => prev.filter(x => !x.sample)); say('Samples cleared.'); }}
        onClearAll={() => { setItems([]); say('Register cleared.'); }}
        onDossierAll={() => setDossier('all')} say={say} />}

      {editing && <Editor w={editing} all={items} actor={actor}
        onClose={() => setEditing(null)}
        onSave={w => { const purged = upsert(w); setEditing(null);
          say(`Saved ${w.id}.${purged ? ` ${purged} SAMPLE record(s) purged (first real record).` : ''}`); }}
        onDelete={id => { remove(id); setEditing(null); }}
        onRenew={w => { setEditing(null); doRenew(w); }}
        act={next => { setItems(next); setEditing(next.find(x => x.id === editing.id) ?? null); }} />}
      {dossier && <Dossier items={dossier === 'all' ? items : [dossier]} all={items}
        onClose={() => setDossier(null)} />}
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}

function Stamp({ w }: { w: Waiver }) {
  const st = effectiveStatus(w);
  const label = w.needsReapproval && st === 'approved' ? 'RE-APPROVE'
    : st === 'approved' ? 'APPROVED' : st === 'expired' ? 'EXPIRED'
    : st === 'pending' ? 'PENDING' : st === 'rejected' ? 'REJECTED'
    : st === 'closed' ? (w.outcome ? w.outcome.toUpperCase() : 'CLOSED') : 'DRAFT';
  return <span className={`stamp stamp-${st}${w.needsReapproval ? ' stamp-warn' : ''}`}>{label}</span>;
}

function LedgerRow({ w, all, onOpen, onDossier }: {
  w: Waiver; all: Waiver[]; onOpen: () => void; onDossier: () => void;
}) {
  const flags = lintWaiver(w, all);
  const res = residualScore(w);
  return (
    <article className="ledger-row">
      <div className="entry">
        <div className="entry-top">
          <span className="mono id">{w.id}</span>
          {w.sample && <span className="sample-tag">SAMPLE</span>}
          {!!w.kevCveIds?.length && <span className="kev-tag">KEV {w.kevCveIds.join(', ')}</span>}
          {flags.length > 0 && <span className={`flagcount sev${flags[0].severity}`}>⚑ {flags.length} lint</span>}
        </div>
        <h3>{w.title || '(untitled exception)'}</h3>
        <p className="muted">{w.policyRef || 'no policy ref'} · {w.assetScope || 'no scope'} ·
          owner {w.riskOwner || '—'} · approver {w.approver || '—'}</p>
        <div className="row">
          <button className="btn small" onClick={onOpen}>Open entry</button>
          <button className="btn small ghost" onClick={onDossier}>Dossier</button>
        </div>
      </div>
      <div className="riskcell">
        <span className={`risk risk-${riskLevel(res)}`}>{res ?? '?'}</span>
        <span className="muted small">residual<br />{res === null
          ? 'unknown — not scored' : `${riskLevel(res)} · inherent ${riskText(inherentScore(w))}`}</span>
      </div>
      <div className="expirycell">
        <span className="mono">{w.expiryDate || '—'}</span>
        <span className={`muted small bandtext-${bandFor(w)}`}>{expiryText(w)}</span>
      </div>
      <div className="stampcell"><Stamp w={w} /></div>
    </article>
  );
}

function Matrix({ items, onOpen }: { items: Waiver[]; onOpen: (w: Waiver) => void }) {
  const open = items.filter(w => !['closed', 'rejected'].includes(effectiveStatus(w)));
  const known = open.filter(w => residualScore(w) !== null);
  const unknown = open.filter(w => residualScore(w) === null);
  const sampleOpen = open.filter(w => w.sample).length;
  const cell = (l: number, i: number) => known.filter(w =>
    clamp15(w.residualLikelihood ?? 0) === l && clamp15(w.residualImpact ?? 0) === i);
  return (
    <main>
      <h2 className="view-title">Residual risk matrix</h2>
      <p className="muted">Open exceptions plotted by residual likelihood × impact (after compensating
        controls). Click an entry to open it. The matrix shows your recorded scores — it does not
        validate them; implausible scoring is flagged in Review.</p>
      <div className="matrix-wrap">
        <div className="matrix-y">Likelihood ↑ (5 at top)</div>
        <div className="matrix" role="grid" aria-label="5 by 5 residual risk matrix">
          {[5, 4, 3, 2, 1].map(l => [1, 2, 3, 4, 5].map(i => {
            const here = cell(l, i);
            return (
              <div key={`${l}-${i}`} className={`mcell riskbg-${riskLevel(l * i)}`} role="gridcell">
                <span className="mscore">{l * i}</span>
                {here.map(w => (
                  <button key={w.id} className="mtoken" title={`${w.id} — ${w.title}`}
                    onClick={() => onOpen(w)}>{w.id.replace('EXC-', '')}</button>
                ))}
              </div>
            );
          }))}
        </div>
        <div className="matrix-x">Impact → (5 at right)</div>
      </div>
      <p className="muted small">Bands: low &lt;6 · medium 6–11 · high 12–19 · critical ≥20.
        {' '}{known.length} open entr{known.length === 1 ? 'y' : 'ies'} plotted
        {sampleOpen ? ` (including ${sampleOpen} labelled SAMPLE)` : ''}.</p>
      {unknown.length > 0 && <div className="unknown-tray">
        <strong>Risk unknown — not plotted</strong> (missing inputs are never
        shown as low/zero): {unknown.map(w => (
          <button key={w.id} className="mtoken" title={`${w.id} — ${w.title}`}
            onClick={() => onOpen(w)}>{w.id.replace('EXC-', '')}{w.sample ? ' SAMPLE' : ''}</button>))}
      </div>}
    </main>
  );
}

function KevPanel({ items, kevResult, kevBusy, onKevCheck }: {
  items: Waiver[]; kevResult: KevCheckResult | null; kevBusy: boolean;
  onKevCheck: (force?: boolean) => void;
}) {
  const withCve = items.filter(w => !w.sample && extractCveIds(w).length);
  const flagged = items.filter(w => w.kevCveIds?.length);
  return (
    <section className="card kev-panel">
      <h3>CISA Known Exploited Vulnerabilities (KEV) check</h3>
      <p className="muted small">User-initiated only — this is the one place WaiverDesk
        uses the network besides evidence-link checks. It fetches the public CISA KEV
        feed (cached 24h on-device) and matches CVE ids in your waiver records.
        A match reopens/flags the waiver for re-approval; a non-match or a failed
        fetch (unknown) never approves anything. {withCve.length} real waiver(s) mention a CVE.</p>
      <div className="row">
        <button className="btn" disabled={kevBusy} onClick={() => onKevCheck(false)}>
          {kevBusy ? 'Checking KEV…' : 'Check KEV now'}</button>
        <button className="btn ghost" disabled={kevBusy} onClick={() => onKevCheck(true)}>
          Force fresh fetch</button>
      </div>
      {kevResult && <p className={kevResult.status === 'unknown' ? 'error' : 'muted'} role="status">
        {kevResult.detail}</p>}
      {flagged.length > 0 && <p className="muted small">Currently KEV-flagged:
        {' '}{flagged.map(w => `${w.id} (${w.kevCveIds!.join(', ')}, checked ${w.kevCheckedAt ?? 'unknown'})`).join(' · ')}</p>}
    </section>
  );
}

function Review({ items, actor, setActor, onOpen, onRenew, act, say,
  kevResult, kevBusy, onKevCheck }: {
  items: Waiver[]; actor: string; setActor: (s: string) => void;
  onOpen: (w: Waiver) => void; onRenew: (w: Waiver) => void;
  act: (next: Waiver[]) => void; say: (m: string) => void;
  kevResult: KevCheckResult | null; kevBusy: boolean;
  onKevCheck: (force?: boolean) => void;
}) {
  const agenda = reviewAgenda(items);
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const needActor = () => { if (!actor.trim()) { say('Set your name (actor) first — decisions are recorded with who made them.'); return true; } return false; };
  return (
    <main>
      <h2 className="view-title">Review agenda — governance lint</h2>
      <p className="muted">Ordered by severity. Flags are prompts for a human decision, not verdicts.
        No flag here means <em>no configured rules triggered</em> — never “compliant” or “audit-ready”.</p>
      <label className="field inline">Acting as (recorded in history; identity not verified)
        <input value={actor} onChange={e => setActor(e.target.value)} placeholder="Your name / role" />
      </label>
      <KevPanel items={items} kevResult={kevResult} kevBusy={kevBusy} onKevCheck={onKevCheck} />
      <p className="muted small">Overdue digest: {overdueDigest(items).entries.length} overdue
        open exception(s) in the real register — export the escalation list from Vault
        (Markdown/CSV, secrets redacted, samples excluded).</p>
      {agenda.length === 0 && <div className="empty"><div className="empty-stamp ok">NO FLAGS</div>
        <p>No configured lint rules triggered on the current register.</p></div>}
      {agenda.map(({ waiver: w, flags }) => (
        <article key={w.id} className="agenda-card">
          <div className="entry-top"><span className="mono id">{w.id}</span>
            {w.sample && <span className="sample-tag">SAMPLE</span>}
            {!!w.kevCveIds?.length && <span className="kev-tag">KEV {w.kevCveIds.join(', ')}</span>}
            <Stamp w={w} /></div>
          <h3>{w.title}</h3>
          <ul className="flags">
            {flags.map(f => <li key={f.code + f.label} className={`flag sev${f.severity}`}>
              <strong>{f.label}.</strong> {f.detail}</li>)}
          </ul>
          <div className="checklist">
            {['Justification still true?', 'Compensating controls verified with evidence?',
              'Approver has authority for this residual risk?', 'Expiry date realistic?'].map(q => {
              const key = w.id + q;
              return <label key={key}><input type="checkbox" checked={!!checked[key]}
                onChange={e => setChecked(c => ({ ...c, [key]: e.target.checked }))} /> {q}</label>;
            })}
          </div>
          <div className="row">
            <button className="btn small" onClick={() => onOpen(w)}>Open entry</button>
            {effectiveStatus(w) !== 'closed' && <>
              <button className="btn small" onClick={() => { if (!needActor()) { act(approveAndSupersede(w, items, actor)); say(`${w.id} approval recorded${w.renewalOf ? `; ${w.renewalOf} superseded` : ''}.`); } }}>Record approval</button>
              <button className="btn small" onClick={() => { if (!needActor()) onRenew(w); }}>Renew…</button>
              <button className="btn small ghost" onClick={() => { if (!needActor()) { act(items.map(x => x.id === w.id ? closeWaiver(x, actor, todayISO(), 'Revoked at review.', 'revoked') : x)); say(`${w.id} revoked.`); } }}>Revoke</button>
              <button className="btn small ghost" onClick={() => { if (!needActor()) { act(items.map(x => x.id === w.id ? closeWaiver(x, actor, todayISO(), 'Remediated — control now in place.', 'remediated') : x)); say(`${w.id} closed as remediated.`); } }}>Remediated</button>
            </>}
          </div>
        </article>
      ))}
    </main>
  );
}

function Import({ items, actor, onAdd }: {
  items: Waiver[]; actor: string; onAdd: (rows: Waiver[]) => void;
}) {
  const [text, setText] = useState('');
  const [preview, setPreview] = useState<{ kind: string; rows: ImportRow[] } | null>(null);
  const [error, setError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  const parse = (t: string) => {
    setError('');
    const { kind, rows } = detectAndParseImport(t);
    if (!rows.length) { setPreview(null); setError('No rows recognised. Expected a header row with columns like id, policy/control, reason, owner, requester, approver, granted, expires, compensating controls — as CSV or a Markdown pipe table.'); return; }
    setPreview({ kind, rows });
  };
  const existingIds = new Set(items.filter(w => !w.sample).map(w => w.id));
  const { fresh, duplicates: dupes } = dedupeImportRows(preview?.rows ?? [], items);
  const unscored = fresh.filter(r => [r.inherentLikelihood, r.inherentImpact,
    r.residualLikelihood, r.residualImpact].some(v => v === null)).length;

  const commit = () => {
    if (!preview || !fresh.length) return;
    onAdd(importRowsToWaivers(fresh, items, actor, preview.kind));
  };

  return (
    <main>
      <h2 className="view-title">Import an existing register</h2>
      <p className="muted">Paste CSV or a Markdown pipe table, or open a file. Column names are matched
        tolerantly (policy/control, owner, granted, expires, compensating controls…). Nothing is
        invented: missing approvers/dates stay missing and get lint-flagged. Imported approvals are
        recorded as <strong>not verified</strong>.</p>
      <textarea className="import-box" rows={9} value={text}
        onChange={e => { setText(e.target.value); setPreview(null); }}
        placeholder={'id,policy,reason,owner,requester,approver,granted,expires,compensating controls\nEXC-2026-014,CIS 5.4 MFA,Vendor limit,Net Lead,Req One,CISO Office,2026-12-01,2027-03-01,IP allowlist + recording'} />
      <div className="row">
        <button className="btn primary" onClick={() => parse(text)}>Preview import</button>
        <button className="btn" onClick={() => fileRef.current?.click()}>Open file…</button>
        <input ref={fileRef} type="file" accept=".csv,.md,.txt" hidden
          onChange={async e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) { const t = await f.text(); setText(t); parse(t); } }} />
      </div>
      {error && <p className="error">{error}</p>}
      {preview && (
        <section className="preview">
          <h3>Dry-run preview — {preview.kind}, {preview.rows.length} row(s)
            {dupes > 0 && `, ${dupes} duplicate(s) will be skipped (re-import adds nothing twice)`}</h3>
          <div className="table-scroll"><table>
            <thead><tr><th>ID</th><th>Title / policy</th><th>Owner</th><th>Approver</th><th>Granted</th><th>Expires</th><th>Status</th></tr></thead>
            <tbody>{preview.rows.map((r, i) => (
              <tr key={i} className={r.id && existingIds.has(r.id) ? 'dupe' : ''}>
                <td className="mono">{r.id || '(auto)'}</td><td>{r.title}<br /><span className="muted small">{r.policyRef}</span></td>
                <td>{r.riskOwner || '—'}</td><td>{r.approver || '—'}</td>
                <td className="mono">{r.grantedDate || '—'}</td><td className="mono">{r.expiryDate || '—'}</td>
                <td>{r.status}</td></tr>))}
            </tbody></table></div>
          {unscored > 0 && <p className="muted small">{unscored} row(s) have missing/invalid risk
            inputs — risk will read <strong>unknown</strong> (not low, not zero) until assessed.</p>}
          {items.some(w => w.sample) && fresh.length > 0 && <p className="muted small">
            Importing real records will purge the fictional SAMPLE records.</p>}
          <button className="btn primary" disabled={!fresh.length} onClick={commit}>
            Import {fresh.length} record(s)</button>
        </section>
      )}
    </main>
  );
}

function Vault({ items, actor, setActor, notify, setNotify, onReplace, onClearSamples,
  onClearAll, onDossierAll, say, kevResult, kevBusy, onKevCheck }: {
  items: Waiver[]; actor: string; setActor: (s: string) => void;
  notify: boolean; setNotify: (v: boolean) => void;
  kevResult: KevCheckResult | null; kevBusy: boolean;
  onKevCheck: (force?: boolean) => void;
  onReplace: (rows: Waiver[]) => void; onClearSamples: () => void;
  onClearAll: () => void; onDossierAll: () => void; say: (m: string) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const download = (name: string, content: string, type: string) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([content], { type }));
    a.download = name; a.click(); URL.revokeObjectURL(a.href);
  };
  return (
    <main className="vault">
      <h2 className="view-title">Vault — backup, alerts, privacy</h2>
      <section className="card">
        <h3>Export</h3>
        <div className="row">
          <button className="btn" onClick={() => download('waiverdesk-register.csv', toCsv(items), 'text/csv')}>CSV register</button>
          <button className="btn" onClick={() => download('waiverdesk-backup.json',
            serializeBackup(items), 'application/json')}>JSON backup</button>
          <button className="btn" onClick={() => download('waiverdesk-overdue-digest.md',
            overdueDigestMarkdown(items), 'text/markdown')}>Overdue digest (Markdown)</button>
          <button className="btn" onClick={() => download('waiverdesk-overdue-digest.csv',
            overdueDigestCsv(items), 'text/csv')}>Overdue digest (CSV)</button>
          <button className="btn" onClick={onDossierAll}>Printable dossier (full register)</button>
        </div>
        <p className="muted small">CSV/digest exports redact obvious secrets, strip
          non-http(s) evidence links, neutralize spreadsheet formula injection, label
          SAMPLE rows (digest excludes them), and export unknown risk blank — never 0.
          JSON backup is your private restore file (not redacted, so it round-trips) —
          keep it private. History is append-only in the app.</p>
      </section>
      <section className="card">
        <h3>Restore</h3>
        <button className="btn" onClick={() => fileRef.current?.click()}>Restore JSON backup…</button>
        <input ref={fileRef} type="file" accept=".json" hidden onChange={async e => {
          const f = e.target.files?.[0]; e.target.value = ''; if (!f) return;
          try {
            const clean = parseBackup(await f.text());
            if (!confirm(`Replace the current register (${items.length} record(s)) with ${clean.items.length} restored record(s)${clean.dropped ? ` (${clean.dropped} duplicate/invalid dropped)` : ''}${clean.purgedSamples ? ` (${clean.purgedSamples} SAMPLE purged — backup contains real records)` : ''}? Export a backup first if unsure.`)) return;
            onReplace(clean.items);
          } catch { say('That file is not a WaiverDesk (or former WaiverLedger) backup.'); }
        }} />
      </section>
      <KevPanel items={items} kevResult={kevResult} kevBusy={kevBusy} onKevCheck={onKevCheck} />
      <section className="card">
        <h3>Expiry alerts</h3>
        <label><input type="checkbox" checked={notify} onChange={e => setNotify(e.target.checked)} />
          Notify 30 / 14 / 7 / 1 days before expiry (Android app only — browsers and the Windows build cannot schedule background alerts)</label>
        <label className="field">Acting as (recorded in history)
          <input value={actor} onChange={e => setActor(e.target.value)} placeholder="Your name / role" /></label>
      </section>
      <section className="card">
        <h3>Privacy &amp; honest limits</h3>
        <ul className="muted">
          <li>Local-first, no login, no account. No network calls except the two
            checks you press yourself: evidence-link liveness (sends that URL a
            HEAD/GET) and the CISA KEV feed fetch (no register data is sent).
            Data otherwise stays on this device unless you export it.</li>
          <li>Approval recorded here is a <strong>record</strong>, not verified identity or an e-signature.</li>
          <li>Lint flags prompt human review; they are not compliance advice and a clean register is not “audit-ready”.</li>
          <li>Anyone with the unlocked device can edit the register. History timestamps are system UTC; granted/expiry dates are local calendar dates as entered.</li>
          <li>Renamed from WaiverLedger: your existing register and backups carry over unchanged — only the display name changed.</li>
        </ul>
        <div className="row">
          <button className="btn ghost" onClick={onClearSamples}>Clear samples</button>
          <button className="btn danger" onClick={() => { if (confirm('Delete the entire register on this device? Export a backup first if unsure.')) onClearAll(); }}>Clear everything</button>
        </div>
      </section>
    </main>
  );
}

const MATERIAL = ['title', 'policyRef', 'assetScope', 'reason', 'compensatingControls',
  'expiryDate', 'residualLikelihood', 'residualImpact', 'cveIds'] as const;

function Editor({ w: initial, all, actor, onClose, onSave, onDelete, onRenew, act }: {
  w: Waiver; all: Waiver[]; actor: string; onClose: () => void;
  onSave: (w: Waiver) => void; onDelete: (id: string) => void;
  onRenew: (w: Waiver) => void; act: (next: Waiver[]) => void;
}) {
  const [w, setW] = useState(initial);
  const [error, setError] = useState('');
  const [evidenceChecks, setEvidenceChecks] = useState<EvidenceCheck[] | null>(null);
  const [checkingEvidence, setCheckingEvidence] = useState(false);
  useEffect(() => { setW(initial); setError(''); setEvidenceChecks(null); }, [initial]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const set = <K extends keyof Waiver>(k: K, v: Waiver[K]) => setW(prev => ({ ...prev, [k]: v }));
  const flags = lintWaiver(w, all.map(x => x.id === w.id ? w : x));
  const isNew = !all.some(x => x.id === initial.id);

  const save = () => {
    if (!w.title.trim()) { setError('Give the exception a title — what control is waived, where?'); return; }
    if (w.grantedDate && w.expiryDate && w.expiryDate < w.grantedDate) {
      setError('Expiry date is before the granted date. Fix the dates before saving.'); return;
    }
    setError('');
    const cleanEvidence = sanitizeEvidenceLinks(w.evidenceLinks);
    const stripped = w.evidenceLinks.split(/\n+/).map(x => x.trim()).filter(Boolean).length
      - evidenceLinkList({ evidenceLinks: cleanEvidence }).length;
    if (stripped > 0) setError(`${stripped} evidence line(s) stripped — only http/https URLs are kept (javascript:/data:/file: etc. are rejected). Saved without them.`);
    let out = { ...w, evidenceLinks: cleanEvidence, riskScored: riskKnown(w),
      updatedAt: new Date().toISOString() };
    const materialEdit = initial.status === 'approved' && MATERIAL.some(k => initial[k] !== w[k]);
    if (materialEdit) out = { ...out, needsReapproval: true,
      history: [...out.history, { at: new Date().toISOString(), actor: actor || '—',
        note: 'Material edit after approval — re-approval required.' }] };
    else if (!isNew) out = { ...out, history: [...out.history,
      { at: new Date().toISOString(), actor: actor || '—', note: 'Entry edited.' }] };
    else out = { ...out, history: [...out.history,
      { at: new Date().toISOString(), actor: actor || '—', note: 'Entry created.' }] };
    onSave(out);
  };

  // Plain function calls, NOT components: a component defined in render gets
  // a new identity every keystroke and the input remounts, losing focus.
  const F = (label: string, k: keyof Waiver, type = 'text', ph = '') => (
    <label className="field">{label}
      <input type={type} placeholder={ph} value={String(w[k] ?? '')}
        onChange={e => set(k, e.target.value as never)} /></label>
  );
  const Risk = (label: string, k: 'inherentLikelihood' | 'inherentImpact' | 'residualLikelihood' | 'residualImpact') => (
    <label className="field">{label}
      <select value={w[k] ?? ''} onChange={e => set(k,
        (e.target.value === '' ? null : Number(e.target.value)) as never)}>
        <option value="">unknown</option>
        {[1, 2, 3, 4, 5].map(n => <option key={n} value={n}>{n}</option>)}
      </select></label>
  );
  const decide = (fn: (x: Waiver) => Waiver) => {
    if (!actor.trim()) { setError('Set your name (actor) in Review or Vault first — decisions are recorded with who made them.'); return; }
    setError('');
    act(all.map(x => x.id === w.id ? fn({ ...x, ...w, riskScored: riskKnown(w),
      evidenceLinks: sanitizeEvidenceLinks(w.evidenceLinks) }) : x));
  };

  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-label={`Edit ${w.id}`}>
      <div className="sheet">
        <div className="sheet-head">
          <div><span className="mono id">{w.id}</span> <Stamp w={w} />
            {w.renewalOf && <span className="muted small"> renewal of {w.renewalOf}</span>}</div>
          <button className="btn ghost" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="grid2">
          {F('Title', 'title', 'text', 'What control is waived, where?')}
          {F('Policy / control reference', 'policyRef', 'text', 'POL-AC-04 · MFA for remote access')}
          {F('Asset / scope', 'assetScope', 'text', 'Named assets only — not \'all systems\'')}
          {F('Risk owner', 'riskOwner')}
          {F('Requester', 'requester')}
          {F('Approver', 'approver', 'text', 'Must differ from requester & risk owner')}
          {F('Granted date', 'grantedDate', 'date')}
          {F('Expiry date', 'expiryDate', 'date')}
        </div>
        <label className="field">Reason / justification
          <textarea rows={2} value={w.reason} onChange={e => set('reason', e.target.value)} /></label>
        <label className="field">Compensating controls (name control, owner, verification)
          <textarea rows={2} value={w.compensatingControls}
            onChange={e => set('compensatingControls', e.target.value)} /></label>
        <div className="grid4">
          {Risk('Inherent likelihood', 'inherentLikelihood')}
          {Risk('Inherent impact', 'inherentImpact')}
          {Risk('Residual likelihood', 'residualLikelihood')}
          {Risk('Residual impact', 'residualImpact')}
        </div>
        <p className="muted small">Inherent {riskText(inherentScore(w))} →
          residual {riskText(residualScore(w))}. Missing inputs read unknown —
          never low or zero. Scores are yours; the app flags implausible
          combinations, it does not score for you.</p>
        {F('CVE ids (for CISA KEV matching)', 'cveIds', 'text', 'CVE-2026-12345')}
        {!!w.kevCveIds?.length && <p className="error" role="status">KEV-flagged:
          {' '}{w.kevCveIds.join(', ')} (source {w.kevSource ?? 'CISA KEV'},
          checked {w.kevCheckedAt ?? 'unknown'}) — reopened for re-approval.</p>}
        <div className="grid2">
          <label className="field">Status (prefer the decision buttons below — they record actor + date)
            <select value={w.status} onChange={e => set('status', e.target.value as Status)}>
              {STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
            </select></label>
          <label className="field">Evidence links (one http/https URL per line; other schemes are stripped)
            <textarea rows={2} placeholder="https://…" value={w.evidenceLinks}
              onChange={e => set('evidenceLinks', e.target.value)} /></label>
        </div>
        <div className="row">
          <button className="btn small" disabled={checkingEvidence}
            onClick={async () => { setCheckingEvidence(true);
              try { setEvidenceChecks(await checkEvidenceLinks(w)); }
              finally { setCheckingEvidence(false); } }}>
            {checkingEvidence ? 'Checking evidence links…' : 'Check evidence links (HEAD/GET)'}</button>
          <span className="muted small">User-initiated network check. Live, unreachable
            or unknown — a reachable link never approves this waiver.</span>
        </div>
        {evidenceChecks !== null && (evidenceChecks.length === 0
          ? <p className="muted small">No valid http/https evidence links to check — liveness unknown, not a pass.</p>
          : <ul className="flags">{evidenceChecks.map(c => (
              <li key={c.url} className={`flag sev${c.status === 'live' ? 1 : 2}`}>
                <strong>{c.status}</strong> — {c.url}
                {c.httpStatus ? ` (HTTP ${c.httpStatus})` : ''}, checked {c.checkedAt}. {c.detail}</li>))}
            </ul>)}
        <label className="field">Notes
          <textarea rows={2} value={w.notes} onChange={e => set('notes', e.target.value)} /></label>

        {flags.length > 0 && <ul className="flags">
          {flags.map(f => <li key={f.code + f.label} className={`flag sev${f.severity}`}>
            <strong>{f.label}.</strong> {f.detail}</li>)}
        </ul>}

        {error && <p className="error" role="alert">{error}</p>}
        <div className="row wrap">
          <button className="btn primary" onClick={save}>Save entry</button>
          {!isNew && <>
            <button className="btn" onClick={() => {
              if (!actor.trim()) { setError('Set your name (actor) in Review or Vault first — decisions are recorded with who made them.'); return; }
              const merged = { ...w, riskScored: riskKnown(w),
                evidenceLinks: sanitizeEvidenceLinks(w.evidenceLinks) };
              const warns = [
                merged.approver.trim() && merged.requester.trim()
                  && merged.approver.trim().toLowerCase() === merged.requester.trim().toLowerCase()
                  && 'approver equals requester (four-eyes violation)',
                merged.expiryDate && (daysUntil(merged.expiryDate) ?? 0) < 0
                  && 'expiry date is already past, so it will read EXPIRED immediately',
                !merged.approver.trim() && `no approver named — you (${actor}) will be recorded as approver`,
              ].filter(Boolean);
              if (warns.length && !confirm(`Record approval anyway? Note: ${warns.join('; ')}.`)) return;
              setError('');
              act(approveAndSupersede(merged, all.map(x => x.id === w.id ? merged : x), actor));
            }}>Record approval</button>
            <button className="btn" onClick={() => decide(x => rejectWaiver(x, actor))}>Reject</button>
            <button className="btn" onClick={() => onRenew(w)}>Renew…</button>
            <button className="btn ghost" onClick={() => decide(x => closeWaiver(x, actor, todayISO(), 'Withdrawn by requester.', 'withdrawn'))}>Withdraw</button>
            <button className="btn ghost" onClick={() => decide(x => closeWaiver(x, actor, todayISO(), 'Remediated — control now in place.', 'remediated'))}>Remediated</button>
            <button className="btn danger ghost" onClick={() => { if (confirm(`Delete record ${w.id}? Prefer closing with an outcome — deletion erases history.`)) onDelete(w.id); }}>Delete</button>
          </>}
        </div>

        {w.history.length > 0 && (
          <section className="history">
            <h3>History (append-only, system UTC)</h3>
            <ul>{[...w.history].reverse().map((h, i) => (
              <li key={i}><span className="mono small">{h.at.slice(0, 16).replace('T', ' ')}</span>
                {' '}<strong>{h.actor}</strong> — {h.note}</li>))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}

function Dossier({ items, all, onClose }: { items: Waiver[]; all: Waiver[]; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="overlay dossier-overlay" role="dialog" aria-modal="true" aria-label="Audit dossier">
      <div className="sheet dossier">
        <div className="sheet-head no-print">
          <strong>Audit dossier</strong>
          <span className="row">
            <button className="btn primary" onClick={() => window.print()}>Print / save PDF</button>
            <button className="btn ghost" onClick={onClose}>✕</button>
          </span>
        </div>
        <p className="muted small">Generated {new Date().toISOString()} by WaiverDesk (formerly WaiverLedger).
          This dossier records decisions as entered; approval identity is not verified by the app,
          and lint output is not compliance advice.</p>
        {items.map(w => {
          const flags = lintWaiver(w, all);
          return (
            <article key={w.id} className="dossier-entry">
              <div className="entry-top"><span className="mono id">{w.id}</span><Stamp w={w} />
                {w.sample && <span className="sample-tag">SAMPLE</span>}
                {!!w.kevCveIds?.length && <span className="kev-tag">KEV {w.kevCveIds.join(', ')}</span>}</div>
              <h3>{redactSecrets(w.title)}</h3>
              <table className="dossier-table"><tbody>
                {[['Policy / control', w.policyRef], ['Asset / scope', w.assetScope],
                  ['Reason', w.reason], ['Risk owner', w.riskOwner], ['Requester', w.requester],
                  ['Approver', w.approver], ['Granted', w.grantedDate], ['Expiry', w.expiryDate],
                  ['Compensating controls', w.compensatingControls],
                  ['Risk', `inherent ${riskText(inherentScore(w))} → residual ${riskText(residualScore(w))}`],
                  ['CVE ids', extractCveIds(w).join(', ') || '—'],
                  ['CISA KEV', w.kevCveIds?.length
                    ? `MATCH ${w.kevCveIds.join(', ')} (source ${w.kevSource ?? 'CISA KEV'}, checked ${w.kevCheckedAt ?? 'unknown'}) — re-approval required`
                    : 'no match recorded (not a pass — run a KEV check in Review/Vault)'],
                  ['Status', effectiveStatus(w) + (w.outcome ? ` (${w.outcome})` : '')],
                  ['Renewal of', w.renewalOf || '—'],
                  ['Notes', w.notes || '—']].map(([k, v]) => (
                  <tr key={k}><th>{k}</th><td>{redactSecrets(v || '—')}</td></tr>))}
                <tr><th>Evidence</th><td>{evidenceLinkList(w).length
                  ? evidenceLinkList(w).map((url, i) => (
                      // Only sanitized http(s) URLs reach here; display redacts
                      // any token in the query string.
                      <span key={i}><a href={url} target="_blank" rel="noreferrer">{redactSecrets(url)}</a><br /></span>))
                  : '— (no valid http/https evidence link; liveness unknown)'}</td></tr>
              </tbody></table>
              {flags.length > 0 && <ul className="flags">
                {flags.map(f => <li key={f.code + f.label} className={`flag sev${f.severity}`}>
                  <strong>{f.label}.</strong> {f.detail}</li>)}
              </ul>}
              {w.history.length > 0 && <ul className="history-list">
                {w.history.map((h, i) => <li key={i}>
                  <span className="mono small">{h.at}</span> <strong>{h.actor}</strong> — {h.note}</li>)}
              </ul>}
            </article>
          );
        })}
      </div>
    </div>
  );
}

/** Sync Android local notifications with the register. Returns an honest
 *  human message: browsers/Windows cannot schedule background alerts, so
 *  they never claim alerts were scheduled. Samples never alert. */
async function syncNotifications(items: Waiver[], enabled: boolean,
  askPermission: boolean): Promise<string> {
  const due: { title: string; body: string; at: Date; id: number }[] = [];
  let n = 1;
  if (enabled) for (const w of items) {
    if (w.sample || effectiveStatus(w) !== 'approved' || !w.expiryDate) continue;
    for (const days of [30, 14, 7, 1]) {
      const at = new Date(Date.parse(w.expiryDate + 'T09:00:00') - days * 86400000);
      if (at.getTime() > Date.now()) due.push({
        title: `Exception ${w.id} expires in ${days} day(s)`,
        body: `${w.title} — expiry ${w.expiryDate}. Renew, remediate, or close.`,
        at, id: n++ });
    }
  }
  try {
    const { Capacitor } = await import('@capacitor/core');
    if (!Capacitor.isNativePlatform())
      return enabled
        ? 'Alerts noted, but only the Android app can schedule background notifications — this build cannot. Check Review for expiring exceptions.'
        : 'Expiry alerts off.';
    const { LocalNotifications } = await import('@capacitor/local-notifications');
    if (enabled && askPermission) {
      const perm = await LocalNotifications.requestPermissions();
      if (perm.display !== 'granted')
        return 'Notification permission was not granted, so no expiry alerts are scheduled.';
    }
    const pending = await LocalNotifications.getPending();
    if (pending.notifications.length)
      await LocalNotifications.cancel({ notifications: pending.notifications });
    if (due.length) await LocalNotifications.schedule({
      notifications: due.map(d => ({ id: d.id, title: d.title, body: d.body, schedule: { at: d.at } })),
    });
    return enabled ? `${due.length} expiry alert(s) scheduled.` : 'Expiry alerts off; pending alerts cancelled.';
  } catch {
    return enabled
      ? 'Could not schedule expiry alerts on this device.'
      : 'Expiry alerts off.';
  }
}
