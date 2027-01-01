"""RetentionRadar API — mirrors src/lib.ts.

Delete-by = collectedDate + retentionDays. A legal hold always pauses
deletion (overdue/due-soon + held is never delete-now / schedule-disposal).
Unknown/missing stays unknown (null), never 0. Partial disposals accumulate
and decrement the remaining count. SAMPLE rows never mix into findings when
real rows exist.
"""
import csv, io, json, os, re, sqlite3
from datetime import date, timedelta
from typing import Optional
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

VERSION = "0.2.0"
app = FastAPI(title="RetentionRadar API", version=VERSION)
DB = os.environ.get("RETENTIONRADAR_DB", "retentionradar.db")
DPDP_DATE = date(2027, 5, 13)
DPDP_SOURCE = ("Source: DPDP Rules, 2025 (G.S.R. 846(E), notified 2025-11-13) "
               "phased commencement — retention/erasure duties from 2027-05-13. "
               "Not legal advice; confirm against current MeitY notifications.")

REC_COLS = ["id", "system", "category", "owner", "legal_basis", "collected_date",
            "retention_days", "records", "sensitivity", "legal_hold", "hold_reason",
            "hold_since", "disposed", "sample", "source", "checked_at"]
DISP_COLS = ["id", "record_id", "date", "method", "actor", "records_destroyed",
             "certificate", "note", "sample", "source", "checked_at"]


def db():
    c = sqlite3.connect(DB); c.row_factory = sqlite3.Row
    c.execute("""CREATE TABLE IF NOT EXISTS records(id TEXT PRIMARY KEY, system TEXT, category TEXT,
      owner TEXT, legal_basis TEXT, collected_date TEXT, retention_days INTEGER, records INTEGER,
      sensitivity TEXT, legal_hold INTEGER, hold_reason TEXT, hold_since TEXT, disposed INTEGER,
      sample INTEGER DEFAULT 0, source TEXT, checked_at TEXT)""")
    c.execute("""CREATE TABLE IF NOT EXISTS disposals(id TEXT PRIMARY KEY, record_id TEXT, date TEXT,
      method TEXT, actor TEXT, records_destroyed INTEGER, certificate TEXT, note TEXT,
      sample INTEGER DEFAULT 0, source TEXT, checked_at TEXT)""")
    # migrate pre-0.2.0 databases in place
    for table, cols in (("records", REC_COLS), ("disposals", DISP_COLS)):
        have = {r[1] for r in c.execute(f"PRAGMA table_info({table})")}
        for col in cols:
            if col not in have:
                c.execute(f"ALTER TABLE {table} ADD COLUMN {col} {'INTEGER DEFAULT 0' if col == 'sample' else 'TEXT'}")
    return c


class RecordIn(BaseModel):
    id: str; system: str; category: str; owner: str = ""; legalBasis: str = ""
    collectedDate: str = ""; retentionDays: Optional[int] = None
    records: Optional[int] = None; sensitivity: str = "unknown"
    legalHold: bool = False; holdReason: str = ""; holdSince: str = ""
    disposed: bool = False; sample: bool = False
    source: Optional[str] = None; checkedAt: Optional[str] = None


class DisposalIn(BaseModel):
    id: str; recordId: str; date: str; method: str; actor: str
    recordsDestroyed: Optional[int] = None; certificate: str = ""; note: str = ""
    sample: bool = False; source: Optional[str] = None; checkedAt: Optional[str] = None


class ImportIn(BaseModel):
    text: str


# ---------- hygiene (mirrors lib.ts redactSecrets/safeSource) ----------
def redact(s):
    s = str(s or "")
    s = re.sub(r"\b(api[_-]?key|access[_-]?token|auth[_-]?token|token|secret|password|passwd|pwd|client[_-]?secret)\s*[:=]\s*[^\s,;\"']+",
               r"\1=[redacted]", s, flags=re.I)
    s = re.sub(r"\bBearer\s+[A-Za-z0-9._\-+/=]{8,}", "Bearer [redacted]", s)
    s = re.sub(r"\b(sk_live|sk_test|rk_live|pk_live)_[A-Za-z0-9]{8,}", "[redacted]", s)
    s = re.sub(r"\bAKIA[0-9A-Z]{16}\b", "[redacted]", s)
    return s


def safe_source(v):
    s = redact(str(v or "").strip())
    if re.match(r"(javascript|data|vbscript):", s, re.I):
        return ""
    s = re.sub(r"^([a-z][a-z0-9+.-]*://)[^/@\s]+@", r"\1", s, flags=re.I)
    s = re.sub(r"([?&](?:token|key|secret|password|api[_-]?key|access_token)=)[^&\s]*",
               r"\1[redacted]", s, flags=re.I)
    return s[:200]


