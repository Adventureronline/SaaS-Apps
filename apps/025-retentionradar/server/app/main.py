import json, os, sqlite3
from datetime import date, timedelta
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

app = FastAPI(title="RetentionRadar API")
DB = os.environ.get("RETENTIONRADAR_DB", "retentionradar.db")

def db():
    c = sqlite3.connect(DB); c.row_factory = sqlite3.Row
    c.execute("""CREATE TABLE IF NOT EXISTS records(id TEXT PRIMARY KEY, system TEXT, category TEXT,
      owner TEXT, legal_basis TEXT, collected_date TEXT, retention_days INTEGER, records INTEGER,
      sensitivity TEXT, legal_hold INTEGER, hold_reason TEXT, hold_since TEXT, disposed INTEGER)""")
    c.execute("""CREATE TABLE IF NOT EXISTS disposals(id TEXT PRIMARY KEY, record_id TEXT, date TEXT,
      method TEXT, actor TEXT, records_destroyed INTEGER, certificate TEXT, note TEXT)""")
    return c

class RecordIn(BaseModel):
    id: str; system: str; category: str; owner: str = ""; legalBasis: str = ""
    collectedDate: str; retentionDays: int; records: int = 0; sensitivity: str = "medium"
    legalHold: bool = False; holdReason: str = ""; holdSince: str = ""; disposed: bool = False

class DisposalIn(BaseModel):
    id: str; recordId: str; date: str; method: str; actor: str
    recordsDestroyed: int = 0; certificate: str = ""; note: str = ""

def parse(s):
    try: return date.fromisoformat(str(s)[:10])
    except Exception: return None

def status(r, today=None):
    today = today or date.today()
    c = parse(r["collected_date"])
    if c is None or r["retention_days"] is None or r["retention_days"] < 0: return "invalid", None
    db_by = c + timedelta(days=int(r["retention_days"]))
    if r["disposed"]: return "disposed", db_by
    if today > db_by: return ("hold-protected" if r["legal_hold"] else "delete-now"), db_by
    if (db_by - today).days <= 30: return "due-soon", db_by
    return "active", db_by

def view(r):
    st, db_by = status(r)
    return {"id": r["id"], "system": r["system"], "category": r["category"], "owner": r["owner"],
      "legalBasis": r["legal_basis"], "collectedDate": r["collected_date"],
      "retentionDays": r["retention_days"], "records": r["records"], "sensitivity": r["sensitivity"],
      "legalHold": bool(r["legal_hold"]), "holdReason": r["hold_reason"], "holdSince": r["hold_since"],
      "disposed": bool(r["disposed"]), "status": st,
      "deleteBy": db_by.isoformat() if db_by else None,
      "daysOverdue": max(0, (date.today() - db_by).days) if db_by else 0}

@app.get("/health")
def health(): return {"ok": True, "app": "retentionradar"}

@app.post("/records")
def upsert(r: RecordIn):
    if r.legalHold and not r.holdReason.strip():
        raise HTTPException(422, "legal hold requires a reason/matter")
    c = db()
    c.execute("INSERT OR REPLACE INTO records VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
      (r.id, r.system, r.category, r.owner, r.legalBasis, r.collectedDate, r.retentionDays,
       r.records, r.sensitivity, int(r.legalHold), r.holdReason, r.holdSince, int(r.disposed)))
    c.commit(); row = c.execute("SELECT * FROM records WHERE id=?", (r.id,)).fetchone(); c.close()
    return view(row)

@app.get("/records")
def list_records():
    c = db(); rows = c.execute("SELECT * FROM records").fetchall(); c.close()
    return [view(r) for r in rows]

@app.get("/findings")
def findings():
    c = db(); rows = c.execute("SELECT * FROM records").fetchall()
    disps = c.execute("SELECT * FROM disposals").fetchall(); c.close()
    out = []
    for r in rows:
        st, db_by = status(r); name = f"{r['system']} / {r['category']}"
        if st == "delete-now":
            sev = "critical" if r["sensitivity"] in ("high", "special") else "high"
            out.append({"severity": sev, "code": "DELETE_NOW", "recordId": r["id"],
                        "message": f"{name}: past delete-by {db_by}, no legal hold — delete now."})
        elif st == "hold-protected":
            out.append({"severity": "medium", "code": "HOLD_CONFLICT", "recordId": r["id"],
                        "message": f"{name}: past delete-by BUT under legal hold — must NOT be deleted."})
        elif st == "invalid":
            out.append({"severity": "high", "code": "INVALID", "recordId": r["id"],
                        "message": f"{name}: delete-by cannot be calculated."})
        if r["disposed"] and r["legal_hold"]:
            out.append({"severity": "critical", "code": "DISPOSED_UNDER_HOLD", "recordId": r["id"],
                        "message": f"{name}: disposed while under legal hold."})
    held = {r["id"] for r in rows if r["legal_hold"]}
    for d in disps:
        if d["record_id"] in held:
            out.append({"severity": "critical", "code": "DISPOSED_UNDER_HOLD", "recordId": d["record_id"],
                        "message": f"Disposal logged {d['date']} for held record {d['record_id']}."})
    rank = {"critical": 0, "high": 1, "medium": 2, "low": 3}
    return sorted(out, key=lambda f: rank[f["severity"]])

@app.post("/disposals")
def add_disposal(d: DisposalIn):
    c = db(); r = c.execute("SELECT * FROM records WHERE id=?", (d.recordId,)).fetchone()
    if r is None: c.close(); raise HTTPException(404, "unknown record set")
    if r["legal_hold"]:
        c.close(); raise HTTPException(409, "under legal hold — deletion paused until hold released")
    if not d.method.strip() or not d.actor.strip():
        c.close(); raise HTTPException(422, "method and actor required for disposal evidence")
    c.execute("INSERT OR REPLACE INTO disposals VALUES (?,?,?,?,?,?,?,?)",
      (d.id, d.recordId, d.date, d.method, d.actor, d.recordsDestroyed, d.certificate, d.note))
    if d.recordsDestroyed >= (r["records"] or 0) and (r["records"] or 0) > 0:
        c.execute("UPDATE records SET disposed=1 WHERE id=?", (d.recordId,))
    c.commit(); c.close()
    return {"ok": True, "id": d.id}

@app.get("/disposals")
def list_disposals():
    c = db(); rows = c.execute("SELECT * FROM disposals ORDER BY date DESC").fetchall(); c.close()
    return [dict(r) for r in rows]
