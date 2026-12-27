import html, uuid
from datetime import date
import httpx
from fastapi import FastAPI, HTTPException
from fastapi.responses import HTMLResponse
from pydantic import BaseModel
from .db import init, q

app = FastAPI(title="TrustFolio API")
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

def effective(i):
    if i.get("expires"):
        try:
            if date.fromisoformat(i["expires"]) < date.today(): return "expired"
        except ValueError: return "expired"
    return i["status"]

@app.get("/health")
def health(): return {"ok": True, "app": "trustfolio"}

@app.get("/presets")
def presets(): return [{"name":k,"url":v} for k,v in PRESETS.items()]

@app.post("/items", status_code=201)
def add(i: ItemIn):
    if i.kind not in KINDS: raise HTTPException(422, "kind must be control/certification/subprocessor/policy")
    if i.status not in ("draft","published"): raise HTTPException(422, "status must be draft or published")
    if len(i.title.strip()) < 3: raise HTTPException(422, "title too short")
    if i.status == "published" and not i.evidence_url:
        raise HTTPException(409, "cannot publish without an evidence link")
    item_id = uuid.uuid4().hex[:12]
    q("INSERT INTO items(id,kind,title,detail,owner,status,evidence_url,expires,region) VALUES(?,?,?,?,?,?,?,?,?)",
      (item_id,i.kind,i.title.strip(),i.detail,i.owner,i.status,i.evidence_url,i.expires,i.region))
    return {"id": item_id, **i.model_dump()}

@app.get("/items")
def list_items():
    rows = q("SELECT * FROM items ORDER BY kind,title")
    for r in rows: r["effective_status"] = effective(r)
    return rows

@app.get("/readiness")
def readiness():
    rows = q("SELECT * FROM items")
    good = [r for r in rows if effective(r)=="published" and r["evidence_url"] and r["owner"]]
    findings = []
    for r in rows:
        if effective(r)=="expired": findings.append({"level":"high","text":f"{r['title']} expired"})
        if r["status"]=="published" and not r["evidence_url"]: findings.append({"level":"high","text":f"{r['title']} published with no evidence"})
    return {"score": round(len(good)/len(rows)*100) if rows else 0, "published": len([r for r in rows if effective(r)=="published"]), "findings": findings}

@app.get("/export.html", response_class=HTMLResponse)
def export(company: str = "Acme Cloud"):
    rows = [r for r in q("SELECT * FROM items ORDER BY kind,title") if effective(r)=="published"]
    body = "".join(f"<article><h3>{html.escape(r['title'])}</h3><p>{html.escape(r['detail'])}</p></article>" for r in rows)
    return f"<!DOCTYPE html><html><head><meta charset='utf-8'><title>{html.escape(company)} Trust Center</title></head><body><h1>{html.escape(company)} Trust Center</h1>{body}</body></html>"

@app.get("/status/{name}")
def status(name: str):
    url = PRESETS.get(name)
    if not url: raise HTTPException(404, "unknown preset")
    try:
        r = httpx.get(url, timeout=8.0); r.raise_for_status(); s = r.json().get("status", {})
        ind = str(s.get("indicator","unknown")).lower()
        if ind not in ("none","minor","major","critical","maintenance"): ind = "unknown"
        return {"name": name, "indicator": ind, "description": s.get("description","")}
    except Exception as e:
        return {"name": name, "indicator": "unknown", "description": "Check failed", "error": str(e)}