def parse(s):
    try:
        return date.fromisoformat(str(s)[:10])
    except Exception:
        return None


def is_sample(r):
    return bool(r["sample"]) or "(sample)" in str(r["system"] or "").lower()


def destroyed(record_id, disps):
    known, unknown, count = 0, False, 0
    for d in disps:
        if d["record_id"] != record_id:
            continue
        count += 1
        if d["records_destroyed"] is None or d["records_destroyed"] < 0:
            unknown = True
        else:
            known += int(d["records_destroyed"])
    return known, unknown, count


def remaining(r, disps):
    if r["records"] is None:
        return None
    known, unknown, _ = destroyed(r["id"], disps)
    if unknown:
        return None
    return max(0, int(r["records"]) - known)


def fully_disposed(r, disps):
    if r["disposed"]:
        return True
    rem = remaining(r, disps)
    return (rem is not None and r["records"] and rem == 0
            and destroyed(r["id"], disps)[2] > 0)


def delete_by(r):
    c = parse(r["collected_date"])
    if c is None or r["retention_days"] is None or r["retention_days"] < 0:
        return None
    return c + timedelta(days=int(r["retention_days"]))


def status(r, disps=(), today=None):
    today = today or date.today()
    db_by = delete_by(r)
    if fully_disposed(r, disps):
        return "disposed", db_by
    if db_by is None:
        return "invalid", None
    if today > db_by:
        return ("hold-protected" if r["legal_hold"] else "delete-now"), db_by
    if (db_by - today).days <= 30:
        return "due-soon", db_by
    return "active", db_by


def view(r, disps=()):
    st, db_by = status(r, disps)
    known, unknown, count = destroyed(r["id"], disps)
    return {"id": r["id"], "system": r["system"], "category": r["category"], "owner": r["owner"],
      "legalBasis": r["legal_basis"], "collectedDate": r["collected_date"],
      "retentionDays": r["retention_days"], "records": r["records"], "sensitivity": r["sensitivity"],
      "legalHold": bool(r["legal_hold"]), "holdReason": r["hold_reason"], "holdSince": r["hold_since"],
      "disposed": fully_disposed(r, disps), "sample": is_sample(r),
      "source": r["source"], "checkedAt": r["checked_at"], "status": st,
      "deleteBy": db_by.isoformat() if db_by else None,
      "daysOverdue": max(0, (date.today() - db_by).days) if db_by else None,
      "destroyedTotal": known, "destroyedUnknown": unknown, "disposalCount": count,
      "remainingRecords": remaining(r, disps)}


def load_all(c):
    rows = c.execute("SELECT * FROM records").fetchall()
    disps = c.execute("SELECT * FROM disposals ORDER BY date DESC").fetchall()
    return rows, disps


def effective(rows):
    real = [r for r in rows if not is_sample(r)]
    return real if real else rows


@app.get("/health")
def health():
    return {"ok": True, "app": "retentionradar", "version": VERSION}


def _clean_record_values(r: RecordIn):
    retention = r.retentionDays if (r.retentionDays is not None and r.retentionDays >= 0) else None
    records = r.records if (r.records is not None and r.records >= 0) else None
    sens = r.sensitivity.lower() if r.sensitivity else "unknown"
    if "special" in sens:
        sens = "special"
    elif sens not in ("low", "medium", "high", "special", "unknown"):
        sens = "unknown"
    return (r.id, redact(r.system)[:120], redact(r.category)[:120], redact(r.owner)[:80],
            redact(r.legalBasis)[:160], r.collectedDate[:10], retention, records, sens,
            int(r.legalHold), redact(r.holdReason)[:200], r.holdSince[:10], int(r.disposed),
            int(r.sample or "(sample)" in r.system.lower()),
            safe_source(r.source) or None,
            r.checkedAt[:10] if r.checkedAt and parse(r.checkedAt) else None)


@app.post("/records")
def upsert(r: RecordIn):
    """Create or edit-in-place (upsert by id). Blank retention stays null."""
    if not r.system.strip() or not r.category.strip():
        raise HTTPException(422, "system and category are required")
    if r.legalHold and not r.holdReason.strip():
        raise HTTPException(422, "legal hold requires a reason/matter")
    c = db()
    # first real record purges SAMPLE rows + their disposals
    if not r.sample and "(sample)" not in r.system.lower():
        sample_ids = [row["id"] for row in c.execute("SELECT * FROM records").fetchall() if is_sample(row)]
        if sample_ids:
            c.execute(f"DELETE FROM disposals WHERE sample=1 OR record_id IN ({','.join('?'*len(sample_ids))})", sample_ids)
            c.execute(f"DELETE FROM records WHERE id IN ({','.join('?'*len(sample_ids))})", sample_ids)
    c.execute(f"INSERT OR REPLACE INTO records ({','.join(REC_COLS)}) VALUES ({','.join('?'*len(REC_COLS))})",
              _clean_record_values(r))
    c.commit()
    rows, disps = load_all(c)
    row = next(x for x in rows if x["id"] == r.id)
    c.close()
    return view(row, disps)


