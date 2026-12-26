from datetime import date
from fastapi import FastAPI,HTTPException
from pydantic import BaseModel
from . import db
app=FastAPI(title="AccessWarden API")
class Grant(BaseModel):
    app:str;email:str;role:str="member";admin:bool=False;mfa:bool=False
    external:bool=False;employment:str="active";last_login:str="";review:str="pending"
class Decision(BaseModel): review:str
@app.get("/health")
def health():return {"status":"ok","service":"accesswarden"}
@app.post("/grants",status_code=201)
def create(g:Grant):return db.add(g.model_dump())
@app.get("/grants")
def list_grants():return db.all_grants()
@app.post("/grants/{gid}/review")
def review(gid:str,d:Decision):
    if d.review not in("approved","revoke","pending"):raise HTTPException(422,"bad decision")
    if not db.decide(gid,d.review):raise HTTPException(404,"grant not found")
    return {"id":gid,"review":d.review}
@app.get("/findings")
def findings():
    out=[];grants=db.all_grants();today=date.today()
    for x in grants:
        if x["employment"]=="leaver":out.append({"kind":"Leaver still has access","severity":"high","detail":f'{x["email"]} in {x["app"]}'})
        if x["admin"] and not x["mfa"]:out.append({"kind":"Admin without MFA","severity":"high","detail":f'{x["email"]} in {x["app"]}'})
        elif not x["mfa"]:out.append({"kind":"No MFA","severity":"medium","detail":f'{x["email"]} in {x["app"]}'})
        try:dormant=(today-date.fromisoformat(str(x["last_login"])[:10])).days>90
        except Exception:dormant=True
        if dormant:out.append({"kind":"Dormant 90d+","severity":"high" if x["admin"] else "medium","detail":f'{x["email"]} in {x["app"]}'})
        if x["external"]:out.append({"kind":"External user","severity":"high" if x["admin"] else "low","detail":f'{x["email"]} in {x["app"]}'})
    from collections import Counter
    for a,n in Counter(x["app"] for x in grants if x["admin"]).items():
        if n>3:out.append({"kind":"Admin sprawl","severity":"medium","detail":f"{a} has {n} admins"})
    return {"count":len(out),"high":sum(1 for f in out if f["severity"]=="high"),"findings":out}
