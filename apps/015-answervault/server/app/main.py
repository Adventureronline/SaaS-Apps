"""QuestDesk companion API v0.3.0: approved-answer matching only. No LLM.

Stale answers are never matched; gaps stay gaps and carry a reason. An answer
with no expiry date goes stale after the default 365-day review period from
approval (never approved forever); unknown freshness is never a pass.
Matching mirrors src/lib.ts: stemming/synonyms, transit-vs-rest conflict
guard, one-shared-word confidence cap, ambiguity cap. XLSX import/export,
starter sets and sample handling live in the app (src/lib.ts).
"""
import json, os, re, sqlite3, uuid
from datetime import date, timedelta

DEFAULT_REVIEW_DAYS = 365
VERSION = "0.3.0"
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

app = FastAPI(title="QuestDesk API", description="Approved-answer vault matching. No LLM, expired answers never matched, gaps stay gaps.")
DB = os.environ.get("SQLITE_PATH", "/tmp/questdesk.db")
STOP = set("do you your the a an is are have has how what when where which who with for and or to of in on at by we our us it this that be been can could please describe provide list state does did will would should there their they them from into about any all each per via within often used using use required require perform performed ensure maintain conduct handle receive enforce enforced support supported".split())
SYN = {"encrypted": "encrypt", "encryption": "encrypt", "encrypting": "encrypt",
       "authentication": "auth", "authenticate": "auth", "authenticated": "auth",
       "multifactor": "mfa", "backups": "backup", "restores": "restore",
       "certification": "certified", "certifications": "certified",
       "employees": "employee", "customers": "customer", "hosted": "hosting",
       "hosts": "hosting", "geographically": "location",
       "vulnerabilities": "vulnerability", "scanning": "scan", "scans": "scan",
       "patching": "patch", "patches": "patch", "subprocessors": "subprocessor",
       "processors": "subprocessor", "policies": "policy", "controls": "control",
       "keys": "key", "logs": "log", "rights": "right", "reviews": "review",
       "assessments": "assessment", "findings": "finding"}
CONFLICTS = [("transit", "rest"), ("rest", "transit")]


def db():
    c = sqlite3.connect(DB); c.row_factory = sqlite3.Row
    c.executescript(
        "CREATE TABLE IF NOT EXISTS answers(id TEXT PRIMARY KEY,topic TEXT,question TEXT,answer TEXT,evidence TEXT,owner TEXT,approved_by TEXT,approved_at TEXT,expires_at TEXT,keywords TEXT);"
        "CREATE TABLE IF NOT EXISTS questions(id TEXT PRIMARY KEY,text TEXT,section TEXT,status TEXT,answer_id TEXT,confidence INTEGER DEFAULT 0,gap_reason TEXT,matched_terms TEXT);")
    for table, extra in (("questions", ("gap_reason", "matched_terms", "assignee", "deadline", "source", "imported_at")),
                         ("answers", ("source", "imported_at", "history"))):
        cols = [r[1] for r in c.execute(f"PRAGMA table_info({table})")]
        for col in extra:
            if col not in cols:
                c.execute(f"ALTER TABLE {table} ADD COLUMN {col} TEXT")
    return c


class AnswerIn(BaseModel):
    topic: str; answer: str; evidence: str = ""; owner: str = ""
    approved_by: str; expires_at: str = ""; keywords: str = ""; question: str = ""


class QIn(BaseModel):
    text: str; section: str = "General"; assignee: str = ""; deadline: str = ""
    source: str = "api"; draft_answer: str = ""


class AnswerEdit(BaseModel):
    topic: str; answer: str; evidence: str = ""; owner: str = ""
    approved_by: str; expires_at: str = ""; keywords: str = ""
    changed_by: str = "unknown"


def stem(w):
    if w in SYN: return SYN[w]
    s = w
    for suf in ("ing", "ed", "es", "s"):
        if len(s) > 5 and s.endswith(suf):
            s = s[:-len(suf)]; break
    return SYN.get(s, s)


def tokens(s):
    s = re.sub(r"multi[-\s]factor", "mfa", s.lower())
    s = re.sub(r"two[-\s]factor", "mfa", s)
    raw = [w for w in re.sub(r"[^a-z0-9 ]", " ", s).split() if len(w) > 2 and w not in STOP]
    return list(dict.fromkeys(stem(w) for w in raw))


def _valid_date(s):
    try:
        return bool(s) and date.fromisoformat(s).isoformat() == s
    except (ValueError, TypeError):
        return False


def effective_expiry(a):
    """Explicit expiry, else approved_at + default review period, else None (unknown)."""
    if _valid_date(a.get("expires_at")):
        return a["expires_at"]
    if _valid_date(a.get("approved_at")):
        return (date.fromisoformat(a["approved_at"]) + timedelta(days=DEFAULT_REVIEW_DAYS)).isoformat()
    return None


def is_stale(a, today):
    eff = effective_expiry(a)
    return eff is None or eff < today  # unknown freshness never passes