@app.get("/records")
def list_records():
    c = db(); rows, disps = load_all(c); c.close()
    return [view(r, disps) for r in rows]


@app.delete("/records/{record_id}")
def delete_record(record_id: str):
    c = db()
    cur = c.execute("DELETE FROM records WHERE id=?", (record_id,))
    c.execute("DELETE FROM disposals WHERE record_id=?", (record_id,))
    c.commit(); c.close()
    if cur.rowcount == 0:
        raise HTTPException(404, "unknown record set")
    return {"ok": True, "id": record_id}


@app.get("/findings")
def findings():
    c = db(); rows, disps = load_all(c); c.close()
    eff = effective(rows)
    eff_ids = {r["id"] for r in eff}
    eff_disps = [d for d in disps if d["record_id"] in eff_ids or d["record_id"] not in {r["id"] for r in rows}]
    out = []
    today = date.today()
    for r in eff:
        st, db_by = status(r, eff_disps, today)
        name = f"{r['system']} / {r['category']}"
        od = max(0, (today - db_by).days) if db_by else None
        if db_by is None and st != "disposed":
            out.append({"severity": "high", "code": "INVALID", "recordId": r["id"],
                        "message": f"{name}: collected date or retention period is unknown/invalid — delete-by cannot be calculated, so nothing is assumed safe or overdue."})
        if st == "delete-now":
            sev = "critical" if r["sensitivity"] in ("high", "special") else "high"
            out.append({"severity": sev, "code": "DELETE_NOW", "recordId": r["id"],
                        "message": f"{name}: {od}d past delete-by ({db_by}), no legal hold — delete now."})
        elif st == "hold-protected":
            out.append({"severity": "medium", "code": "HOLD_CONFLICT", "recordId": r["id"],
                        "message": f"{name}: {od}d past delete-by BUT under legal hold — must NOT be deleted until the hold is released."})
        elif st == "due-soon" and r["legal_hold"]:
            out.append({"severity": "medium", "code": "DUE_SOON_HELD", "recordId": r["id"],
                        "message": f"{name}: delete-by {db_by} is within 30 days BUT under legal hold — do NOT schedule disposal; deletion stays paused until the hold is released."})
        elif st == "due-soon":
            out.append({"severity": "low", "code": "DUE_SOON", "recordId": r["id"],
                        "message": f"{name}: delete-by {db_by} is within 30 days — schedule disposal."})
        if r["legal_hold"] and not str(r["hold_reason"] or "").strip():
            out.append({"severity": "high", "code": "HOLD_NO_REASON", "recordId": r["id"],
                        "message": f"{name}: legal hold has no reason/matter recorded."})
        if r["legal_hold"]:
            hs = parse(r["hold_since"])
            if hs is None:
                out.append({"severity": "medium", "code": "HOLD_SINCE_UNKNOWN", "recordId": r["id"],
                            "message": f"{name}: legal hold start date is unknown."})
            elif (today - hs).days > 365:
                out.append({"severity": "medium", "code": "HOLD_STALE", "recordId": r["id"],
                            "message": f"{name}: legal hold is over a year old ({r['hold_since']}) — re-confirm it."})
        if not str(r["owner"] or "").strip() and st != "disposed":
            out.append({"severity": "medium", "code": "NO_OWNER", "recordId": r["id"],
                        "message": f"{name}: no owner accountable for deletion."})
        if not str(r["legal_basis"] or "").strip() and st != "disposed":
            out.append({"severity": "medium", "code": "NO_LEGAL_BASIS", "recordId": r["id"],
                        "message": f"{name}: no legal basis recorded."})
        if r["records"] is None and st != "disposed":
            out.append({"severity": "low", "code": "UNKNOWN_RECORD_COUNT", "recordId": r["id"],
                        "message": f"{name}: record count is unknown — excluded from totals, not counted as 0."})
        if st == "disposed" and r["legal_hold"]:
            out.append({"severity": "critical", "code": "DISPOSED_UNDER_HOLD", "recordId": r["id"],
                        "message": f"{name}: disposed while under legal hold — investigate immediately."})
        known, unknown, count = destroyed(r["id"], eff_disps)
        if count and r["records"] is not None and known > r["records"]:
            out.append({"severity": "medium", "code": "DISPOSAL_OVERCOUNT", "recordId": r["id"],
                        "message": f"Disposals for {name} claim {known:,} destroyed in total but inventory holds {r['records']:,}."})
        elif count and st != "disposed":
            rem = remaining(r, eff_disps)
            out.append({"severity": "low", "code": "PARTIAL_DISPOSAL", "recordId": r["id"],
                        "message": f"{name}: {known:,} records destroyed so far, {rem if rem is not None else 'unknown number'} remain — set is not fully disposed."})
    held = {r["id"] for r in eff if r["legal_hold"]}
    known_ids = {r["id"] for r in eff}
    for d in eff_disps:
        if d["record_id"] not in known_ids:
            out.append({"severity": "medium", "code": "DISPOSAL_ORPHAN", "recordId": d["record_id"],
                        "message": f"Disposal {d['id']} references unknown record set {d['record_id']}."})
        elif d["record_id"] in held:
            out.append({"severity": "critical", "code": "DISPOSED_UNDER_HOLD", "recordId": d["record_id"],
                        "message": f"Disposal logged {d['date']} for held record {d['record_id']}."})
        if d["record_id"] in known_ids and (parse(d["date"]) is None
                or d["records_destroyed"] is None or d["records_destroyed"] <= 0):
            out.append({"severity": "medium", "code": "DISPOSAL_INVALID", "recordId": d["record_id"],
                        "message": f"Disposal for {d['record_id']} has an invalid date or unknown/non-positive destroyed count."})
    rank = {"critical": 0, "high": 1, "medium": 2, "low": 3}
    return sorted(out, key=lambda f: rank[f["severity"]])


