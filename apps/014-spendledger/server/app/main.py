import uuid
from datetime import date
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel
from .db import DB
app=FastAPI(title="SpendLedger API",version="0.1.0"); db=DB()
class Sub(BaseModel):
    tool:str; vendor:str=""; category:str="Other"; owner:str=""; department:str=""
    amount:float; currency:str="USD"; cycle:str="monthly"; seats:int=0
    renewal:str=""; notice_days:int=30; contract_end:str=""; auto_renew:bool=True; criticality:str="important"
def monthly(s): return s["amount"] if s["cycle"]=="monthly" else s["amount"]/12 if s["cycle"]=="annual" else s["amount"]/3
@app.get("/health")
def health(): return {"status":"ok","service":"spendledger"}
@app.post("/subs",status_code=201)
def create(s:Sub):
    if s.cycle not in ("monthly","quarterly","annual"): raise HTTPException(422,"cycle must be monthly/quarterly/annual")
    if s.amount<0: raise HTTPException(422,"amount must be >= 0")
    i=uuid.uuid4().hex[:10]
    db.q("INSERT INTO subs VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (i,s.tool,s.vendor or s.tool,s.category,s.owner,s.department,s.amount,s.currency.upper(),s.cycle,s.seats,
         s.renewal or str(date.today()),s.notice_days,s.contract_end,int(s.auto_renew),s.criticality))
    return {"id":i,**s.model_dump()}
@app.get("/subs")
def subs(): return db.all("SELECT * FROM subs ORDER BY category,tool")
@app.delete("/subs/{sub_id}")
def delete(sub_id:str):
    if not db.one("SELECT id FROM subs WHERE id=?",(sub_id,)): raise HTTPException(404,"sub not found")
    db.q("DELETE FROM subs WHERE id=?",(sub_id,)); return {"deleted":sub_id}
@app.get("/intelligence")
def intelligence(home:str="USD",eur:float=0.92,gbp:float=0.79,inr:float=92.89):
    rates={"USD":1,"EUR":eur,"GBP":gbp,"INR":inr}
    rows=[]; unknown=set()
    for s in subs():
        if s["currency"]==home: m=monthly(s)
        elif s["currency"] in rates and home in rates: m=monthly(s)/rates[s["currency"]]*rates[home]
        else: unknown.add(s["currency"]); continue
        rows.append((s,m))
    total=sum(m for _,m in rows)
    cat={}; ven={}
    for s,m in rows:
        c=cat.setdefault(s["category"],{"monthly":0,"tools":[]}); c["monthly"]+=m; c["tools"].append(s["tool"])
        ven[s["vendor"]]=ven.get(s["vendor"],0)+m
    overlaps=[{"category":k,**v,"save_if_one":sum(sorted(m for s,m in rows if s["category"]==k)[:-1])}
              for k,v in cat.items() if len(v["tools"])>1]
    by_vendor=sorted(({"vendor":k,"monthly":v,"share":v/total if total else 0} for k,v in ven.items()),
                     key=lambda x:-x["monthly"])
    findings=[]
    for o in overlaps: findings.append(f"Overlap: {' + '.join(o['tools'])} in {o['category']}")
    for s in subs():
        days=(date.fromisoformat(s["renewal"])-date.today()).days
        if 0<=days<s["notice_days"] and s["auto_renew"]: findings.append(f"{s['tool']} auto-renews in {days}d, notice window passed")
        if not s["owner"]: findings.append(f"{s['tool']} has no owner")
    if unknown: findings.append(f"No FX rate for {', '.join(sorted(unknown))} — excluded, never guessed")
    return {"home":home,"monthly":round(total,2),"annual":round(total*12,2),
            "by_category":[{"category":k,**v} for k,v in sorted(cat.items(),key=lambda x:-x[1]["monthly"])],
            "overlaps":overlaps,"by_vendor":by_vendor,
            "hhi":round(sum((v["share"]*100)**2 for v in by_vendor)),
            "unknown_fx":sorted(unknown),"findings":findings}
