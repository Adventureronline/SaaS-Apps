import { useEffect, useMemo, useState } from 'react'
import {
  Answer, Q, State, applyMatch, stale, freshness, expiryLabel, parseQuestions, exportCsv, uid,
  sampleBank, sampleQs, gapText, confidenceLabel, safeUrl, todayIso, mergeQuestions, addAnswerToState,
  coverage, isOverdue, editAnswer, editQuestion, makeBackup, parseBackup, migrateLegacy, makeStarter,
  parseXlsxBytes, buildXlsxBytes, hasSample, DEFAULT_REVIEW_DAYS,
} from './lib'

const load = (k: string, legacy: string, d: any) => {
  try {
    const v = JSON.parse(localStorage.getItem(k) || localStorage.getItem(legacy) || '')
    return Array.isArray(v) ? v : d
  } catch { return d }
}
const FILTERS = [['all', 'All'], ['matched', 'Matched'], ['approved', 'Approved'], ['gap', 'Gaps'], ['unanswered', 'Unanswered'], ['overdue', 'Overdue']] as const
const blankForm = { topic: '', answer: '', evidence: '', owner: '', approvedBy: '', expiresAt: '', keywords: '' }

export default function App() {
  const [tab, setTab] = useState('desk')
  const [state, setState] = useState<State>(() => migrateLegacy({
    bank: load('av-bank', 'al-bank', sampleBank),
    qs: load('av-qs', 'al-qs', sampleQs),
  }))
  const { bank, qs } = state
  const setBank = (b: Answer[]) => setState(s => ({ ...s, bank: b }))
  const setQs = (q: Q[]) => setState(s => ({ ...s, qs: q }))
  const [paste, setPaste] = useState('')
  const [msg, setMsg] = useState('')
  const [filter, setFilter] = useState<string>('all')
  const [search, setSearch] = useState('')
  const [form, setForm] = useState(blankForm)
  const [editQ, setEditQ] = useState<Q | null>(null)
  const [editA, setEditA] = useState<Answer | null>(null)
  const [changedBy, setChangedBy] = useState('')
  const [historyFor, setHistoryFor] = useState<string | null>(null)
  useEffect(() => { localStorage.setItem('av-bank', JSON.stringify(bank)) }, [bank])
  useEffect(() => { localStorage.setItem('av-qs', JSON.stringify(qs)) }, [qs])

  const cov = useMemo(() => coverage(qs, bank), [qs, bank])
  const stats = useMemo(() => ({
    total: qs.filter(q => !q.sample).length,
    sampleQs: qs.filter(q => q.sample).length,
    sampleBank: bank.filter(a => a.sample).length,
    approved: qs.filter(q => !q.sample && q.status === 'approved').length,
    matched: qs.filter(q => q.status === 'matched').length,
    gaps: qs.filter(q => q.status === 'gap').length,
    unanswered: qs.filter(q => q.status === 'unanswered').length,
    overdue: qs.filter(q => isOverdue(q)).length,
    stale: bank.filter(a => stale(a)).length,
  }), [qs, bank])
  const visible = qs.filter(q => filter === 'all' ? true : filter === 'overdue' ? isOverdue(q) : q.status === filter)
  const visibleBank = bank.filter(a => !search || (a.topic + ' ' + a.answer + ' ' + a.keywords).toLowerCase().includes(search.toLowerCase()))

  const runMatch = () => {
    const next = applyMatch(qs, bank)
    setQs(next)
    const m = next.filter(q => q.status === 'matched').length
    const g = next.filter(q => q.status === 'gap').length
    setMsg(`Matched ${m} from the approved vault · ${g} gaps left for humans. Nothing was invented.`)
  }
  const dl = (name: string, data: BlobPart, type = 'text/csv') => {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([data], { type })); a.download = name; a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 4000)
  }
  const importIncoming = (incoming: Q[], label: string) => {
    if (!incoming.length) { setMsg(`No questions found in ${label} — nothing was changed.`); return }
    const r = mergeQuestions(state, incoming)
    setState(r.state)
    setMsg(`${r.added} questions imported from ${label}${r.duplicates ? ` · ${r.duplicates} duplicates skipped` : ''}${r.clearedSample ? ' · SAMPLE vault and questions cleared (first real import)' : ''}. Run matching when ready.`)
  }
  const importQs = () => {
    const parsed = parseQuestions(paste, { source: 'pasted import', importedAt: todayIso() })
    if (!parsed.length) { setMsg('Nothing to import — paste at least one question.'); return }
    importIncoming(parsed, 'paste'); setPaste('')
  }
  const importFile = async (f: File) => {
    try {
      if (/\.xlsx?$/i.test(f.name)) {
        const XLSX = await import('xlsx')
        const parsed = parseXlsxBytes(await f.arrayBuffer(), XLSX, { source: `Excel file: ${f.name}`, importedAt: todayIso() })
        importIncoming(parsed, f.name)
      } else {
        const parsed = parseQuestions(await f.text(), { source: `file: ${f.name}`, importedAt: todayIso() })
        importIncoming(parsed, f.name)
      }
    } catch { setMsg(`Could not read ${f.name} as a questionnaire — nothing was changed. SIG/CAIQ .xlsx and .csv are supported.`) }
  }
  const exportXlsx = async () => {
    const XLSX = await import('xlsx')
    dl('questionnaire-filled.xlsx', buildXlsxBytes(qs, bank, XLSX) as BlobPart,
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    setMsg(hasSample(state)
      ? 'Excel exported. SAMPLE rows are labelled SAMPLE in the Data column and never count toward coverage.'
      : 'Excel exported — answers come only from the approved, in-date vault; gaps carry their reason.')
  }
  const loadStarter = (kind: 'caiq' | 'nist') => {
    importIncoming(makeStarter(kind), kind === 'caiq' ? 'the CAIQ-style starter set' : 'the NIST CSF-style starter set')
    setMsg(prev => prev + ' Starter questions arrive with blank, unapproved answers — they are a checklist, not answers.')
  }
  const addAnswer = () => {
    if (!form.topic.trim() || !form.answer.trim() || !form.approvedBy.trim()) { setMsg('Topic, answer and approver are required — unapproved answers cannot enter the vault.'); return }
    if (form.expiresAt && form.expiresAt < todayIso()) { setMsg('That expiry date is already past — a stale answer can never be matched. Pick a future date.'); return }
    if (form.evidence && !safeUrl(form.evidence)) { setMsg('Evidence must be an http(s) link — other schemes are stripped.'); return }
    const r = addAnswerToState(state, {
      id: uid(), question: form.topic, approvedAt: todayIso(), source: 'manual entry', importedAt: todayIso(), history: [], ...form,
    })
    setState(r.state); setForm(blankForm)
    setMsg(`Approved answer added to the vault.${r.clearedSample ? ' SAMPLE vault and questions cleared (first real answer).' : ''}${form.expiresAt ? '' : ` No expiry set, so it goes stale after the default ${DEFAULT_REVIEW_DAYS}-day review period.`}`)
  }
  const saveEditAnswer = () => {
    if (!editA) return
    if (!editA.topic.trim() || !editA.answer.trim() || !editA.approvedBy.trim()) { setMsg('Topic, answer and approver are required.'); return }
    if (editA.evidence && !safeUrl(editA.evidence)) { setMsg('Evidence must be an http(s) link — other schemes are stripped.'); return }
    const nextBank = editAnswer(bank, editA.id, editA, changedBy.trim() || editA.approvedBy)
    setState({ bank: nextBank, qs: applyMatch(qs, nextBank) })
    setEditA(null); setChangedBy('')
    setMsg('Answer updated in place. Previous wording is kept in its version history, and affected questions were re-checked.')
  }
  const saveEditQuestion = () => {
    if (!editQ) return
    if (!editQ.text.trim()) { setMsg('Question text cannot be empty.'); return }
    setQs(editQuestion(qs, editQ.id, editQ)); setEditQ(null)
    setMsg('Question updated. If the wording changed, its match was cleared — re-run matching.')
  }
  const retire = (id: string) => {
    const nextBank = bank.filter(x => x.id !== id)
    setState({ bank: nextBank, qs: applyMatch(qs, nextBank) })
    setMsg('Answer retired. Any question using it was re-checked — it cannot stay approved on a removed answer.')
  }
  const restore = async (f: File) => {
    try {
      const restored = parseBackup(await f.text())
      setState(restored)
      setMsg(`Restored ${restored.bank.length} answers and ${restored.qs.length} questions from backup (unsafe evidence links stripped).`)
    } catch { setMsg('That file is not a valid QuestDesk backup — nothing was changed.') }
  }

  const evidenceLine = (a: Answer) => safeUrl(a.evidence)
    ? <a href={safeUrl(a.evidence)} target="_blank" rel="noreferrer">{safeUrl(a.evidence)}</a>
    : a.evidence ? 'link removed (not http/https)' : 'none recorded'

  const questionCard = (q: Q) => {
    const a = bank.find(x => x.id === q.answerId)
    const usable = a && !a.sample === !q.sample && !stale(a) && q.status !== 'gap'
    const overdue = isOverdue(q)
    return <article key={q.id} className="q">
      <span className={'stamp ' + q.status}>{q.status}{q.confidence ? ` ${q.confidence}%` : ''}</span>
      <small>{q.section}{q.ref ? ` · ${q.ref}` : ''} {q.sample && <b className="sample">SAMPLE</b>}{q.starter && <b className="sample">STARTER — answer blank until approved</b>}</small>
      <h3>{q.text}</h3>
      <p className="ev">Source: {q.source || 'unknown'} · imported {q.importedAt || 'unknown'}
        {q.assignee ? ` · assignee ${q.assignee}` : ' · unassigned'}
        {q.deadline ? ` · deadline ${q.deadline}` : ' · no deadline'}
        {overdue && <b className="bad"> · OVERDUE</b>}</p>
      {usable ? <>
        <div className="meter" aria-label={`confidence ${q.confidence} percent`}><i style={{ width: q.confidence + '%' }} className={confidenceLabel(q.confidence).toLowerCase()} /></div>
        <p className="conf">{confidenceLabel(q.confidence)} confidence{q.matchedTerms?.length ? <> · matched on {q.matchedTerms.map(t => <code key={t}>{t}</code>)}</> : null}
          {q.ambiguous && <b className="warn"> · close second match — check carefully</b>}</p>
        <p>{a!.answer}</p>
        <p className="ev">Evidence: {evidenceLine(a!)} · approved by {a!.approvedBy} · {expiryLabel(a!)}</p>
      </> : q.status === 'gap' && <p className="bad">{gapText(q)}</p>}
      {q.draftAnswer && <p className="ev"><b>Imported draft (unapproved, never sent as-is):</b> {q.draftAnswer}</p>}
      {editQ?.id === q.id ? <div className="grid">
        <label>Question<input value={editQ.text} onChange={e => setEditQ({ ...editQ, text: e.target.value })} /></label>
        <label>Section<input value={editQ.section} onChange={e => setEditQ({ ...editQ, section: e.target.value })} /></label>
        <label>Assignee<input value={editQ.assignee || ''} onChange={e => setEditQ({ ...editQ, assignee: e.target.value })} placeholder="who owns this?" /></label>
        <label>Deadline<input type="date" value={editQ.deadline || ''} onChange={e => setEditQ({ ...editQ, deadline: e.target.value || undefined })} /></label>
        <div className="row"><button className="primary" onClick={saveEditQuestion}>Save</button>
          <button onClick={() => setEditQ(null)}>Cancel</button></div>
      </div> : <div className="row">
        {q.status === 'matched' && <button className="primary" onClick={() => setQs(qs.map(x => x.id === q.id ? { ...x, status: 'approved' } : x))}>Reviewer approve</button>}
        {q.status !== 'gap' && <button onClick={() => setQs(qs.map(x => x.id === q.id ? { ...x, status: 'gap', answerId: undefined, confidence: 0, gapReason: 'marked-by-reviewer' } : x))}>Mark gap</button>}
        <button onClick={() => setEditQ({ ...q })}>Edit / assign</button>
        <button onClick={() => setQs(qs.filter(x => x.id !== q.id))}>Remove</button>
      </div>}
    </article>
  }

  return <div className="wrap">
    <header><div className="seal" aria-hidden="true"><span>QD</span></div>
      <div><h1>QUESTDESK</h1><p>Customer sends 200 security questions — answer only from the approved vault, with evidence. Never invent.</p></div>
      <nav>{[['desk', 'Desk'], ['bank', 'Answer Vault'], ['review', 'Review'], ['vault', 'Backup']].map(([k, l]) =>
        <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}{k === 'review' && stats.matched + stats.gaps + stats.overdue > 0 ? ` (${stats.matched + stats.gaps + stats.overdue})` : ''}</button>)}</nav>
    </header>
    <div className="rule" />
    <div className="honest"><b>Honest rule:</b> keyword matching against human-approved answers only — no LLM, no generated claims. Stale answers are never matched (no expiry date still goes stale after the default {DEFAULT_REVIEW_DAYS}-day review period), a gap is shown as a gap with its reason, and SAMPLE data is cleared by your first real import or answer and never counts toward coverage.</div>
    {msg && <div className="msg" role="status">{msg}</div>}
    <section className="stats">
      <div><b>{stats.total}</b><span>real questions{stats.sampleQs ? ` (+${stats.sampleQs} SAMPLE, excluded)` : ''}</span></div>
      <div><b className="ok">{stats.approved}</b><span>approved · {cov.pct === null ? 'coverage unknown (no real questions yet)' : `${cov.pct}% ready to send`}</span></div>
      <div><b>{stats.matched}</b><span>matched, awaiting review</span></div>
      <div><b className="bad">{stats.gaps}</b><span>gaps — no approved answer</span></div>
      <div><b className="bad">{stats.overdue}</b><span>overdue assignments</span></div>
      <div><b className="warn">{stats.stale}</b><span>stale / unknown-freshness answers</span></div>
    </section>
    <div className="coverage" aria-hidden="true"><i style={{ width: (cov.pct ?? 0) + '%' }} /></div>

    {tab === 'desk' && <>
      <section className="card"><h2>Import questionnaire</h2>
        <p>Paste one question per line, or CSV <code>Section,Question</code> — or import the customer's Excel file directly (SIG/CAIQ <code>.xlsx</code>, section / assignee / deadline columns recognised; answers in the file are kept only as unapproved drafts). Numbering and duplicates are cleaned up, and re-importing the same file adds nothing twice.</p>
        <textarea rows={5} value={paste} onChange={e => setPaste(e.target.value)} placeholder={'Encryption,Is data encrypted in transit?\nAccess,Do you enforce MFA?'} />
        <div className="row">
          <button className="primary" onClick={importQs}>Import questions</button>
          <label className="file">Import Excel / CSV file<input type="file" accept=".xlsx,.xls,.csv,.txt" onChange={e => { const f = e.target.files?.[0]; if (f) importFile(f); e.target.value = '' }} /></label>
          <button className="primary" onClick={runMatch} disabled={!qs.length || !bank.length}>Match from approved vault</button>
          <button onClick={exportXlsx} disabled={!qs.length}>Export filled questionnaire Excel (.xlsx)</button>
          <button onClick={() => dl('questionnaire-filled.csv', exportCsv(qs, bank))} disabled={!qs.length}>Export CSV</button>
        </div>
        <div className="row">
          <button onClick={() => loadStarter('caiq')}>Load CAIQ-style starter questions</button>
          <button onClick={() => loadStarter('nist')}>Load NIST CSF-style starter questions</button>
        </div>
        <p className="ev">Starter sets are built-in paraphrases in framework style with blank, unapproved answers — a checklist to work through, not official CSA/NIST questionnaires and not sample answers.</p>
        {!bank.length && <p className="bad">The vault is empty — add approved answers in the Answer Vault tab before matching, or load the samples from Backup.</p>}
      </section>
      <div className="row filters">{FILTERS.map(([k, l]) => <button key={k} className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>{l}</button>)}</div>
      {visible.length ? <section className="list">{visible.map(questionCard)}</section>
        : <section className="empty"><h2>{qs.length ? 'Nothing in this view' : 'No questions yet'}</h2>
          <p>{qs.length ? 'Try another filter above.' : 'Paste a customer questionnaire above, import their Excel file, load a starter set, or load the labelled SAMPLE set from the Backup tab.'}</p></section>}
    </>}

    {tab === 'bank' && <>
      <section className="card"><h2>Add approved answer</h2><div className="grid">
        {([['topic', 'Topic'], ['answer', 'Approved answer'], ['evidence', 'Evidence link (https://…)'], ['owner', 'Owner'], ['approvedBy', 'Approved by *'], ['keywords', 'Keywords (space separated)']] as const).map(([k, l]) =>
          <label key={k}>{l}<input value={form[k]} onChange={e => setForm({ ...form, [k]: e.target.value })} /></label>)}
        <label>Expires (blank = stale after {DEFAULT_REVIEW_DAYS}d review policy)<input type="date" value={form.expiresAt} onChange={e => setForm({ ...form, expiresAt: e.target.value })} /></label>
      </div>
        <div className="row"><button className="primary" onClick={addAnswer}>Add to vault</button></div>
      </section>
      <section className="card"><label>Search the vault<input value={search} onChange={e => setSearch(e.target.value)} placeholder="encryption, MFA, backup…" /></label></section>
      {visibleBank.length ? <section className="list">{visibleBank.map(a => {
        const f = freshness(a)
        return <article key={a.id} className="q">
          <span className={'stamp ' + (f === 'stale' || f === 'unknown' ? 'gap' : f === 'expiring' ? 'matched' : 'approved')}>{f === 'unknown' ? 'UNKNOWN FRESHNESS' : f === 'stale' ? 'STALE' : f === 'expiring' ? 'REVIEW SOON' : 'APPROVED'}</span>
          <h3>{a.topic} {a.sample && <small className="sample">SAMPLE</small>}</h3><p>{a.answer}</p>
          <p className="ev">Evidence: {evidenceLine(a)} · owner {a.owner || '—'} · approved by {a.approvedBy} on {a.approvedAt || 'unknown'} · {expiryLabel(a)}</p>
          <p className="ev">Source: {a.source || 'unknown'} · imported {a.importedAt || 'unknown'} · {a.history?.length || 0} previous version{(a.history?.length || 0) === 1 ? '' : 's'}</p>
          {historyFor === a.id && (a.history?.length
            ? <div>{[...a.history].reverse().map((h, i) => <p key={i} className="ev"><b>Previous wording</b> (replaced by {h.changedBy} on {h.changedAt || 'unknown'}, was approved by {h.approvedBy || 'unknown'}): {h.answer}</p>)}</div>
            : <p className="ev">No previous versions — this wording has never been edited.</p>)}
          {editA?.id === a.id ? <div className="grid">
            {([['topic', 'Topic'], ['answer', 'Approved answer'], ['evidence', 'Evidence link (https://…)'], ['owner', 'Owner'], ['approvedBy', 'Approved by *'], ['keywords', 'Keywords']] as const).map(([k, l]) =>
              <label key={k}>{l}<input value={editA[k]} onChange={e => setEditA({ ...editA, [k]: e.target.value })} /></label>)}
            <label>Expires<input type="date" value={editA.expiresAt} onChange={e => setEditA({ ...editA, expiresAt: e.target.value })} /></label>
            <label>Changed by (for version history)<input value={changedBy} onChange={e => setChangedBy(e.target.value)} placeholder="your name" /></label>
            <div className="row"><button className="primary" onClick={saveEditAnswer}>Save (keeps previous wording)</button>
              <button onClick={() => setEditA(null)}>Cancel</button></div>
          </div> : <div className="row">
            <button onClick={() => { setEditA({ ...a }); setChangedBy('') }}>Edit</button>
            <button onClick={() => setHistoryFor(historyFor === a.id ? null : a.id)}>{historyFor === a.id ? 'Hide history' : 'Version history'}</button>
            <button onClick={() => retire(a.id)}>Retire</button>
          </div>}
        </article>
      })}</section>
        : <section className="empty"><h2>{bank.length ? 'No answers match that search' : 'The vault is empty'}</h2>
          <p>{bank.length ? 'Clear the search to see every approved answer.' : 'Add your first human-approved answer above — matching only ever uses what is in here.'}</p></section>}
    </>}

    {tab === 'review' && <>
      <section className="card"><h2>Review queue</h2>
        <p>{stats.matched} matched awaiting reviewer approval · {stats.gaps} gaps need new approved answers · {stats.overdue} overdue assignments · {stats.stale} stale vault answers to re-approve · {stats.unanswered} not yet matched.</p>
        <div className="row"><button className="primary" onClick={runMatch}>Re-run matching</button>
          <button onClick={() => window.print()}>Print questionnaire dossier</button></div>
      </section>
      {stats.overdue > 0 && <section className="card"><h2>Overdue</h2>
        {qs.filter(q => isOverdue(q)).map(q => <p key={q.id}><b>{q.text}</b> — assignee {q.assignee || 'unassigned'}, deadline {q.deadline}, status {q.status}.</p>)}
      </section>}
      {stats.matched + stats.gaps === 0
        ? <section className="empty"><h2>Queue clear</h2><p>{stats.total ? 'Every question is approved or still unanswered — nothing is waiting on a reviewer.' : 'Import a questionnaire on the Desk first.'}</p></section>
        : <section className="list">{qs.filter(q => q.status === 'matched' || q.status === 'gap').map(questionCard)}</section>}
      {stats.stale > 0 && <section className="card"><h2>Stale — re-approve or retire</h2>
        {bank.filter(a => stale(a)).map(a => <p key={a.id}><b>{a.topic}</b> — {expiryLabel(a)} (approved by {a.approvedBy}). It is excluded from matching until re-approved.</p>)}
      </section>}
    </>}

    {tab === 'vault' && <section className="card"><h2>Backup &amp; samples</h2><div className="row">
      <button onClick={() => dl('questdesk-backup.json', JSON.stringify(makeBackup(state), null, 2), 'application/json')}>JSON backup</button>
      <label className="file">Restore<input type="file" accept=".json" onChange={e => { const f = e.target.files?.[0]; if (f) restore(f); e.target.value = '' }} /></label>
      <button onClick={() => { setState({ bank: sampleBank, qs: sampleQs }); setMsg('SAMPLE vault and questionnaire loaded — dates are relative to today, including one stale and one expiring answer. Your first real import or answer clears them automatically.') }}>Load samples</button>
      <button onClick={() => { if (confirm('Clear all questions and vault answers on this device?')) { setState({ bank: [], qs: [] }); setMsg('Cleared. The vault is empty.') } }}>Clear everything</button>
    </div>
      <p>Local-first, no login — data stays on this device. Backup restore is validated and strips unsafe evidence links. Backend companion: Python FastAPI + PostgreSQL in <code>server/</code>.</p>
    </section>}
    <footer>QuestDesk v0.3.0 · approved answers only · gaps stay gaps</footer>
  </div>
}
