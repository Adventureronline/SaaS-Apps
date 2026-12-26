from datetime import date
from fastapi import FastAPI,HTTPException
from pydantic import BaseModel
from . import db
app=FastAPI(title="DocWarden API",description="AI compliance document register. Not legal advice.")
REQUIRED=["Model Card","DPIA","Risk Assessment","Transparency Notice","Human Oversight Plan"]
FRAMEWORKS={"EU AI Act":["Risk classification","Technical documentation","Record-keeping / logs","Transparency to users","Human oversight","Accuracy & robustness","Data governance"],"NIST AI RMF":["Govern","Map","Measure","Manage"],"ISO 42001":["AI management system","AI policy","Risk & impact assessment","Lifecycle controls","Monitoring & review"]}
class Doc(BaseModel):
    title:str;type:str="AI Policy";system:str="";owner:str="";approver:str=""
    status:str="draft";framework:str="EU AI Act";control:str="";evidence:str="";expiry:str=""
def days_to(s):
    try:return (date.fromisoformat(str(s)[:10])-date.today()).days
    except Exception:return 9999
@app.get("/health")
def health():return {"status":"ok","service":"docwarden"}
@app.post("/documents",status_code=201)
def create(d:Doc):
    if not d.title.strip():raise HTTPException(422,"title required")
    return db.add(d.model_dump())
@app.get("/documents")
def list_docs():return db.all_docs()
@app.post("/documents/{did}/approve")
def approve(did:str):
    d=db.get(did)
    if not d:raise HTTPException(404,"document not found")
    if not d["evidence"] or not d["approver"]:raise HTTPException(409,"evidence link and approver required to approve")
    d["status"]="approved";return db.update(d)
@app.get("/frameworks")
def frameworks():return FRAMEWORKS
@app.get("/gaps")
def gaps():
    docs=db.all_docs();out=[]
    for d in docs:
        n=days_to(d["expiry"])
        if n<0:out.append({"kind":"Expired document","severity":"high","detail":f'{d["title"]} expired {-n}d ago'})
        elif n<=30:out.append({"kind":"Expiring ≤30d","severity":"medium","detail":f'{d["title"]} expires in {n}d'})
        if d["status"]!="approved":out.append({"kind":"Not approved","severity":"medium","detail":d["title"]})
        if not d["owner"]:out.append({"kind":"No owner","severity":"high","detail":d["title"]})
        if not d["evidence"]:out.append({"kind":"No evidence link","severity":"medium","detail":d["title"]})
    systems=sorted({d["system"] for d in docs if d["system"]})
    have=0
    for s in systems:
        for t in REQUIRED:
            if any(d["system"]==s and d["type"]==t and d["status"]=="approved" and days_to(d["expiry"])>=0 for d in docs):have+=1
            else:out.append({"kind":"Missing required document","severity":"high","detail":f"{s}: no approved, in-date {t}"})
    total=len(systems)*len(REQUIRED)
    return {"count":len(out),"high":sum(1 for f in out if f["severity"]=="high"),
            "coverage_pct":round(have/total*100) if total else 0,"have":have,"total":total,"gaps":out}
