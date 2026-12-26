"""AnswerVault companion API: approved-answer matching only. No LLM.

Expired answers are never matched; gaps stay gaps and carry a reason.
Matching mirrors src/lib.ts: stemming/synonyms, transit-vs-rest conflict
guard, one-shared-word confidence cap, ambiguity cap.
"""
import os, re, sqlite3, uuid
from datetime import date
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

app = FastAPI(title="AnswerVault API", description="Approved-answer vault matching. No LLM, expired answers never matched, gaps stay gaps.")
DB = os.environ.get("SQLITE_PATH", "/tmp/answervault.db")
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
    cols = [r[1] for r in c.execute("PRAGMA table_info(questions)")]
    for col in ("gap_reason", "matched_terms"):
        if col not in cols:
            c.execute(f"ALTER TABLE questions ADD COLUMN {col} TEXT")
    return c


class AnswerIn(BaseModel):
    topic: str; answer: str; evidence: str = ""; owner: str = ""
    approved_by: str; expires_at: str = ""; keywords: str = ""; question: str = ""


class QIn(BaseModel):
    text: str; section: str = "General"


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


def is_stale(a, today):
    return bool(a["expires_at"]) and a["expires_at"] < today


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
    return {"ok": True, "service": "answervault"}


@app.post("/answers")
def add_answer(a: AnswerIn):
    if not a.approved_by.strip():
        raise HTTPException(422, "approver required")
    if a.expires_at and a.expires_at < date.today().isoformat():
        raise HTTPException(422, "expiry is already past; an expired answer can never be matched")
    i = uuid.uuid4().hex[:8]; c = db()
    c.execute("INSERT INTO answers VALUES(?,?,?,?,?,?,?,?,?,?)",
              (i, a.topic, a.question or a.topic, a.answer, a.evidence, a.owner,
               a.approved_by, date.today().isoformat(), a.expires_at, a.keywords))
    c.commit(); return {"id": i}


@app.get("/answers")
def list_answers():
    c = db(); return [dict(r) for r in c.execute("SELECT * FROM answers")]


@app.post("/questions")
def add_q(q: QIn):
    i = uuid.uuid4().hex[:8]; c = db()
    c.execute("INSERT INTO questions VALUES(?,?,?,?,NULL,0,NULL,NULL)", (i, q.text, q.section, "unanswered"))
    c.commit(); return {"id": i}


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
    c = db()
    return [dict(r) for r in c.execute(
        "SELECT * FROM answers WHERE expires_at!='' AND expires_at<?", (date.today().isoformat(),))]


@app.get("/stats")
def stats():
    c = db(); today = date.today().isoformat()
    qs = [dict(r) for r in c.execute("SELECT status FROM questions")]
    answers = [dict(r) for r in c.execute("SELECT expires_at FROM answers")]
    from datetime import timedelta
    soon = (date.today() + timedelta(days=30)).isoformat()
    return {"questions": len(qs),
            "approved": sum(q["status"] == "approved" for q in qs),
            "matched": sum(q["status"] == "matched" for q in qs),
            "gaps": sum(q["status"] == "gap" for q in qs),
            "expired_answers": sum(bool(a["expires_at"]) and a["expires_at"] < today for a in answers),
            "expiring_30d": sum(bool(a["expires_at"]) and today <= a["expires_at"] <= soon for a in answers)}
