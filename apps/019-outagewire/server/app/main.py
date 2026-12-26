import re, time, uuid
from urllib.parse import urlparse
import httpx
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel
from .db import init, q

app = FastAPI(title="OutageWire API")
init()

PRESETS = [
 ("GitHub","https://www.githubstatus.com/api/v2/status.json","CI builds,Code hosting,Pull-request reviews","Platform","critical"),
 ("Cloudflare","https://www.cloudflarestatus.com/api/v2/status.json","CDN,DNS,Web application firewall","Platform","critical"),
 ("Discord","https://discordstatus.com/api/v2/status.json","Community,Support chat,Release announcements","Support","normal"),
 ("OpenAI","https://status.openai.com/api/v2/status.json","AI chat,Embeddings,Content moderation","AI","high"),
 ("Vercel","https://www.vercel-status.com/api/v2/status.json","Web hosting,Deploys,Preview environments","Platform","high"),
 ("Atlassian","https://status.atlassian.com/api/v2/status.json","Jira,Confluence,Incident comms","IT","normal"),
]
SYNONYMS = {"none":"none","operational":"none","ok":"none","up":"none","minor":"minor",
 "degraded":"minor","partial":"minor","partial_outage":"major","major":"major",
 "major_outage":"major","critical":"critical","outage":"critical","down":"critical",
 "maintenance":"maintenance","under_maintenance":"maintenance","scheduled_maintenance":"maintenance"}
RANK = {"unknown":-1,"none":0,"maintenance":1,"minor":2,"major":3,"critical":4}
def normalize_indicator(raw):
    return SYNONYMS.get(re.sub(r"[\s-]+","_",str(raw or "").strip().lower()),"unknown")

class DepIn(BaseModel):
    name: str; status_url: str; features: str = ""; owner: str = "Platform"; criticality: str = "high"

def parse_status(payload):
    # Forgiving about casing/synonyms/components, never guesses operational.
    if not isinstance(payload, dict):
        return "unknown", "Unrecognised status payload"
    s = payload.get("status")
    if not isinstance(s, dict): s = {}
    ind = normalize_indicator(s.get("indicator"))
    desc = str(s.get("description") or "").strip()
    if ind == "unknown" and isinstance(payload.get("components"), list):
        for c in payload["components"]:
            ci = normalize_indicator(c.get("status") if isinstance(c, dict) else None)
            if RANK[ci] > RANK[ind]: ind = ci
        if ind != "unknown" and not desc: desc = "Derived from component statuses"
    if not desc:
        desc = "All Systems Operational" if ind == "none" else "No description" if ind == "unknown" else f"Status: {ind}"
    return ind, desc

def validate_dep(d):
    name = " ".join(d.name.split())
    if not 2 <= len(name) <= 60: raise HTTPException(422, "name must be 2-60 characters")
    u = urlparse(d.status_url.strip())
    if u.scheme != "https": raise HTTPException(422, "status_url must be https")
    if u.username or u.password: raise HTTPException(422, "status_url must not contain credentials")
    if "." not in (u.hostname or ""): raise HTTPException(422, "status_url host looks incomplete")
    if not u.path.endswith("/api/v2/status.json"):
        raise HTTPException(422, "status_url must end in /api/v2/status.json (Statuspage JSON feed)")
    if d.criticality not in ("critical","high","normal"):
        raise HTTPException(422, "criticality must be critical, high or normal")
    clean_url = f"https://{u.netloc}{u.path}"
    for row in q("SELECT name,status_url FROM dependencies"):
        if row["status_url"].rstrip("/") == clean_url.rstrip("/"):
            raise HTTPException(409, "dependency with this status_url already exists")
        if row["name"].lower() == name.lower():
            raise HTTPException(409, "dependency with this name already exists")
    features = ",".join(dict.fromkeys(f.strip() for f in d.features.split(",") if f.strip()))
    return name, clean_url, features

@app.get("/health")
def health(): return {"ok": True, "app": "outagewire"}

@app.get("/presets")
def presets(): return [{"name":n,"status_url":u,"features":f,"owner":o,"criticality":c} for n,u,f,o,c in PRESETS]

