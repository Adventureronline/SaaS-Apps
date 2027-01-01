import { useEffect, useState } from 'react';
import {
  VERSION, Control, Status, Suggestion, sample, blank, score, gaps, grade, counts,
  categoryScores, isOverdue, parseImport, toCsv, validDomain, emailVerdict, dmarcVerdict,
  spfVerdict, caaVerdict, mtaStsVerdict, dnssecVerdict, headersVerdict, tlsVerdict,
  resolveDmarc, DnsAnswer, isSample, updateControl, freshness, contribution,
  assessmentSummary, makeBackup, parseBackup, addSnapshot, Snapshot, sanitizeControl,
  attachSuggestion, confirmSuggestion, dismissSuggestion,
} from './lib';

const KEY = 'shieldscore-v1';
const STATUSES: Status[] = ['yes', 'partial', 'no', 'unknown'];

/** Merge stored rows onto the current control list so a stale/corrupt
 *  save can never crash the app or drop a control. */
function loadControls(): Control[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (!Array.isArray(raw) || !raw.length) return sample();
    return blank().map(base => sanitizeControl(base, raw.find((r: any) => r?.id === base.id)));
  } catch { return sample(); }
}
function loadSnaps(): Snapshot[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY + '-snap') || '[]');
    return Array.isArray(raw) ? raw.filter((x: any) => /^\d{4}-\d{2}-\d{2}$/.test(x?.date ?? '') && Number.isFinite(x?.score)) : [];
  } catch { return []; }
}

