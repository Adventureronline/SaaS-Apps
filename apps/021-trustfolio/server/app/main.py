import html, uuid
from datetime import date, datetime, timezone
from urllib.parse import urlparse
import httpx
from fastapi import FastAPI, HTTPException
from fastapi.responses import HTMLResponse
from pydantic import BaseModel
from .db import init, q

VERSION = "0.2.0"
app = FastAPI(title="TrustFolio API", version=VERSION)
init()
PRESETS = {
 "GitHub":"https://www.githubstatus.com/api/v2/status.json",
 "Cloudflare":"https://www.cloudflarestatus.com/api/v2/status.json",
 "OpenAI":"https://status.openai.com/api/v2/status.json",
 "Vercel":"https://www.vercel-status.com/api/v2/status.json",
 "Discord":"https://discordstatus.com/api/v2/status.json",
 "Atlassian":"https://status.atlassian.com/api/v2/status.json",
}
KINDS = ("control","certification","subprocessor","policy")

class ItemIn(BaseModel):
    kind: str; title: str; detail: str = ""; owner: str = ""
    status: str = "draft"; evidence_url: str = ""; expires: str = ""; region: str = ""

def safe_href(url):
    """Only http/https URLs may become an href. javascript:/data:/vbscript: -> None."""
    raw = (url or "").strip()
    if not raw or any(ord(c) <= 0x20 or ord(c) == 0x7f for c in raw):
        return None
    try:
        u = urlparse(raw)
    except ValueError:
        return None
    if u.scheme not in ("http", "https") or not u.hostname or u.username or u.password:
        return None
    return raw

def parse_date(s):
    """Strict YYYY-MM-DD real date, else None (empty/garbage/2026-02-30)."""
    s = (s or "").strip()
    if len(s) != 10:
        return None
    try:
        d = date.fromisoformat(s)
    except ValueError:
        return None
    return d if d.isoformat() == s else None

def expiry_state(i, today=None):
    today = today or date.today()
    e = (i.get("expires") or "").strip()
    if not e:
        return "unknown"
    d = parse_date(e)
    if d is None:
        return "invalid"
    if d < today:
        return "expired"
    return "valid"

def publish_blockers(i, today=None):
    """Mirror of the UI publish gate. Empty list = publishable."""
    out = []
    if not (i.get("title") or "").strip():
        out.append("title is missing")
    ev = (i.get("evidence_url") or "").strip()
    if not ev:
        out.append("no evidence link - add an http/https evidence URL")
    elif not safe_href(ev):
        out.append("evidence link is not a safe http/https URL (javascript:/data:/other schemes are blocked)")
    ex = expiry_state(i, today)
    if ex == "unknown":
        out.append("expiry date unknown - set a valid expiry/review date before publishing")
    elif ex == "invalid":
        out.append(f"expiry date {i.get('expires')!r} is invalid - fix it to a real YYYY-MM-DD date")
    elif ex == "expired":
        out.append("expired - renew before publishing")
    return out

def can_publish(i, today=None):
    return not publish_blockers(i, today)

def is_publishable(i, today=None):
    return i.get("status") == "published" and can_publish(i, today)

def effective(i, today=None):
    ex = expiry_state(i, today)
    if ex == "expired":
        return "expired"
    if ex == "invalid":
        return "unknown-expiry"
    if i.get("status") == "published" and not can_publish(i, today):
        return "blocked"
    return i["status"]

def validate(i: ItemIn):
    if i.kind not in KINDS:
        raise HTTPException(422, "kind must be control/certification/subprocessor/policy")
    if i.status not in ("draft", "published"):
        raise HTTPException(422, "status must be draft or published")
    if len(i.title.strip()) < 3:
        raise HTTPException(422, "title too short")
    if i.status == "published":
        blockers = publish_blockers(i.model_dump())
        if blockers:
            raise HTTPException(409, "cannot publish: " + "; ".join(blockers))

@app.get("/health")
def health(): return {"ok": True, "app": "trustfolio", "version": VERSION}

@app.get("/presets")
def presets(): return [{"name": k, "url": v} for k, v in PRESETS.items()]