@app.post("/disposals")
def add_disposal(d: DisposalIn):
    c = db(); rows, disps = load_all(c)
    r = next((x for x in rows if x["id"] == d.recordId), None)
    if r is None:
        c.close(); raise HTTPException(404, "unknown record set")
    if r["legal_hold"]:
        c.close(); raise HTTPException(409, "under legal hold — deletion paused until hold released")
    if fully_disposed(r, disps):
        c.close(); raise HTTPException(409, "already fully disposed")
    if delete_by(r) is None:
        c.close(); raise HTTPException(422, "delete-by is unknown — fix collected date / retention first")
    if not d.method.strip() or not d.actor.strip():
        c.close(); raise HTTPException(422, "method and actor required for disposal evidence")
    if d.recordsDestroyed is None or d.recordsDestroyed <= 0:
        c.close(); raise HTTPException(422, "recordsDestroyed must be a positive number — unknown amounts cannot evidence disposal")
    rem_before = remaining(r, disps)
    if rem_before is not None and d.recordsDestroyed > rem_before:
        c.close(); raise HTTPException(422, f"only {rem_before} records remain — destroying {d.recordsDestroyed} would over-count")
    c.execute(f"INSERT OR REPLACE INTO disposals ({','.join(DISP_COLS)}) VALUES ({','.join('?'*len(DISP_COLS))})",
              (d.id, d.recordId, d.date[:10], redact(d.method)[:120], redact(d.actor)[:80],
               d.recordsDestroyed, redact(d.certificate)[:120], redact(d.note)[:200],
               int(d.sample), safe_source(d.source) or None,
               d.checkedAt[:10] if d.checkedAt and parse(d.checkedAt) else None))
    rows, disps = load_all(c)
    r = next(x for x in rows if x["id"] == d.recordId)
    rem = remaining(r, disps)
    disposed = bool(rem is not None and r["records"] and rem == 0)
    c.execute("UPDATE records SET disposed=? WHERE id=?", (int(disposed), d.recordId))
    c.commit(); c.close()
    return {"ok": True, "id": d.id, "remainingRecords": rem, "disposed": disposed}


@app.delete("/disposals/{disposal_id}")
def delete_disposal(disposal_id: str):
    """Inverse of logging a disposal: restores remaining / un-disposes."""
    c = db()
    d = c.execute("SELECT * FROM disposals WHERE id=?", (disposal_id,)).fetchone()
    if d is None:
        c.close(); raise HTTPException(404, "unknown disposal")
    c.execute("DELETE FROM disposals WHERE id=?", (disposal_id,))
    rows, disps = load_all(c)
    r = next((x for x in rows if x["id"] == d["record_id"]), None)
    rem = remaining(r, disps) if r else None
    if r:
        covered = bool(rem is not None and r["records"] and rem == 0 and destroyed(r["id"], disps)[2] > 0)
        c.execute("UPDATE records SET disposed=? WHERE id=?", (int(covered), r["id"]))
    c.commit(); c.close()
    return {"ok": True, "id": disposal_id, "remainingRecords": rem}


