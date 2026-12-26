import hashlib,uuid
from datetime import date
from fastapi import FastAPI,UploadFile,HTTPException
from pydantic import BaseModel
from .db import DB
app=FastAPI(title="VaultVerify API",version="0.1.0");db=DB()
class Job(BaseModel):
 name:str;source:str="";schedule:str="daily";retention_days:int=30;last_success:str="";owner:str="";rto_target_min:int=240;rpo_target_min:int=1440
class Drill(BaseModel):
 job_id:str;result:str;rto_actual_min:int;rpo_actual_min:int;checksum_ok:bool|None=None;notes:str="";date:str=""
@app.get("/health")
def health():return {"status":"ok","service":"vaultverify"}
@app.post("/jobs",status_code=201)
def create_job(j:Job):
 i=uuid.uuid4().hex[:10];db.q("INSERT INTO jobs VALUES(?,?,?,?,?,?,?,?,?)",(i,j.name,j.source,j.schedule,j.retention_days,j.last_success or str(date.today()),j.owner,j.rto_target_min,j.rpo_target_min));return {"id":i,**j.model_dump()}
@app.get("/jobs")
def jobs():return db.all("SELECT * FROM jobs ORDER BY name")
@app.post("/drills",status_code=201)
def create_drill(d:Drill):
 if d.result not in ("pass","partial","fail"):raise HTTPException(422,"result must be pass/partial/fail")
 if not db.one("SELECT id FROM jobs WHERE id=?",(d.job_id,)):raise HTTPException(404,"job not found")
 i=uuid.uuid4().hex[:10];db.q("INSERT INTO drills VALUES(?,?,?,?,?,?,?,?)",(i,d.job_id,d.date or str(date.today()),d.result,d.rto_actual_min,d.rpo_actual_min,None if d.checksum_ok is None else int(d.checksum_ok),d.notes));return {"id":i,**d.model_dump()}
@app.get("/coverage")
def coverage():
 rows=[]
 for j in jobs():
  last=db.one("SELECT * FROM drills WHERE job_id=? ORDER BY date DESC LIMIT 1",(j["id"],));gaps=[]
  if not last:gaps.append("never restore-tested")
  else:
   age=(date.today()-date.fromisoformat(last["date"])).days
   if age>30:gaps.append(f"untested {age}d (>30)")
   if last["result"]=="fail":gaps.append("last drill FAILED")
   if last["rto_actual_min"]>j["rto_target_min"]:gaps.append("RTO over target")
   if last["rpo_actual_min"]>j["rpo_target_min"]:gaps.append("RPO over target")
   if last["checksum_ok"]==0:gaps.append("checksum mismatch")
  rows.append({"job":j,"last_drill":last,"gaps":gaps,"verified":bool(last and last["result"]=="pass" and not gaps)})
 v=sum(r["verified"] for r in rows);return {"verified":v,"total":len(rows),"pct":round(v/len(rows)*100) if rows else 0,"rows":rows}
@app.post("/hash")
async def hash_file(file:UploadFile,expected:str=""):
 h=hashlib.sha256();size=0
 while chunk:=await file.read(1024*1024):h.update(chunk);size+=len(chunk)
 digest=h.hexdigest();return {"filename":file.filename,"size":size,"sha256":digest,"match":(digest==expected.lower()) if expected else None}