@app.post("/dependencies", status_code=201)
def add_dep(d: DepIn):
    name, clean_url, features = validate_dep(d)
    dep_id = uuid.uuid4().hex[:12]
    q("INSERT INTO dependencies(id,name,status_url,features,owner,criticality) VALUES(?,?,?,?,?,?)",
      (dep_id,name,clean_url,features,d.owner.strip()[:40] or "Platform",d.criticality))
    return {"id": dep_id, "name": name, "status_url": clean_url, "features": features,
            "owner": d.owner.strip()[:40] or "Platform", "criticality": d.criticality}

@app.get("/dependencies")
def list_deps(): return q("SELECT * FROM dependencies ORDER BY name")

@app.post("/dependencies/{dep_id}/check")
def check(dep_id: str):
    dep = q("SELECT * FROM dependencies WHERE id=?", (dep_id,), one=True)
    if not dep: raise HTTPException(404, "dependency not found")
    t0 = time.time()
    try:
        r = httpx.get(dep["status_url"], timeout=httpx.Timeout(8.0, connect=4.0),
                      follow_redirects=True, headers={"Accept":"application/json"})
        r.raise_for_status()
        try:
            payload = r.json()
        except ValueError:
            raise ValueError("Status page did not return JSON (not a Statuspage /api/v2/status.json feed?)")
        ind, desc = parse_status(payload); err = ""
        latency = int((time.time()-t0)*1000)
    except httpx.TimeoutException:  # unknown, never guessed operational
        ind, desc, err, latency = "unknown", "Check failed", "Timed out after 8s waiting for the status page", None
    except Exception as e:
        ind, desc, err, latency = "unknown", "Check failed", str(e), None
    at = int(time.time()*1000)
    q("INSERT INTO checks(dep_id,at,indicator,description,latency_ms,error) VALUES(?,?,?,?,?,?)",
      (dep_id,at,ind,desc,latency,err))
    incident = None
    if ind in ("major","critical"):
        title = f"{dep['name']}: {desc}"
        open_inc = q("SELECT * FROM incidents WHERE dep_id=? AND resolved_at IS NULL",(dep_id,),one=True)
        recent_dup = q("SELECT * FROM incidents WHERE dep_id=? AND lower(title)=lower(?) AND started_at>?",
                       (dep_id, title, at - 6*3600*1000), one=True)
        if not open_inc and not recent_dup:
            incident = uuid.uuid4().hex[:12]
            q("INSERT INTO incidents(id,dep_id,title,started_at,impact,note) VALUES(?,?,?,?,?,?)",
              (incident,dep_id,title,at,ind,"Auto-logged from live status check"))
    return {"dep_id":dep_id,"at":at,"indicator":ind,"description":desc,"latency_ms":latency,"error":err,"incident_id":incident}

@app.get("/impact")
def impact():
    out=[]
    for dep in q("SELECT * FROM dependencies"):
        last=q("SELECT * FROM checks WHERE dep_id=? ORDER BY at DESC LIMIT 1",(dep["id"],),one=True)
        if last and last["indicator"] in ("minor","major","critical","maintenance"):
            for f in [x.strip() for x in dep["features"].split(",") if x.strip()]:
                out.append({"feature":f,"dependency":dep["name"],"indicator":last["indicator"]})
    out.sort(key=lambda x: (-RANK[x["indicator"]], x["feature"]))
    return {"impacted":out,"count":len(out)}

@app.get("/incidents")
def incidents(): return q("SELECT * FROM incidents ORDER BY started_at DESC")

@app.post("/incidents/{incident_id}/resolve")
def resolve(incident_id: str):
    inc=q("SELECT * FROM incidents WHERE id=?",(incident_id,),one=True)
    if not inc: raise HTTPException(404,"incident not found")
    if inc["resolved_at"]:  # idempotent: never extend a resolved duration/MTTR
        return {"id":incident_id,"resolved_at":inc["resolved_at"],
                "duration_min":round((inc["resolved_at"]-inc["started_at"])/60000)}
    at=int(time.time()*1000)
    q("UPDATE incidents SET resolved_at=? WHERE id=?",(at,incident_id))
    return {"id":incident_id,"resolved_at":at,"duration_min":round((at-inc["started_at"])/60000)}
