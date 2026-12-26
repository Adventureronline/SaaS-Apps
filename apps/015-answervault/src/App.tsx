import { useEffect, useMemo, useState } from 'react'
import { Answer, Q, applyMatch, stale, expiringSoon, expiryLabel, parseQuestions, exportCsv, uid, sampleBank, sampleQs, gapText, confidenceLabel, safeUrl, todayIso } from './lib'

const load = (k: string, legacy: string, d: any) => {
  try {
    const v = JSON.parse(localStorage.getItem(k) || localStorage.getItem(legacy) || '')
    return Array.isArray(v) ? v : d
  } catch { return d }
}
const FILTERS = [['all', 'All'], ['matched', 'Matched'], ['approved', 'Approved'], ['gap', 'Gaps'], ['unanswered', 'Unanswered']] as const

export default function App() {
  const [tab, setTab] = useState('desk')
  const [bank, setBank] = useState<Answer[]>(() => load('av-bank', 'al-bank', sampleBank))
  const [qs, setQs] = useState<Q[]>(() => load('av-qs', 'al-qs', sampleQs))
  const [paste, setPaste] = useState('')
  const [msg, setMsg] = useState('')
  const [filter, setFilter] = useState<string>('all')
  const [search, setSearch] = useState('')
  const [form, setForm] = useState({ topic: '', answer: '', evidence: '', owner: '', approvedBy: '', expiresAt: '', keywords: '' })
  useEffect(() => { localStorage.setItem('av-bank', JSON.stringify(bank)) }, [bank])
  useEffect(() => { localStorage.setItem('av-qs', JSON.stringify(qs)) }, [qs])

  const stats = useMemo(() => ({
    total: qs.length,
    approved: qs.filter(q => q.status === 'approved').length,
    matched: qs.filter(q => q.status === 'matched').length,
    gaps: qs.filter(q => q.status === 'gap').length,
    unanswered: qs.filter(q => q.status === 'unanswered').length,
    stale: bank.filter(a => stale(a)).length,
    soon: bank.filter(a => expiringSoon(a)).length,
  }), [qs, bank])
  const coverage = stats.total ? Math.round(stats.approved / stats.total * 100) : 0
  const visible = qs.filter(q => filter === 'all' || q.status === filter)
  const visibleBank = bank.filter(a => !search || (a.topic + ' ' + a.answer + ' ' + a.keywords).toLowerCase().includes(search.toLowerCase()))

  const runMatch = () => {
    const next = applyMatch(qs, bank)
    setQs(next)
    const m = next.filter(q => q.status === 'matched').length
    const g = next.filter(q => q.status === 'gap').length
    setMsg(`Matched ${m} from the approved vault · ${g} gaps left for humans. Nothing was invented.`)
  }
  const dl = (name: string, text: string, type = 'text/csv') => {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 4000)
  }
  const importQs = () => {
    const parsed = parseQuestions(paste)
    const existing = new Set(qs.map(q => q.text.toLowerCase()))
    const fresh = parsed.filter(q => !existing.has(q.text.toLowerCase()))
    if (!fresh.length) { setMsg(parsed.length ? 'Those questions are already on the desk — duplicates skipped.' : 'Nothing to import — paste at least one question.'); return }
    setQs([...qs, ...fresh]); setPaste(''); setMsg(`${fresh.length} questions imported. Run matching when ready.`)
  }
  const addAnswer = () => {
    if (!form.topic.trim() || !form.answer.trim() || !form.approvedBy.trim()) { setMsg('Topic, answer and approver are required — unapproved answers cannot enter the vault.'); return }
    if (form.expiresAt && form.expiresAt < todayIso()) { setMsg('That expiry date is already past — an expired answer can never be matched. Pick a future date.'); return }
    if (form.evidence && !safeUrl(form.evidence)) { setMsg('Evidence must be an http(s) link.'); return }
    setBank([{ id: uid(), question: form.topic, approvedAt: todayIso(), ...form }, ...bank])
    setForm({ topic: '', answer: '', evidence: '', owner: '', approvedBy: '', expiresAt: '', keywords: '' })
    setMsg('Approved answer added to the vault.')
  }
  const retire = (id: string) => {
    const nextBank = bank.filter(x => x.id !== id)
    setBank(nextBank); setQs(applyMatch(qs, nextBank))
    setMsg('Answer retired. Any question using it was re-checked — it cannot stay approved on a removed answer.')
  }
  const restore = async (f: File) => {
    try {
      const d = JSON.parse(await f.text())
      if (!Array.isArray(d.bank) || !Array.isArray(d.qs)) throw new Error('shape')
      setBank(d.bank); setQs(d.qs); setMsg(`Restored ${d.bank.length} answers and ${d.qs.length} questions from backup.`)
    } catch { setMsg('That file is not a valid AnswerVault backup — nothing was changed.') }
  }

  const questionCard = (q: Q) => {
    const a = bank.find(x => x.id === q.answerId)
    const usable = a && !stale(a) && q.status !== 'gap'
    return <article key={q.id} className="q">
      <span className={'stamp ' + q.status}>{q.status}{q.confidence ? ` ${q.confidence}%` : ''}</span>
      <small>{q.section}</small><h3>{q.text}</h3>
      {usable ? <>
        <div className="meter" aria-label={`confidence ${q.confidence} percent`}><i style={{ width: q.confidence + '%' }} className={confidenceLabel(q.confidence).toLowerCase()} /></div>
        <p className="conf">{confidenceLabel(q.confidence)} confidence{q.matchedTerms?.length ? <> · matched on {q.matchedTerms.map(t => <code key={t}>{t}</code>)}</> : null}
          {q.ambiguous && <b className="warn"> · close second match — check carefully</b>}</p>
        <p>{a.answer}</p>
        <p className="ev">Evidence: {safeUrl(a.evidence) ? <a href={a.evidence} target="_blank" rel="noreferrer">{a.evidence}</a> : a.evidence || 'none recorded'}
          {' '}· approved by {a.approvedBy} · {expiryLabel(a)} ({a.expiresAt || '—'})</p>
      </> : q.status === 'gap' && <p className="bad">{gapText(q)}</p>}
      <div className="row">
        {q.status === 'matched' && <button className="primary" onClick={() => setQs(qs.map(x => x.id === q.id ? { ...x, status: 'approved' } : x))}>Reviewer approve</button>}
        {q.status !== 'gap' && <button onClick={() => setQs(qs.map(x => x.id === q.id ? { ...x, status: 'gap', answerId: undefined, confidence: 0, gapReason: 'marked-by-reviewer' } : x))}>Mark gap</button>}
        <button onClick={() => setQs(qs.filter(x => x.id !== q.id))}>Remove</button>
      </div>
    </article>
  }

  return <div className="wrap">
    <header><div className="seal" aria-hidden="true"><span>AV</span></div>
      <div><h1>ANSWERVAULT</h1><p>Customer sends 200 security questions — answer only from the approved vault, with evidence. Never invent.</p></div>
      <nav>{[['desk', 'Desk'], ['bank', 'Answer Vault'], ['review', 'Review'], ['vault', 'Backup']].map(([k, l]) =>
        <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}{k === 'review' && stats.matched + stats.gaps > 0 ? ` (${stats.matched + stats.gaps})` : ''}</button>)}</nav>
    </header>
    <div className="rule" />
    <div className="honest"><b>Honest rule:</b> keyword matching against human-approved answers only — no LLM, no generated claims. Expired answers are never matched, and a gap is shown as a gap with its reason.</div>
    {msg && <div className="msg" role="status">{msg}</div>}
    <section className="stats">
      <div><b>{stats.total}</b><span>questions</span></div>
      <div><b className="ok">{stats.approved}</b><span>approved · {coverage}% ready to send</span></div>
      <div><b>{stats.matched}</b><span>matched, awaiting review</span></div>
      <div><b className="bad">{stats.gaps}</b><span>gaps — no approved answer</span></div>
      <div><b className="warn">{stats.stale}</b><span>expired answers</span></div>
      <div><b>{stats.soon}</b><span>expiring ≤30d</span></div>
    </section>
    <div className="coverage" aria-hidden="true"><i style={{ width: coverage + '%' }} /></div>

    {tab === 'desk' && <>
      <section className="card"><h2>Import questionnaire</h2>
        <p>Paste one question per line, or CSV <code>Section,Question</code>. Numbering and duplicates are cleaned up.</p>
        <textarea rows={5} value={paste} onChange={e => setPaste(e.target.value)} placeholder={'Encryption,Is data encrypted in transit?\nAccess,Do you enforce MFA?'} />
        <div className="row">
          <button className="primary" onClick={importQs}>Import questions</button>
          <button className="primary" onClick={runMatch} disabled={!qs.length || !bank.length}>Match from approved vault</button>
          <button onClick={() => dl('questionnaire-filled.csv', exportCsv(qs, bank))} disabled={!qs.length}>Export filled questionnaire CSV</button>
        </div>
        {!bank.length && <p className="bad">The vault is empty — add approved answers in the Answer Vault tab before matching, or load the samples from Backup.</p>}
      </section>
      <div className="row filters">{FILTERS.map(([k, l]) => <button key={k} className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>{l}</button>)}</div>
      {visible.length ? <section className="list">{visible.map(questionCard)}</section>
        : <section className="empty"><h2>{qs.length ? 'Nothing in this view' : 'No questions yet'}</h2>
          <p>{qs.length ? 'Try another filter above.' : 'Paste a customer questionnaire above, or load the labelled SAMPLE set from the Backup tab to see matching, gaps and expired answers in action.'}</p></section>}
    </>}

    {tab === 'bank' && <>
      <section className="card"><h2>Add approved answer</h2><div className="grid">
        {([['topic', 'Topic'], ['answer', 'Approved answer'], ['evidence', 'Evidence link (https://…)'], ['owner', 'Owner'], ['approvedBy', 'Approved by *'], ['keywords', 'Keywords (space separated)']] as const).map(([k, l]) =>
          <label key={k}>{l}<input value={form[k]} onChange={e => setForm({ ...form, [k]: e.target.value })} /></label>)}
        <label>Expires<input type="date" value={form.expiresAt} onChange={e => setForm({ ...form, expiresAt: e.target.value })} /></label>
      </div>
        <div className="row"><button className="primary" onClick={addAnswer}>Add to vault</button></div>
      </section>
      <section className="card"><label>Search the vault<input value={search} onChange={e => setSearch(e.target.value)} placeholder="encryption, MFA, backup…" /></label></section>
      {visibleBank.length ? <section className="list">{visibleBank.map(a => <article key={a.id} className="q">
        <span className={'stamp ' + (stale(a) ? 'gap' : expiringSoon(a) ? 'matched' : 'approved')}>{stale(a) ? 'EXPIRED' : expiringSoon(a) ? 'EXPIRING' : 'APPROVED'}</span>
        <h3>{a.topic} {a.sample && <small className="sample">SAMPLE</small>}</h3><p>{a.answer}</p>
        <p className="ev">Evidence: {a.evidence || 'none'} · owner {a.owner || '—'} · approved by {a.approvedBy} on {a.approvedAt} · {expiryLabel(a)}</p>
        <button onClick={() => retire(a.id)}>Retire</button>
      </article>)}</section>
        : <section className="empty"><h2>{bank.length ? 'No answers match that search' : 'The vault is empty'}</h2>
          <p>{bank.length ? 'Clear the search to see every approved answer.' : 'Add your first human-approved answer above — matching only ever uses what is in here.'}</p></section>}
    </>}

    {tab === 'review' && <>
      <section className="card"><h2>Review queue</h2>
        <p>{stats.matched} matched awaiting reviewer approval · {stats.gaps} gaps need new approved answers · {stats.stale} expired vault answers to re-approve · {stats.unanswered} not yet matched.</p>
        <div className="row"><button className="primary" onClick={runMatch}>Re-run matching</button>
          <button onClick={() => window.print()}>Print questionnaire dossier</button></div>
      </section>
      {stats.matched + stats.gaps === 0
        ? <section className="empty"><h2>Queue clear</h2><p>{stats.total ? 'Every question is approved or still unanswered — nothing is waiting on a reviewer.' : 'Import a questionnaire on the Desk first.'}</p></section>
        : <section className="list">{qs.filter(q => q.status === 'matched' || q.status === 'gap').map(questionCard)}</section>}
      {stats.stale > 0 && <section className="card"><h2>Expired — re-approve or retire</h2>
        {bank.filter(a => stale(a)).map(a => <p key={a.id}><b>{a.topic}</b> — {expiryLabel(a)} (approved by {a.approvedBy}). It is excluded from matching until re-approved.</p>)}
      </section>}
    </>}

    {tab === 'vault' && <section className="card"><h2>Backup &amp; samples</h2><div className="row">
      <button onClick={() => dl('answervault-backup.json', JSON.stringify({ bank, qs }, null, 2), 'application/json')}>JSON backup</button>
      <label className="file">Restore<input type="file" accept=".json" onChange={e => { const f = e.target.files?.[0]; if (f) restore(f); e.target.value = '' }} /></label>
      <button onClick={() => { setBank(sampleBank); setQs(sampleQs); setMsg('SAMPLE vault and questionnaire loaded — dates are relative to today, including one expired and one expiring answer.') }}>Load samples</button>
      <button onClick={() => { if (confirm('Clear all questions and vault answers on this device?')) { setBank([]); setQs([]); setMsg('Cleared. The vault is empty.') } }}>Clear everything</button>
    </div>
      <p>Local-first, no login — data stays on this device. Backend companion: Python FastAPI + PostgreSQL in <code>server/</code>.</p>
    </section>}
    <footer>AnswerVault v0.2.0 · approved answers only · gaps stay gaps</footer>
  </div>
}
