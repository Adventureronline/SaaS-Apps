import json, os, re, sqlite3
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel
app=FastAPI(title="GrantScope API")
DB=os.environ.get("GRANTSCOPE_DB","grantscope.db")
def conn():
    c=sqlite3.connect(DB);c.row_factory=sqlite3.Row
    c.execute("CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY,provider TEXT,time TEXT,actor TEXT,action TEXT,target TEXT,detail TEXT)")
    return c
class ImportIn(BaseModel): text:str
ADMIN=re.compile(r"AdministratorAccess|roles/owner|\"Owner\"|Global Administrator|PowerUserAccess",re.I)
ESC=re.compile(r"AttachUserPolicy|AttachRolePolicy|PutUserPolicy|CreatePolicyVersion|PassRole|CreateAccessKey|setIamPolicy|roleAssignments/write",re.I)
PUBLIC=re.compile(r'"Principal"\s*:\s*"\*"|allUsers|allAuthenticatedUsers',re.I)
def parse(text):
    try:
        j=json.loads(text)
        if isinstance(j,dict) and isinstance(j.get("Records"),list):
            return [dict(provider="AWS",time=r.get("eventTime",""),actor=(r.get("userIdentity") or {}).get("arn",""),action=r.get("eventName",""),target=(r.get("requestParameters") or {}).get("userName",""),detail=json.dumps(r.get("requestParameters") or {})) for r in j["Records"]]
        arr=j if isinstance(j,list) else j.get("entries") or j.get("value") or []
        if arr and "protoPayload" in arr[0]:
            return [dict(provider="GCP",time=r.get("timestamp",""),actor=r["protoPayload"].get("authenticationInfo",{}).get("principalEmail",""),action=r["protoPayload"].get("methodName",""),target=r["protoPayload"].get("resourceName",""),detail=json.dumps(r["protoPayload"].get("request") or {})) for r in arr]
        if arr and ("operationName" in arr[0] or "caller" in arr[0]):
            return [dict(provider="Azure",time=r.get("eventTimestamp",""),actor=r.get("caller",""),action=(r.get("operationName") or {}).get("value","") if isinstance(r.get("operationName"),dict) else r.get("operationName",""),target=r.get("resourceId",""),detail=json.dumps(r.get("properties") or {})) for r in arr]
    except Exception: pass
    lines=[l for l in text.strip().splitlines() if l]
    if len(lines)<2: return []
    head=[h.strip().lower() for h in lines[0].split(",")]
    def idx(names):
        return next((head.index(n) for n in names if n in head),-1)
    ti,ai,ac,ta=idx(["time","timestamp"]),idx(["actor","caller","principal"]),idx(["action","eventname","method"]),idx(["target","resource"])
    out=[]
    for l in lines[1:]:
        c=l.split(",");out.append(dict(provider="CSV",time=c[ti] if ti>=0 else "",actor=c[ai] if ai>=0 else "",action=c[ac] if ac>=0 else "",target=c[ta] if ta>=0 else "",detail=l))
    return out
def findings(events):
    out=[]
    for e in events:
        blob=f"{e['action']} {e['target']} {e['detail']}"
        if ADMIN.search(blob): out.append(dict(severity="HIGH",title=f"Admin-level grant: {e['action']}",actor=e["actor"],target=e["target"]))
        elif ESC.search(e["action"]): out.append(dict(severity="HIGH",title=f"Privilege-escalation path: {e['action']}",actor=e["actor"],target=e["target"]))
        if PUBLIC.search(blob): out.append(dict(severity="HIGH",title="Public principal in policy",actor=e["actor"],target=e["target"]))
    return out
@app.get("/health")
def health(): return {"ok":True,"service":"grantscope"}
@app.post("/import")
def import_logs(body:ImportIn):
    events=parse(body.text)
    if not events: raise HTTPException(422,"No events parsed")
    c=conn()
    for e in events: c.execute("INSERT INTO events(provider,time,actor,action,target,detail) VALUES(?,?,?,?,?,?)",(e["provider"],e["time"],e["actor"],e["action"],e["target"],e["detail"]))
    c.commit();c.close()
    return {"imported":len(events),"provider":events[0]["provider"],"findings":findings(events)}
@app.get("/events")
def list_events():
    c=conn();rows=[dict(r) for r in c.execute("SELECT * FROM events ORDER BY id DESC LIMIT 500")];c.close();return rows
@app.get("/findings")
def list_findings():
    c=conn();rows=[dict(r) for r in c.execute("SELECT * FROM events")];c.close();return findings(rows)
