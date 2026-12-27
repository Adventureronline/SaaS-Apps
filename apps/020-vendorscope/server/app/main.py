import re,uuid
from datetime import date
from fastapi import FastAPI,HTTPException
from pydantic import BaseModel,Field
import httpx
from . import db
app=FastAPI(title="VendorScope API")
db.init()
class Evidence(BaseModel):
    type:str; expiry:str
class Questionnaire(BaseModel):
    total:int=0; answered:int=0
class VendorIn(BaseModel):
    name:str; domain:str; category:str="SaaS"; owner:str=""; criticality:str="medium"
    dataAccess:str=""; contractEnd:str=""; reviewDue:str; evidence:list[Evidence]=[]
    subprocessors:list[str]=[]; questionnaire:Questionnaire=Field(default_factory=Questionnaire)
    dmarc:str|None=None; spf:bool|None=None
def days(d):
    try:return (date.fromisoformat(d)-date.today()).days
    except:return 9999
def score(v):
    s=100;reasons=[]
    for e in v.get("evidence",[]):
        d=days(e["expiry"])
        if d<0:s-=20;reasons.append(f'{e["type"]} expired {-d}d ago -20')
        elif d<=30:s-=8;reasons.append(f'{e["type"]} expires in {d}d -8')
    if not v.get("evidence"):s-=25;reasons.append("No security evidence on file -25")
    rd=days(v["reviewDue"])
    if rd<0:s-=15;reasons.append(f"Review overdue {-rd}d -15")
    elif rd<=30:s-=5;reasons.append(f"Review due in {rd}d -5")
    q=v.get("questionnaire",{})
    if q.get("total",0)>0:
        pen=round((1-q["answered"]/q["total"])*20)
        if pen:s-=pen;reasons.append(f'Questionnaire {q["answered"]}/{q["total"]} -{pen}')
    else:s-=10;reasons.append("No questionnaire sent -10")
    dm=v.get("dmarc")
    if dm=="missing":s-=12;reasons.append("DMARC missing (live check) -12")
    elif dm=="none":s-=6;reasons.append("DMARC p=none, not enforced -6")
    elif dm=="quarantine":s-=2;reasons.append("DMARC quarantine -2")
    if v.get("spf") is False:s-=6;reasons.append("SPF missing (live check) -6")
    if not v.get("owner"):s-=8;reasons.append("No internal owner -8")
    if len(v.get("subprocessors",[]))>10:s-=5;reasons.append(f'{len(v["subprocessors"])} subprocessors -5')
    s=max(0,min(100,s))
    return {"score":s,"band":"Trusted" if s>=80 else "Watch" if s>=60 else "At risk" if s>=40 else "Critical","reasons":reasons}
@app.get("/health")
def health():return {"ok":True,"app":"VendorScope"}
@app.post("/vendors",status_code=201)
def create(v:VendorIn):
    if not re.fullmatch(r"[a-z0-9.-]+\.[a-z]{2,}",v.domain.lower()):raise HTTPException(422,"invalid domain")
    d=v.model_dump();d["id"]=uuid.uuid4().hex[:10];db.put(d);return {**d,**score(d)}
@app.get("/vendors")
def listv():return [{**v,**score(v)} for v in db.allv()]
@app.get("/vendors/{vid}")
def getv(vid:str):
    for v in db.allv():
        if v["id"]==vid:return {**v,**score(v)}
    raise HTTPException(404,"vendor not found")
@app.delete("/vendors/{vid}")
def delv(vid:str):
    if not db.delete(vid):raise HTTPException(404,"vendor not found")
    return {"deleted":vid}
@app.get("/reviews/due")
def due():return sorted([{**v,**score(v)} for v in db.allv()],key=lambda x:x["reviewDue"])
@app.post("/vendors/{vid}/live-check")
async def live(vid:str):
    vs=db.allv();v=next((x for x in vs if x["id"]==vid),None)
    if not v:raise HTTPException(404,"vendor not found")
    async with httpx.AsyncClient(timeout=10) as c:
        async def q(name):
            r=await c.get("https://cloudflare-dns.com/dns-query",params={"name":name,"type":"TXT"},headers={"accept":"application/dns-json"})
            r.raise_for_status();return [str(a["data"]).strip('"') for a in r.json().get("Answer",[])]
        dm,root=await q("_dmarc."+v["domain"]),await q(v["domain"])
    rec=next((t for t in dm if "v=DMARC1" in t.upper()),"")
    m=re.search(r"p\s*=\s*(none|quarantine|reject)",rec,re.I)
    v["dmarc"]=m.group(1).lower() if m else "missing"
    v["spf"]=any("v=spf1" in t.lower() for t in root)
    db.put(v);return {**v,**score(v)}