const DNS_TYPES: Record<string, number> = { TXT: 16, CAA: 257, DNSKEY: 48 };
async function doh(name: string, type = 'TXT'): Promise<DnsAnswer> {
  const r = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=${type}`, { headers: { accept: 'application/dns-json' } });
  if (!r.ok) throw new Error(`DNS-over-HTTPS HTTP ${r.status}`);
  const j = await r.json();
  if (j.TC) return { status: -1, txt: [], records: [], ad: !!j.AD }; // truncated: unknown, not missing
  const answers = (j.Answer || []).filter((a: any) => a.type === DNS_TYPES[type]).map((a: any) => String(a.data));
  return { status: typeof j.Status === 'number' ? j.Status : -1, txt: answers, records: answers, ad: !!j.AD };
}
const dohSafe = async (name: string, type = 'TXT'): Promise<DnsAnswer> => {
  try { return await doh(name, type); } catch { return { status: -1, txt: [], records: [] }; }
};

export default function App() {
  const [cs, setCs] = useState<Control[]>(loadControls);
  const [snaps, setSnaps] = useState<Snapshot[]>(loadSnaps);
  const [tab, setTab] = useState('Overview');
  const [domain, setDomain] = useState('');
  const [msg, setMsg] = useState('');
  const [checking, setChecking] = useState(false);
  const [filter, setFilter] = useState<'all' | Status>('all');
  useEffect(() => { localStorage.setItem(KEY, JSON.stringify(cs)); }, [cs]);
  useEffect(() => { localStorage.setItem(KEY + '-snap', JSON.stringify(snaps)); }, [snaps]);

  const today = new Date().toISOString().slice(0, 10);
  const s = score(cs, today), g = gaps(cs, today), n = counts(cs);
  const summary = assessmentSummary(cs, today);
  const sampleData = isSample(cs);
  const allUnknown = s === null;
  const dmarc = cs.find(c => c.id === 'dmarc')!;
  const upd = (id: string, p: Partial<Control>) => {
    if (sampleData) setMsg('First real edit: SAMPLE data cleared — the other controls are now unknown until you assess them.');
    setCs(prev => updateControl(prev, id, p));
  };

  async function checkAutoEvidence() {
    const d = validDomain(domain);
    if (!d) { setMsg('Enter a valid domain first, e.g. yourcompany.com — nothing was checked.'); return; }
    setChecking(true); setMsg(`Checking ${d} live (DMARC/SPF, CAA, MTA-STS, DNSSEC, TLS/headers)…`);
    const checkedAt = new Date().toISOString();
    const srcDns = 'live DNS via Cloudflare DNS-over-HTTPS';
    const [{ answer: dmarcAns, inheritedFrom }, spfAns, caaAns, mtaAns, dnskeyAns, https] = await Promise.all([
      resolveDmarc(d, name => dohSafe(name)).catch(() => ({ answer: { status: -1, txt: [] } as DnsAnswer, inheritedFrom: null })),
      dohSafe(d), dohSafe(d, 'CAA'), dohSafe(`_mta-sts.${d}`), dohSafe(d, 'DNSKEY'),
      (async () => {
        try {
          const r = await fetch(`https://${d}/`, { credentials: 'omit', signal: AbortSignal.timeout(8000) });
          const headers: Record<string, string> = {};
          r.headers.forEach((v, k) => { headers[k] = v; });
          return { ok: true, headers };
        } catch { return { ok: false, headers: {} as Record<string, string> }; } // CORS/offline/TLS: unknown, never fail
      })(),
    ]);
    const email = emailVerdict(dmarcAns, spfAns);
    const detail = inheritedFrom ? `${email.detail} (DMARC inherited from ${inheritedFrom})` : email.detail;
    const item = (id: string, label: string, v: { status: Status; detail: string }, source = srcDns) =>
      ({ id, label, status: v.status, detail: v.detail, source, checkedAt });
    const suggestion: Suggestion = {
      status: email.status, detail, source: `${srcDns} + HTTPS headers fetch (${d})`, checkedAt,
      items: [
        item('dmarc', 'DMARC', dmarcVerdict(dmarcAns)),
        item('spf', 'SPF', spfVerdict(spfAns)),
        item('caa', 'CAA', caaVerdict(caaAns)),
        item('mta-sts', 'MTA-STS', mtaStsVerdict(mtaAns)),
        item('dnssec', 'DNSSEC', dnssecVerdict(dnskeyAns)),
        item('tls', 'TLS', tlsVerdict(https), `HTTPS fetch of https://${d}/ (browser TLS validation)`),
        item('headers', 'Security headers', headersVerdict(https), `HTTPS fetch of https://${d}/ (CORS-readable headers only)`),
      ],
    };
    // Suggestion only: a human attestation is never overwritten silently.
    // A first live check still auto-clears SAMPLE data.
    setCs(prev => attachSuggestion(prev, 'dmarc', suggestion));
    setMsg(`Auto-evidence for ${d} is ready as a SUGGESTION below — your current Email answer was not changed. Confirm it to apply, or dismiss it.${sampleData ? ' SAMPLE data was cleared by this first live check.' : ''}`);
    setChecking(false);
  }

  function download(name: string, text: string, type: string) {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const a = document.createElement('a'); a.href = url; a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function snapshot() {
    if (s === null) { setMsg('Not assessed yet — no snapshot recorded. Assess at least one control first; unknown is not a 0 score.'); return; }
    if (sampleData) { setMsg('SAMPLE data — no snapshot recorded. Replace it with your own answers first.'); return; }
    setSnaps(prev => addSnapshot(prev, today, s));
    setMsg(`Snapshot recorded for ${today}: ${s}/100 (same-day snapshot is replaced, not duplicated).`);
  }

  const suggestionPanel = dmarc.suggestion && <div className="suggestion" role="note">
    <h3>Suggested auto-evidence — Email DMARC/SPF: {dmarc.suggestion.status.toUpperCase()}</h3>
    <p>{dmarc.suggestion.detail}</p>
    <ul>{dmarc.suggestion.items.map(i =>
      <li key={i.id}><b>{i.label}: {i.status}</b> — {i.detail}<br />
        <small>Source: {i.source} · checked {i.checkedAt}</small></li>)}</ul>
    <p className="hint">Your current answer ({dmarc.status}) is unchanged until you confirm. Confirming replaces it with this suggestion and dates the evidence today.</p>
    <div className="row">
      <button onClick={() => { setCs(prev => confirmSuggestion(prev, 'dmarc')); setMsg('Auto-evidence confirmed and applied to the Email control, with source and checked-at recorded.'); }}>Confirm &amp; apply suggestion</button>
      <button onClick={() => { setCs(prev => dismissSuggestion(prev, 'dmarc')); setMsg('Suggestion dismissed — your answer is unchanged.'); }}>Dismiss</button>
    </div>
  </div>;

  return <div className="wrap">
    <header>
      <div className="shield" aria-hidden="true">🛡</div>
      <div><h1>SHIELDSCORE</h1><p>Small-business security posture — score with evidence, fix first what matters.</p></div>
      <nav>{['Overview', 'Controls', 'Plan', 'Data'].map(t =>
        <button key={t} className={tab === t ? 'on' : ''} aria-pressed={tab === t} onClick={() => setTab(t)}>{t}</button>)}</nav>
    </header>

    {sampleData && <div className="banner" role="note">
      <b>SAMPLE DATA</b> — a fictional 42-person firm, every row labelled SAMPLE. Your first real edit, import or live check clears it automatically.
      <span className="banner-actions">
        <button onClick={() => { setCs(blank()); setMsg('Started fresh: nothing assessed yet — score is “not assessed”, not 0.'); }}>Start fresh (not assessed)</button>
      </span>
    </div>}
    {msg && <p className="msg" role="status">{msg}</p>}

    {tab === 'Overview' && <>
      <section className="hero">
        <div className="score">
          <div className="ring" style={{ background: `conic-gradient(#2ee6a8 ${(s ?? 0) * 3.6}deg, #23405f 0deg)` }}>
            <div className="ring-in"><b>{s ?? '—'}</b><span>{s === null ? 'not assessed' : '/100'}</span></div>
          </div>
          <p className="grade">{grade(s)}</p>
          <small>Weighted: yes = full, partial = half, no = 0. Unknown = not assessed (never a pass or fail);
            {' '}{summary.assessedWeight}/{summary.totalWeight} pts of weight assessed
            {summary.unknownWeight > 0 && s !== null ? `, ${summary.unknownWeight} pts still unknown` : ''}.
            Evidence older than 12 months is stale and counts half until re-verified; undated evidence has unknown freshness and also counts half.</small>
          {(summary.stale > 0 || summary.unknownFreshness > 0) &&
            <p className="overdue">{summary.stale > 0 ? `${summary.stale} stale (needs re-verify) ` : ''}{summary.unknownFreshness > 0 ? `${summary.unknownFreshness} undated (freshness unknown)` : ''}</p>}
          <div className="counts">
            <span className="yes">● {n.yes} yes</span><span className="partial">● {n.partial} partial</span>
            <span className="no">● {n.no} no</span><span className="unknown">● {n.unknown} unknown</span>
          </div>
        </div>
        <div>
          <h2>Fix first</h2>
          {allUnknown
            ? <p className="empty">Not assessed yet — there is no score, and that is not the same as scoring 0. Open <b>Controls</b> and answer honestly; unknown is never counted as a pass or a fail.</p>
            : g.length === 0
              ? <p className="empty">All 10 controls are “yes” with fresh evidence. Keep the evidence current and re-check after changes.</p>
              : g.slice(0, 4).map(c => <p key={c.id} className="fixrow">
                  <b>{c.name}</b> <span className="lost">{c.status === 'unknown' ? `up to −${c.lost} pts unassessed` : `−${c.lost} pts`}</span>
                  {c.freshness === 'stale' && <span className="overdue"> STALE EVIDENCE — re-verify</span>}
                  {c.freshness === 'unknown' && (c.status === 'yes' || c.status === 'partial') && <span className="overdue"> UNDATED EVIDENCE</span>}<br />
                  {c.fix} · {c.owner || 'no owner yet'}{c.due ? ` · due ${c.due}` : ''}{isOverdue(c, today) && <span className="overdue"> OVERDUE</span>}
                </p>)}
          <h3>By category</h3>
          {categoryScores(cs, today).map(c => <div key={c.category} className="catbar">
            <span>{c.category}</span>
            <div className="bar"><i style={{ width: `${c.score ?? 0}%` }} /></div>
            <b>{c.score ?? '—'}</b>
          </div>)}
          <p className="hint">“—” = category not assessed, not 0.</p>
        </div>
        <div>
          <h2>Trend</h2>
          {snaps.length
            ? <>{snaps.slice(-8).map(x => <div key={x.date} className="catbar"><span>{x.date}</span>
                <div className="bar"><i style={{ width: `${x.score}%` }} /></div><b>{x.score}</b></div>)}
              {snaps.length > 1 && <p className="delta">{snaps[snaps.length - 1].score - snaps[0].score >= 0 ? '+' : ''}{snaps[snaps.length - 1].score - snaps[0].score} since {snaps[0].date}</p>}</>
            : <p className="empty">No snapshots yet. Record one after each review to see the trend.</p>}
          <button onClick={snapshot} disabled={s === null || sampleData}>
            {s === null ? 'Record snapshot (not assessed yet)' : sampleData ? 'Record snapshot (sample data)' : `Record snapshot (${s}/100)`}</button>
        </div>
      </section>
      <section className="card">
        <h2>Live auto-evidence check (your domain)</h2>
        <p className="hint">Queries public DNS via Cloudflare DNS-over-HTTPS (DMARC, SPF, CAA, MTA-STS, DNSSEC) and tries an HTTPS fetch for TLS/security headers where CORS allows.
          Results arrive as a <b>suggestion you confirm</b> — they never overwrite your answer silently. Any lookup/fetch that fails is <b>unknown</b>, never reported as missing or failed.</p>
        <div className="row">
          <input aria-label="Domain to check" placeholder="yourcompany.com" value={domain}
            onChange={e => setDomain(e.target.value)} onKeyDown={e => e.key === 'Enter' && checkAutoEvidence()} />
          <button onClick={checkAutoEvidence} disabled={checking}>{checking ? 'Checking…' : 'Check domain live'}</button>
        </div>
        {suggestionPanel}
      </section>
    </>}

    {tab === 'Controls' && <>
      <p className="hint">Framework refs are an indicative mapping to Cyber Essentials themes and NIST CSF 2.0 categories — not certification, and ShieldScore confers neither.
        Evidence rule: dated within 12 months = fresh (full points); older = stale, needs re-verify (half points); no/invalid date = freshness unknown (half points).</p>
      <div className="row filters" role="group" aria-label="Filter controls by status">
        {(['all', ...STATUSES] as const).map(f =>
          <button key={f} className={filter === f ? 'on' : ''} aria-pressed={filter === f} onClick={() => setFilter(f)}>
            {f === 'all' ? `All (${cs.length})` : `${f} (${n[f]})`}</button>)}
      </div>
      <section className="grid">
        {cs.filter(c => filter === 'all' || c.status === filter).map(c => {
          const fr = freshness(c, today);
          return <article key={c.id} className="card">
            <span className={'stamp ' + c.status}>{c.status.toUpperCase()}</span>
            <h3>{c.name}</h3>
            <p className="meta">{c.category} · weight {c.weight} pts · counts {contribution(c, today)}/{c.weight} pts
              {c.source === 'SAMPLE' ? ' · SAMPLE' : ` · source: ${c.source}`}
              {isOverdue(c, today) && <span className="overdue"> · OVERDUE</span>}</p>
            <p className="meta">Cyber Essentials (indicative): {c.cyberEssentials}<br />NIST CSF (indicative): {c.nistCsf}</p>
            <p className="meta">{c.status === 'unknown'
              ? 'Not assessed — unknown is neither a pass nor a fail.'
              : fr === 'fresh' ? `Evidence fresh (${c.evidenceDate}).`
              : fr === 'stale' ? `STALE evidence (${c.evidenceDate}, over 12 months) — needs re-verify; counts half.`
              : 'Evidence date unknown — freshness unknown (not fresh); counts half until dated.'}
              {c.checkedAt ? ` Last checked/edited ${c.checkedAt}.` : ''}</p>
            <label>Status
              <select value={c.status} onChange={e => upd(c.id, { status: e.target.value as Status })}>
                {STATUSES.map(x => <option key={x} value={x}>{x}</option>)}
              </select></label>
            <label>Evidence
              <input placeholder="What proves it? e.g. MFA enforced 42/42 mailboxes" value={c.evidence}
                onChange={e => upd(c.id, { evidence: e.target.value })} /></label>
            <div className="row">
              <label>Evidence date<input type="date" value={c.evidenceDate} onChange={e => upd(c.id, { evidenceDate: e.target.value })} /></label>
              <label>Owner<input placeholder="Owner" value={c.owner} onChange={e => upd(c.id, { owner: e.target.value })} /></label>
              <label>Due<input type="date" value={c.due} onChange={e => upd(c.id, { due: e.target.value })} /></label>
            </div>
            <p className="fix">Fix: {c.fix}</p>
            {c.id === 'dmarc' && suggestionPanel}
          </article>;
        })}
        {cs.every(c => filter !== 'all' && c.status !== filter) &&
          <p className="empty">No controls with status “{filter}”.</p>}
      </section>
    </>}

    {tab === 'Plan' && <section className="card print">
      <h2>Board report — posture {s === null ? 'not assessed' : `${s}/100 (${grade(s)})`}</h2>
      <p>Generated {today}{sampleData ? ' from SAMPLE data' : ''}. Self-assessed with evidence notes; not a certification or audit.
        Framework mapping is indicative only. {' '}{n.yes} yes · {n.partial} partial · {n.no} no · {n.unknown} unknown (not assessed).
        Evidence over 12 months old is stale and counts half; undated evidence has unknown freshness and counts half.</p>
      {g.length === 0
        ? <p className="empty">No gaps — all 10 controls are “yes” with fresh evidence.</p>
        : <div className="tablewrap"><table>
            <thead><tr><th>Gap</th><th>Status</th><th>Lost</th><th>Evidence</th><th>Fix</th><th>Owner</th><th>Due</th></tr></thead>
            <tbody>{g.map(c => <tr key={c.id}>
              <td>{c.name}<br /><small>CE: {c.cyberEssentials} · NIST CSF: {c.nistCsf} (indicative)</small></td>
              <td className={c.status}>{c.status === 'unknown' ? 'unknown (not assessed)' : c.status}</td>
              <td>{c.status === 'unknown' ? `up to ${c.lost}` : c.lost}</td>
              <td>{c.evidenceDate ? `${c.evidenceDate} (${c.freshness})` : 'undated (freshness unknown)'}</td>
              <td>{c.fix}</td><td>{c.owner || '—'}</td>
              <td>{c.due || '—'}{isOverdue(c, today) && <span className="overdue"> OVERDUE</span>}</td>
            </tr>)}</tbody></table></div>}
      <button onClick={() => window.print()}>Print board report</button>
    </section>}

    {tab === 'Data' && <section className="card">
      <h2>Evidence import / export / backup</h2>
      <p>Import a CSV/JSON export — rows are matched by control <code>id</code> (mfa, backup, patch, edr, dmarc, passwords, training, access, encryption, incident) or exact control name;
        duplicate rows for one control collapse (last wins), so re-importing never double-counts. The first real import clears SAMPLE data before merging.
        Unrecognised status wording is left unchanged, never guessed; a missing <code>evidence_date</code> stays undated (freshness unknown), never fabricated.
        A ShieldScore JSON backup file restores controls + snapshots exactly (round-trip).</p>
      <input type="file" accept=".csv,.json,text/csv,application/json" aria-label="Import evidence or restore backup file"
        onChange={async e => {
          const f = e.target.files?.[0]; if (!f) return;
          const text = await f.text();
          let peek: any = null;
          try { peek = JSON.parse(text); } catch { /* CSV */ }
          if (peek && (peek.app === 'ShieldScore' || Array.isArray(peek.snaps))) {
            const restored = parseBackup(text);
            if (restored) {
              setCs(restored.cs); setSnaps(restored.snaps);
              setMsg(`Restored backup ${f.name}: ${restored.cs.length} controls, ${restored.snaps.length} snapshots${restored.sample ? ' (SAMPLE data, labelled)' : ''}.`);
            } else setMsg(`${f.name} looks like a backup but could not be restored — nothing changed.`);
          } else {
            const r = parseImport(text, cs);
            if (r.matched) setCs(r.updated);
            setMsg(r.matched
              ? `Imported ${f.name}: ${r.matched} of ${cs.length} controls matched and updated${r.duplicates ? `, ${r.duplicates} duplicate row(s) collapsed` : ''}${r.purgedSample ? '; SAMPLE data cleared first' : ''}.`
              : `Imported ${f.name}: 0 controls matched — check the id column. Nothing changed.`);
          }
          e.target.value = '';
        }} />
      <div className="row">
        <button onClick={() => download(sampleData ? 'shieldscore-sample.csv' : 'shieldscore.csv', toCsv(cs, today), 'text/csv')}>Export CSV{sampleData ? ' (SAMPLE, labelled)' : ''}</button>
        <button onClick={() => download('shieldscore-backup.json', JSON.stringify(makeBackup(cs, snaps), null, 2), 'application/json')}>JSON backup</button>
        <button onClick={() => { setCs(sample()); setMsg('Sample data loaded — every row labelled SAMPLE, dates relative to today.'); }}>Load sample</button>
        <button onClick={() => { setCs(blank()); setSnaps([]); setMsg('Cleared: not assessed, snapshots removed.'); }}>Clear all (start fresh)</button>
      </div>
      <p className="hint">CSV export is formula-neutralised, obvious secrets are redacted, and SAMPLE rows are labelled in the file. Everything stays on this device (local storage) unless you export it.</p>
    </section>}

    <footer>ShieldScore v{VERSION} · Local-first. Score is a transparent self-assessment aid, not compliance certification; framework mapping is indicative only. Optional backend: Python FastAPI + PostgreSQL in <code>server/</code>.</footer>
  </div>;
}
