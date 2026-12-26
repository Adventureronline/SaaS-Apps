import uuid
from fastapi import FastAPI,HTTPException
from pydantic import BaseModel
from .db import DB
app=FastAPI(title="CostLedger API");db=DB()
class Row(BaseModel):
 date:str;provider:str;service:str;resource:str;amount:float;currency:str="USD";team:str="";product:str="";env:str="";utilization:float|None=None;tags:str=""
@app.get("/health")
def health():return{"ok":True,"service":"costledger"}
@app.post("/rows")
def add(r:Row):
 if r.amount<0:raise HTTPException(422,"amount must be >= 0")
 d=r.model_dump();d["id"]=uuid.uuid4().hex[:8];db.put(d["id"],d);return d
@app.get("/rows")
def rows():return db.all()
@app.delete("/rows/{i}")
def delete(i:str):
 if not db.delete(i):raise HTTPException(404,"not found")
 return{"deleted":i}
@app.get("/attribution")
def attribution():
 rows=db.all();months=sorted({r["date"][:7] for r in rows});latest=months[-1] if months else ""
 cur=[r for r in rows if r["date"].startswith(latest)]
 def by(k):
  m={}
  for r in cur:m[r.get(k) or "Untagged"]=m.get(r.get(k) or "Untagged",0)+r["amount"]
  return[{"name":k,"amount":v} for k,v in sorted(m.items(),key=lambda x:-x[1])]
 findings=[]
 for r in cur:
  if not r.get("team") or not r.get("product") or not r.get("env"):findings.append({"sev":"HIGH","text":f"Untagged {r['resource']} {r['amount']}/mo"})
  if r.get("utilization") is not None and r["utilization"]<10:findings.append({"sev":"HIGH","text":f"Idle {r['resource']} at {r['utilization']}%"})
 return{"month":latest,"total":sum(r["amount"] for r in cur),"by_team":by("team"),"by_product":by("product"),"by_env":by("env"),"findings":findings}
