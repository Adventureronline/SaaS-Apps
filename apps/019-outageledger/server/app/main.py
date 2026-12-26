import time, uuid
import httpx
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel
from .db import init, q

app = FastAPI(title="OutageLedger API")
init()

PRESETS = [
 ("GitHub","https://www.githubstatus.com/api/v2/status.json","CI builds,Code hosting","Platform","critical"),
 ("Cloudflare","https://www.cloudflarestatus.com/api/v2/status.json","CDN,DNS","Platform","critical"),
 ("Discord","https://discordstatus.com/api/v2/status.json","Community,Support chat","Support","normal"),
 ("OpenAI","https://status.openai.com/api/v2/status.json","AI chat,Embeddings","AI","high"),
 ("Vercel","https://www.vercel-status.com/api/v2/status.json","Web hosting,Deploys","Platform","high"),
 ("Atlassian","https://status.atlassian.com/api/v2/status.json","Jira,Confluence","IT","normal"),
]
OK = {"none","minor","major","critical","maintenance"}

class DepIn(BaseModel):
    name: str; status_url: str; features: str = ""; owner: str = "Platform"; criticality: str = "high"

def parse_status(payload):
    s = (payload or {}).get("status") or {}
    ind = str(s.get("indicator","")).lower()
    return (ind if ind in OK else "unknown"), str(s.get("description","No description"))

@app.get("/health")
def health(): return {"ok": True, "app": "outageledger"}

@app.get("/presets")
def presets(): return [{"name":n,"status_url":u,"features":f,"owner":o,"criticality":c} for n,u,f,o,c in PRESETS]

@app.post("/dependencies", status_code=201)
def add_dep(d: DepIn):
    if not d.status_url.startswith("https://"):
        raise HTTPException(422, "status_url must be https")
    dep_id = uuid.uuid4().hex[:12]
    q("INSERT INTO dependencies(id,name,status_url,features,owner,criticality) VALUES(?,?,?,?,?,?)",
      (dep_id,d.name,d.status_url,d.features,d.owner,d.criticality))
    return {"id": dep_id, **d.model_dump()}

@app.get("/dependencies")
def list_deps(): return q("SELECT * FROM dependencies ORDER BY name")

@app.post("/dependencies/{dep_id}/check")
def check(dep_id: str):
    dep = q("SELECT * FROM dependencies WHERE id=?", (dep_id,), one=True)
    if not dep: raise HTTPException(404, "dependency not found")
    t0 = time.time()
    try:
        r = httpx.get(dep["status_url"], timeout=8, follow_redirects=True)
        r.raise_for_status()
        ind, desc = parse_status(r.json()); err = ""
        latency = int((time.time()-t0)*1000)
    except Exception as e:  # unknown, never guessed operational
        ind, desc, err, latency = "unknown", "Check failed", str(e), None
    at = int(time.time()*1000)
    q("INSERT INTO checks(dep_id,at,indicator,description,latency_ms,error) VALUES(?,?,?,?,?,?)",
      (dep_id,at,ind,desc,latency,err))
    incident = None
    if ind in ("major","critical"):
        open_inc = q("SELECT * FROM incidents WHERE dep_id=? AND resolved_at IS NULL",(dep_id,),one=True)
        if not open_inc:
            incident = uuid.uuid4().hex[:12]
            q("INSERT INTO incidents(id,dep_id,title,started_at,impact,note) VALUES(?,?,?,?,?,?)",
              (incident,dep_id,f"{dep['name']}: {desc}",at,ind,"Auto-logged from live status check"))
    return {"dep_id":dep_id,"at":at,"indicator":ind,"description":desc,"latency_ms":latency,"error":err,"incident_id":incident}

@app.get("/impact")
def impact():
    out=[]
    for dep in q("SELECT * FROM dependencies"):
        last=q("SELECT * FROM checks WHERE dep_id=? ORDER BY at DESC LIMIT 1",(dep["id"],),one=True)
        if last and last["indicator"] in ("minor","major","critical","maintenance"):
            for f in [x.strip() for x in dep["features"].split(",") if x.strip()]:
                out.append({"feature":f,"dependency":dep["name"],"indicator":last["indicator"]})
    return {"impacted":out,"count":len(out)}

@app.get("/incidents")
def incidents(): return q("SELECT * FROM incidents ORDER BY started_at DESC")

@app.post("/incidents/{incident_id}/resolve")
def resolve(incident_id: str):
    inc=q("SELECT * FROM incidents WHERE id=?",(incident_id,),one=True)
    if not inc: raise HTTPException(404,"incident not found")
    at=int(time.time()*1000)
    q("UPDATE incidents SET resolved_at=? WHERE id=?",(at,incident_id))
    return {"id":incident_id,"resolved_at":at,"duration_min":round((at-inc["started_at"])/60000)}