@app.get("/disposals")
def list_disposals():
    c = db(); _, disps = load_all(c); c.close()
    return [{"id": d["id"], "recordId": d["record_id"], "date": d["date"], "method": d["method"],
             "actor": d["actor"], "recordsDestroyed": d["records_destroyed"],
             "certificate": d["certificate"], "note": d["note"], "sample": bool(d["sample"]),
             "source": d["source"], "checkedAt": d["checked_at"]} for d in disps]


@app.get("/dpdp")
def dpdp():
    c = db(); rows, disps = load_all(c); c.close()
    eff = effective(rows)
    extending = unknown = overdue_held = 0
    for r in eff:
        st, db_by = status(r, disps)
        if st == "disposed":
            continue
        if db_by is None:
            unknown += 1
        elif db_by > DPDP_DATE:
            extending += 1
        if st in ("delete-now", "hold-protected"):
            overdue_held += 1
    days_until = (DPDP_DATE - date.today()).days
    return {"date": DPDP_DATE.isoformat(), "daysUntil": days_until, "inForce": days_until <= 0,
            "extendingPast": extending, "unknownDeleteBy": unknown,
            "overdueOrHeld": overdue_held, "source": DPDP_SOURCE,
            "label": "India DPDP retention/erasure duties (DPDP Act s.8(7) + DPDP Rules 2025 Rule 8)"}


@app.get("/backup")
def backup():
    c = db(); rows, disps = load_all(c); c.close()
    records = [{k: view(r, disps)[k] for k in
                ("id", "system", "category", "owner", "legalBasis", "collectedDate",
                 "retentionDays", "records", "sensitivity", "legalHold", "holdReason",
                 "holdSince", "disposed", "sample", "source", "checkedAt")} for r in rows]
    return {"app": "retentionradar", "version": VERSION,
            "sample": bool(rows) and all(is_sample(r) for r in rows),
            "records": records, "disposals": list_disposals()}


# ---------- import (CSV / RoPA / JSON / S3 / Azure / backup) ----------
ALIASES = {
    "id": ["id", "recordid", "ref", "reference", "activityid"],
    "system": ["system", "application", "app", "tool", "platform", "processor", "systemname", "database", "repository"],
    "category": ["category", "processingactivity", "activity", "purpose", "datacategories", "datacategory", "recordtype", "dataset", "name", "processingpurpose"],
    "owner": ["owner", "controller", "department", "responsible", "dataowner", "accountable", "team", "businessowner", "dpo"],
    "legalBasis": ["legalbasis", "lawfulbasis", "basis", "lawfulground", "legalground"],
    "collectedDate": ["collecteddate", "collectiondate", "collected", "startdate", "created", "createddate", "datecollected", "processingstart"],
    "retentionDays": ["retentiondays", "retention", "retentionperiod", "retentionperioddays", "keepdays", "retentiontime", "storageduration", "retentionrule"],
    "records": ["records", "recordcount", "volume", "numberofrecords", "datasubjectscount", "count", "rows", "subjects"],
    "sensitivity": ["sensitivity", "datasensitivity", "classification", "dataclassification"],
    "legalHold": ["legalhold", "hold", "onhold", "litigationhold"],
    "holdReason": ["holdreason", "holdmatter", "matter", "holdnotes"],
    "holdSince": ["holdsince", "holddate", "holdstart"],
    "disposed": ["disposed", "deleted", "erased"],
    "sample": ["sample", "issample"],
    "source": ["source", "provenance"],
    "checkedAt": ["checkedat", "checked", "importedat", "asof"],
}


def _norm(k):
    return re.sub(r"[^a-z0-9]", "", str(k).lower())


def _pick(raw, field):
    if not isinstance(raw, dict):
        return None
    by_norm = {_norm(k): v for k, v in raw.items()}
    for a in [field] + ALIASES.get(field, []):
        if _norm(a) in by_norm:
            return by_norm[_norm(a)]
    return None


def parse_retention(v):
    if v is None:
        return None
    if isinstance(v, (int, float)):
        return int(v) if v >= 0 else None
    s = str(v).strip().lower()
    if not s or re.match(r"^(unknown|indefinite|indefinitely|permanent|until\b|n/?a|none|-)$", s):
        return None
    m = re.match(r"^(\d+(?:\.\d+)?)\s*(d|day|days)?$", s)
    if m:
        return int(float(m.group(1)))
    m = re.match(r"^(\d+(?:\.\d+)?)\s*(year|years|yr|yrs|y|month|months|mo|week|weeks|wk|wks)$", s)
    if m:
        n, unit = float(m.group(1)), m.group(2)
        if unit.startswith("y"):
            return round(n * 365)
        if unit.startswith("mo"):
            return round(n * 365 / 12)
        return round(n * 7)
    return None