@app.post("/items", status_code=201)
def add(i: ItemIn):
    validate(i)
    dup = q("SELECT id FROM items WHERE kind=? AND lower(title)=lower(?) AND evidence_url=? AND expires=?",
            (i.kind, i.title.strip(), i.evidence_url, i.expires))
    if dup:
        raise HTTPException(409, "duplicate item (same kind/title/evidence/expiry) - not added again")
    item_id = uuid.uuid4().hex[:12]
    q("INSERT INTO items(id,kind,title,detail,owner,status,evidence_url,expires,region) VALUES(?,?,?,?,?,?,?,?,?)",
      (item_id, i.kind, i.title.strip(), i.detail, i.owner, i.status, i.evidence_url, i.expires, i.region))
    return {"id": item_id, **i.model_dump()}

@app.put("/items/{item_id}")
def edit(item_id: str, i: ItemIn):
    validate(i)
    if not q("SELECT id FROM items WHERE id=?", (item_id,)):
        raise HTTPException(404, "unknown item")
    q("UPDATE items SET kind=?,title=?,detail=?,owner=?,status=?,evidence_url=?,expires=?,region=? WHERE id=?",
      (i.kind, i.title.strip(), i.detail, i.owner, i.status, i.evidence_url, i.expires, i.region, item_id))
    return {"id": item_id, **i.model_dump()}

@app.get("/items")
def list_items():
    rows = q("SELECT * FROM items ORDER BY kind,title")
    for r in rows:
        r["effective_status"] = effective(r)
        r["publish_blockers"] = publish_blockers(r)
    return rows

@app.get("/readiness")
def readiness():
    rows = q("SELECT * FROM items")
    good = [r for r in rows if is_publishable(r) and r["owner"]]
    findings = []
    for r in rows:
        ex = expiry_state(r)
        if ex == "expired":
            findings.append({"level": "high", "text": f"{r['title']} expired"})
        elif ex == "invalid":
            findings.append({"level": "high", "text": f"{r['title']} has an invalid expiry date {r['expires']!r} - fix it; it cannot publish"})
        elif ex == "unknown":
            findings.append({"level": "high", "text": f"{r['title']} has no expiry/review date (unknown) - unknown never counts as valid"})
        if r["status"] == "published" and not (r["evidence_url"] or "").strip():
            findings.append({"level": "high", "text": f"{r['title']} published with no evidence - blocked from export"})
        elif r["evidence_url"] and not safe_href(r["evidence_url"]):
            findings.append({"level": "high", "text": f"{r['title']} evidence link is not http/https - blocked"})
    return {
        # None = unknown (no items yet), never a fake 0.
        "score": round(len(good) / len(rows) * 100) if rows else None,
        "published": len([r for r in rows if is_publishable(r)]),
        "findings": findings,
    }

@app.get("/export.html", response_class=HTMLResponse)
def export(company: str = "Acme Cloud"):
    rows = [r for r in q("SELECT * FROM items ORDER BY kind,title") if is_publishable(r)]
    def article(r):
        href = safe_href(r["evidence_url"])
        evidence = (f'<a href="{html.escape(href, quote=True)}" rel="noopener noreferrer">Evidence</a>'
                    if href else "Evidence link blocked (not http/https)")
        return (f"<article><h3>{html.escape(r['title'])}</h3><p>{html.escape(r['detail'])}</p>"
                f"<p>Valid to {html.escape(r['expires'])} - {evidence}</p></article>")
    body = "".join(article(r) for r in rows)
    generated = datetime.now(timezone.utc).isoformat()
    return (f"<!DOCTYPE html><html><head><meta charset='utf-8'><title>{html.escape(company)} Trust Center</title></head>"
            f"<body><h1>{html.escape(company)} Trust Center</h1>"
            f"<p>Generated {generated} with TrustFolio v{VERSION}. Only published items with safe evidence links "
            f"and a valid, unexpired date are shown.</p>{body}</body></html>")

@app.get("/status/{name}")
def status(name: str):
    url = PRESETS.get(name)
    if not url:
        raise HTTPException(404, "unknown preset")
    checked_at = datetime.now(timezone.utc).isoformat()
    try:
        r = httpx.get(url, timeout=8.0); r.raise_for_status(); s = r.json().get("status", {})
        ind = str(s.get("indicator", "unknown")).lower()
        if ind not in ("none", "minor", "major", "critical", "maintenance"):
            ind = "unknown"
        return {"name": name, "indicator": ind, "description": s.get("description", ""),
                "source": url, "checked_at": checked_at}
    except Exception as e:
        return {"name": name, "indicator": "unknown", "description": "Check failed",
                "source": url, "checked_at": checked_at, "error": str(e)}