def safe_url(u):
    return u if re.match(r"https?://[^\s<>\"']+$", (u or "").strip(), re.I) else ""


def score_against(qt, a):
    kw = tokens((a["keywords"] or "") + " " + a["topic"] + " " + (a["question"] or ""))
    if any(x in qt and y in kw and x not in kw for x, y in CONFLICTS):
        return 0, []
    terms = [t for t in qt if t in kw]
    score = round(len(terms) / len(qt) * 100) if qt else 0
    if len(terms) == 1 and len(qt) > 1:
        score = min(score, 45)
    return score, terms


DISTINCTIVE = set("tls mfa aes256 subprocessor rto rpo".split())
GENERIC = set("data customer employee access security policy system information service network user account management".split())


def valid_match(qt, score, terms):
    """One shared generic word ("data", "employee") is not a match."""
    if score < 25 or not terms:
        return False
    if len(terms) >= 2:
        return True
    if len(qt) == 1:
        return terms[0] not in GENERIC
    return terms[0] in DISTINCTIVE


def diagnose(q, bank, today):
    qt = tokens(q)
    scored = sorted(((a, *score_against(qt, a)) for a in bank), key=lambda s: -s[1])
    live = [s for s in scored if not is_stale(s[0], today) and valid_match(qt, s[1], s[2])]
    if live and live[0][1] >= 25:
        best, runner = live[0], live[1] if len(live) > 1 else None
        ambiguous = bool(runner and runner[1] >= 25 and best[1] - runner[1] <= 10)
        if ambiguous and best[1] < 75:
            return {"answer": None, "reason": "ambiguous-match"}
        score = min(best[1], 69) if ambiguous else best[1]
        return {"answer": best[0], "score": score, "terms": best[2], "ambiguous": ambiguous}
    live_all = [s for s in scored if not is_stale(s[0], today) and s[1] >= 25]
    if len(live_all) > 1 and live_all[0][1] - live_all[1][1] <= 10:
        return {"answer": None, "reason": "ambiguous-match"}
    expired = next((s for s in scored if is_stale(s[0], today) and valid_match(qt, s[1], s[2])), None)
    if expired:
        return {"answer": None, "reason": "only-expired-answer", "expired_topic": expired[0]["topic"]}
    weak = next((s for s in scored if not is_stale(s[0], today) and s[1] > 0), None)
    reason = "low-confidence" if weak else "no-approved-answer"
    return {"answer": None, "reason": reason}


@app.get("/health")
def health():
    return {"ok": True, "service": "questdesk", "version": VERSION}


@app.post("/answers")
def add_answer(a: AnswerIn):
    if not a.approved_by.strip():
        raise HTTPException(422, "approver required")
    if a.expires_at and (not _valid_date(a.expires_at) or a.expires_at < date.today().isoformat()):
        raise HTTPException(422, "expiry is invalid or already past; a stale answer can never be matched")
    if a.evidence and not safe_url(a.evidence):
        raise HTTPException(422, "evidence must be an http(s) link")
    i = uuid.uuid4().hex[:8]; c = db(); today = date.today().isoformat()
    c.execute("INSERT INTO answers(id,topic,question,answer,evidence,owner,approved_by,approved_at,expires_at,keywords,source,imported_at,history)"
              " VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
              (i, a.topic, a.question or a.topic, a.answer, safe_url(a.evidence), a.owner,
               a.approved_by, today, a.expires_at, a.keywords, "api", today, "[]"))
    c.commit(); return {"id": i, "review_by": effective_expiry({"expires_at": a.expires_at, "approved_at": today})}


@app.get("/answers")
def list_answers():
    c = db(); return [dict(r) for r in c.execute("SELECT * FROM answers")]


@app.put("/answers/{aid}")
def edit_answer(aid: str, e: AnswerEdit):
    """Edit in place; previous wording is kept in version history."""
    if not e.approved_by.strip():
        raise HTTPException(422, "approver required")
    if e.evidence and not safe_url(e.evidence):
        raise HTTPException(422, "evidence must be an http(s) link")
    c = db(); row = c.execute("SELECT * FROM answers WHERE id=?", (aid,)).fetchone()
    if not row:
        raise HTTPException(404, "not found")
    old = dict(row); today = date.today().isoformat()
    history = json.loads(old.get("history") or "[]")
    reworded = e.answer != old["answer"] or e.topic != old["topic"]
    if reworded:
        history.append({"answer": old["answer"], "topic": old["topic"], "evidence": old["evidence"],
                        "approved_by": old["approved_by"], "changed_by": e.changed_by, "changed_at": today})
    c.execute("UPDATE answers SET topic=?,answer=?,evidence=?,owner=?,approved_by=?,expires_at=?,keywords=?,history=?,approved_at=? WHERE id=?",
              (e.topic, e.answer, safe_url(e.evidence), e.owner, e.approved_by, e.expires_at,
               e.keywords, json.dumps(history), today if reworded else old["approved_at"], aid))
    c.commit(); return {"id": aid, "versions": len(history)}