def parse_count(v):
    if v is None:
        return None
    if isinstance(v, (int, float)):
        return int(v) if v >= 0 else None
    s = str(v).strip().replace(",", "")
    if not s or re.match(r"^(unknown|n/?a|none|-)$", s, re.I):
        return None
    try:
        n = float(s)
    except ValueError:
        return None
    return int(n) if n >= 0 else None


def _truthy(v):
    return v is True or bool(re.match(r"^(true|yes|1|hold|y)$", str(v or "").strip(), re.I))


def _slug(s):
    return re.sub(r"^-|-$", "", re.sub(r"[^a-z0-9]+", "-", str(s).lower()))[:60] or "rule"


def _clean_record(raw, i, source_label, checked_at):
    if not isinstance(raw, dict):
        return None
    system = redact(str(_pick(raw, "system") or "").strip())[:120]
    category = redact(str(_pick(raw, "category") or "").strip())[:120]
    if not system or not category:
        return None
    sens = str(_pick(raw, "sensitivity") or "").strip().lower()
    if "special" in sens:
        sens = "special"
    elif sens not in ("low", "medium", "high", "special", "unknown"):
        sc = _pick(raw, "specialcategory")
        if sc is None:
            sc = raw.get("Special category data")
        sens = "special" if _truthy(sc) else "unknown"
    checked = str(_pick(raw, "checkedAt") or checked_at or "").strip()
    return RecordIn(
        id=(redact(str(_pick(raw, "id") or f"imp-{i}-{system}").strip())[:80] or f"imp-{i}"),
        system=system, category=category,
        owner=redact(str(_pick(raw, "owner") or "").strip())[:80],
        legalBasis=redact(str(_pick(raw, "legalBasis") or "").strip())[:160],
        collectedDate=str(_pick(raw, "collectedDate") or "").strip()[:10],
        retentionDays=parse_retention(_pick(raw, "retentionDays")),
        records=parse_count(_pick(raw, "records")), sensitivity=sens,
        legalHold=_truthy(_pick(raw, "legalHold")),
        holdReason=redact(str(_pick(raw, "holdReason") or "").strip())[:200],
        holdSince=str(_pick(raw, "holdSince") or "").strip()[:10],
        disposed=_truthy(_pick(raw, "disposed")),
        sample=_truthy(_pick(raw, "sample")) or "(sample)" in system.lower(),
        source=safe_source(_pick(raw, "source") or source_label) or None,
        checkedAt=checked[:10] if parse(checked) else None)


def _clean_disposal(raw, i, source_label, checked_at):
    if not isinstance(raw, dict):
        return None
    record_id = str(raw.get("recordId") or raw.get("record_id") or "").strip()[:80]
    if not record_id:
        return None
    checked = str(raw.get("checkedAt") or checked_at or "").strip()
    return DisposalIn(
        id=str(raw.get("id") or f"disp-imp-{i}").strip()[:80], recordId=record_id,
        date=str(raw.get("date") or raw.get("disposedOn") or "")[:10],
        method=redact(str(raw.get("method") or ""))[:120],
        actor=redact(str(raw.get("actor") or ""))[:80],
        recordsDestroyed=parse_count(raw.get("recordsDestroyed", raw.get("records_destroyed"))),
        certificate=redact(str(raw.get("certificate") or ""))[:120],
        note=redact(str(raw.get("note") or ""))[:200],
        sample=_truthy(raw.get("sample")),
        source=safe_source(raw.get("source") or source_label) or None,
        checkedAt=checked[:10] if parse(checked) else None)