@app.get("/answers/{aid}/history")
def answer_history(aid: str):
    c = db(); row = c.execute("SELECT history FROM answers WHERE id=?", (aid,)).fetchone()
    if not row:
        raise HTTPException(404, "not found")
    return json.loads(row["history"] or "[]")


def _norm(t):
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9 ]", " ", t.lower())).strip()


@app.post("/questions")
def add_q(q: QIn):
    """Re-import dedupes on normalised question text."""
    if q.deadline and not _valid_date(q.deadline):
        raise HTTPException(422, "deadline must be YYYY-MM-DD")
    c = db()
    for r in c.execute("SELECT id,text FROM questions"):
        if _norm(r["text"]) == _norm(q.text):
            return {"id": r["id"], "duplicate": True}
    i = uuid.uuid4().hex[:8]
    c.execute("INSERT INTO questions(id,text,section,status,confidence,assignee,deadline,source,imported_at)"
              " VALUES(?,?,?,'unanswered',0,?,?,?,?)",
              (i, q.text, q.section, q.assignee, q.deadline, q.source, date.today().isoformat()))
    c.commit(); return {"id": i, "duplicate": False}


@app.post("/match")
def run_match():
    """Re-checks everything, including approved questions whose answer expired."""
    c = db(); today = date.today().isoformat()
    bank = [dict(r) for r in c.execute("SELECT * FROM answers")]
    by_id = {a["id"]: a for a in bank}; out = []
    for q in c.execute("SELECT * FROM questions").fetchall():
        current = by_id.get(q["answer_id"])
        if q["status"] == "approved" and current and not is_stale(current, today):
            continue
        d = diagnose(q["text"], bank, today)
        if d["answer"]:
            c.execute("UPDATE questions SET status='matched',answer_id=?,confidence=?,gap_reason=NULL,matched_terms=? WHERE id=?",
                      (d["answer"]["id"], d["score"], " ".join(d["terms"]), q["id"]))
            out.append({"id": q["id"], "status": "matched", "confidence": d["score"],
                        "answer_id": d["answer"]["id"], "matched_terms": d["terms"], "ambiguous": d["ambiguous"]})
        else:
            reason = d["reason"]
            if q["status"] == "approved" and q["answer_id"] and not current:
                reason = "answer-removed"
            elif q["status"] == "approved" and current and is_stale(current, today):
                reason = "answer-expired"
            c.execute("UPDATE questions SET status='gap',answer_id=NULL,confidence=0,gap_reason=?,matched_terms=NULL WHERE id=?",
                      (reason, q["id"]))
            out.append({"id": q["id"], "status": "gap", "confidence": 0, "gap_reason": reason})
    c.commit(); return out


@app.get("/questions")
def list_q():
    c = db(); return [dict(r) for r in c.execute("SELECT * FROM questions")]


@app.post("/questions/{qid}/approve")
def approve(qid: str):
    c = db(); r = c.execute("SELECT status FROM questions WHERE id=?", (qid,)).fetchone()
    if not r: raise HTTPException(404, "not found")
    if r["status"] != "matched":
        raise HTTPException(409, "only matched questions can be approved; gaps need a vault answer first")
    c.execute("UPDATE questions SET status='approved' WHERE id=?", (qid,)); c.commit()
    return {"id": qid, "status": "approved"}


@app.get("/gaps")
def gaps():
    c = db(); return [dict(r) for r in c.execute("SELECT * FROM questions WHERE status='gap'")]


@app.get("/stale")
def stale():
    """Includes no-expiry answers past the default review period and unknown freshness."""
    c = db(); today = date.today().isoformat()
    return [{**dict(r), "review_by": effective_expiry(dict(r))}
            for r in c.execute("SELECT * FROM answers") if is_stale(dict(r), today)]


@app.get("/overdue")
def overdue():
    c = db(); today = date.today().isoformat()
    return [dict(r) for r in c.execute(
        "SELECT * FROM questions WHERE deadline!='' AND deadline<? AND status!='approved'", (today,))]


@app.get("/stats")
def stats():
    c = db(); today = date.today().isoformat()
    qs = [dict(r) for r in c.execute("SELECT status FROM questions")]
    answers = [dict(r) for r in c.execute("SELECT expires_at,approved_at FROM answers")]
    soon = (date.today() + timedelta(days=30)).isoformat()
    approved = sum(q["status"] == "approved" for q in qs)
    return {"questions": len(qs),
            "approved": approved,
            "matched": sum(q["status"] == "matched" for q in qs),
            "gaps": sum(q["status"] == "gap" for q in qs),
            # coverage is unknown (null), never 0, when there are no questions
            "coverage_pct": round(approved / len(qs) * 100) if qs else None,
            "expired_answers": sum(is_stale(a, today) for a in answers),
            "expiring_30d": sum(bool(effective_expiry(a)) and today <= effective_expiry(a) <= soon for a in answers)}