def _parse_s3(j, checked_at):
    rules = None
    if isinstance(j, dict):
        rules = j.get("Rules") or (j.get("LifecycleConfiguration") or {}).get("Rules")
    if not isinstance(rules, list) or not any(
            isinstance(r, dict) and any(k in r for k in ("Expiration", "Transitions", "NoncurrentVersionExpiration", "Filter", "Status"))
            for r in rules):
        return None
    bucket = str(j.get("Bucket") or j.get("bucket") or "").strip()[:80]
    out = []
    for i, rule in enumerate(rules):
        prefix = ((rule.get("Filter") or {}).get("Prefix") or rule.get("Prefix")
                  or ((rule.get("Filter") or {}).get("And") or {}).get("Prefix") or "")
        enabled = str(rule.get("Status") or "Enabled").lower() == "enabled"
        exp = rule.get("Expiration") or {}
        retention, kind = None, "expiration"
        if isinstance(exp.get("Days"), (int, float)):
            retention = int(exp["Days"])
        elif isinstance((rule.get("NoncurrentVersionExpiration") or {}).get("NoncurrentDays"), (int, float)):
            retention = int(rule["NoncurrentVersionExpiration"]["NoncurrentDays"]); kind = "noncurrent-version expiration"
        elif isinstance((rule.get("AbortIncompleteMultipartUpload") or {}).get("DaysAfterInitiation"), (int, float)):
            retention = int(rule["AbortIncompleteMultipartUpload"]["DaysAfterInitiation"]); kind = "abort incomplete multipart upload"
        if not enabled:
            retention = None
        notes = [f"AWS S3 lifecycle {kind}"]
        if not enabled:
            notes.append("rule DISABLED — not enforced")
        if exp.get("Date"):
            notes.append(f"fixed expiration date {str(exp['Date'])[:10]}")
        if retention is None and enabled and not exp.get("Date"):
            notes.append("transition-only rule — no deletion scheduled")
        out.append(_clean_record({
            "id": f"s3-{(_slug(bucket) + '-') if bucket else ''}{_slug(rule.get('ID') or f'rule-{i}')}",
            "system": f"AWS S3 {bucket}" if bucket else "AWS S3",
            "category": prefix or str(rule.get("ID") or f"rule {i+1}"),
            "legalBasis": "; ".join(notes), "collectedDate": "",
            "retentionDays": retention, "records": None, "sensitivity": "unknown",
            "source": "AWS S3 lifecycle configuration import", "checkedAt": checked_at,
        }, i, "AWS S3 lifecycle configuration import", checked_at))
    return [r for r in out if r]


def _parse_azure(j, checked_at):
    rules = None
    if isinstance(j, dict):
        rules = (j.get("rules") or (j.get("policy") or {}).get("rules")
                 or ((j.get("properties") or {}).get("policy") or {}).get("rules"))
    if not isinstance(rules, list) or not any(
            isinstance(r, dict) and ((r.get("definition") or {}).get("actions") or r.get("type") == "Lifecycle")
            for r in rules):
        return None
    account = str(j.get("account") or j.get("storageAccount") or j.get("name") or "").strip()[:80]
    out = []
    for i, rule in enumerate(rules):
        definition = rule.get("definition") or {}
        filters = definition.get("filters") or {}
        prefixes = filters.get("prefixMatch") or []
        blob_types = filters.get("blobTypes") or []
        enabled = rule.get("enabled") is not False
        actions = definition.get("actions") or {}
        base = ((actions.get("baseBlob") or {}).get("delete") or {})
        base_days = base.get("daysAfterModificationGreaterThan", base.get("daysAfterCreationGreaterThan"))
        snap_days = ((actions.get("snapshot") or {}).get("delete") or {}).get("daysAfterCreationGreaterThan")
        ver_days = ((actions.get("version") or {}).get("delete") or {}).get("daysAfterCreationGreaterThan")
        retention, kind = None, "base blob delete"
        if isinstance(base_days, (int, float)):
            retention = int(base_days)
        elif isinstance(snap_days, (int, float)):
            retention = int(snap_days); kind = "snapshot delete"
        elif isinstance(ver_days, (int, float)):
            retention = int(ver_days); kind = "version delete"
        if not enabled:
            retention = None
        notes = [f"Azure Blob lifecycle {kind}"]
        if not enabled:
            notes.append("rule DISABLED — not enforced")
        elif retention is None:
            notes.append("tiering-only rule — no deletion scheduled")
        category = ", ".join(prefixes) or str(rule.get("name") or f"rule {i+1}")
        if blob_types:
            category += f" ({'/'.join(blob_types)})"
        out.append(_clean_record({
            "id": f"azure-{(_slug(account) + '-') if account else ''}{_slug(rule.get('name') or f'rule-{i}')}",
            "system": f"Azure Blob {account}" if account else "Azure Blob Storage",
            "category": category, "legalBasis": "; ".join(notes), "collectedDate": "",
            "retentionDays": retention, "records": None, "sensitivity": "unknown",
            "source": "Azure Blob lifecycle policy import", "checkedAt": checked_at,
        }, i, "Azure Blob lifecycle policy import", checked_at))
    return [r for r in out if r]


@app.post("/import")
def import_text(body: ImportIn):
    """Import CSV / RoPA CSV / JSON / S3 lifecycle / Azure lifecycle, or
    restore a RetentionRadar backup (replaces, disposals included).
    Real imports purge SAMPLE and upsert by id (re-import dedupes)."""
    text = body.text.strip()
    if not text:
        raise HTTPException(422, "empty import")
    checked_at = date.today().isoformat()
    records, disposal_rows, fmt, is_backup, skipped = [], [], "csv", False, 0
    if text.startswith("[") or text.startswith("{"):
        try:
            j = json.loads(text)
        except Exception as e:
            raise HTTPException(422, f"invalid JSON: {e}")
        s3 = _parse_s3(j, checked_at)
        azure = None if s3 else _parse_azure(j, checked_at)
        if s3 or azure:
            records, fmt = (s3, "s3-lifecycle") if s3 else (azure, "azure-lifecycle")
        elif isinstance(j, list):
            fmt = "json"
            records = [_clean_record(r, i, "JSON import", checked_at) for i, r in enumerate(j[:5000])]
        elif isinstance(j, dict) and isinstance(j.get("records"), list):
            is_backup = isinstance(j.get("disposals"), list) or j.get("app") == "retentionradar"
            fmt = "backup" if is_backup else "json"
            label = "RetentionRadar backup restore" if is_backup else "JSON import"
            records = [_clean_record(r, i, label, checked_at) for i, r in enumerate(j["records"][:5000])]
            disposal_rows = j.get("disposals") or []
        else:
            raise HTTPException(422, "JSON must be an array, {records:[...]}, a backup, S3 lifecycle, or Azure lifecycle policy")
    else:
        body_text = "\n".join(l for l in text.splitlines() if not l.lstrip().startswith("#"))
        rows = list(csv.reader(io.StringIO(body_text)))
        if len(rows) < 2:
            raise HTTPException(422, "CSV needs a header row and at least one data row")
        head = [h.strip() for h in rows[0]]
        fmt = "ropa-csv" if any(_norm(h) in ("processingactivity", "lawfulbasis", "recordofprocessing", "datacategories", "purpose") for h in head) else "csv"
        label = "RoPA CSV import" if fmt == "ropa-csv" else "CSV import"
        dicts = [dict(zip(head, row + [""] * (len(head) - len(row))))
                 for row in rows[1:] if any(cell.strip() for cell in row)]
        records = [_clean_record(r, i, label, checked_at) for i, r in enumerate(dicts[:5000])]
    seen, clean = set(), []
    for r in records:
        if r is None or r.id in seen:
            skipped += 1
            continue
        seen.add(r.id); clean.append(r)
    disposals, seen_d = [], set()
    for i, raw in enumerate(disposal_rows[:5000]):
        d = _clean_disposal(raw, i, "RetentionRadar backup restore", checked_at)
        if d is None or d.id in seen_d:
            skipped += 1
            continue
        seen_d.add(d.id); disposals.append(d)
    if not clean and not disposals:
        raise HTTPException(422, "nothing importable found")
    c = db()
    purged = False
    if is_backup:
        c.execute("DELETE FROM disposals"); c.execute("DELETE FROM records")
    elif any(not r.sample for r in clean):
        sample_ids = [row["id"] for row in c.execute("SELECT * FROM records").fetchall() if is_sample(row)]
        if sample_ids:
            purged = True
            c.execute(f"DELETE FROM disposals WHERE sample=1 OR record_id IN ({','.join('?'*len(sample_ids))})", sample_ids)
            c.execute(f"DELETE FROM records WHERE id IN ({','.join('?'*len(sample_ids))})", sample_ids)
    existing = {row["id"] for row in c.execute("SELECT id FROM records")}
    added = sum(1 for r in clean if r.id not in existing)
    for r in clean:
        c.execute(f"INSERT OR REPLACE INTO records ({','.join(REC_COLS)}) VALUES ({','.join('?'*len(REC_COLS))})",
                  _clean_record_values(r))
    for d in disposals:
        c.execute(f"INSERT OR REPLACE INTO disposals ({','.join(DISP_COLS)}) VALUES ({','.join('?'*len(DISP_COLS))})",
                  (d.id, d.recordId, d.date[:10], d.method, d.actor, d.recordsDestroyed,
                   d.certificate, d.note, int(d.sample), safe_source(d.source) or None, d.checkedAt))
    c.commit(); c.close()
    return {"ok": True, "format": fmt, "isBackup": is_backup, "imported": len(clean),
            "added": added, "updated": len(clean) - added, "disposals": len(disposals),
            "skipped": skipped, "purgedSample": purged,
            "sample": bool(clean) and all(r.sample for r in clean)}
