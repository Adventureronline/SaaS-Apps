import os,sqlite3,json
from fastapi import FastAPI,HTTPException
from pydantic import BaseModel
app=FastAPI(title="ShieldLedger API")
DB=os.environ.get("SQLITE_PATH","shieldledger.db")
CONTROLS=[("mfa",15),("backup",15),("patch",12),("edr",10),("dmarc",10),("passwords",8),("training",7),("access",8),("encryption",7),("incident",8)]
def db():
 c=sqlite3.connect(DB);c.execute("CREATE TABLE IF NOT EXISTS assessments(id INTEGER PRIMARY KEY,created TEXT DEFAULT CURRENT_TIMESTAMP,score INTEGER,payload TEXT)");return c
class Assessment(BaseModel): controls:list[dict]
def compute(controls):
 w=dict(CONTROLS);got=0
 for c in controls:
  if c.get("id") not in w: raise HTTPException(422,f"unknown control {c.get('id')}")
  got+=w[c["id"]]*{"yes":1,"partial":0.5}.get(c.get("status"),0)
 return round(got)
@app.get("/health")
def health(): return {"ok":True,"service":"shieldledger"}
@app.post("/assessments")
def create(a:Assessment):
 s=compute(a.controls);c=db();cur=c.execute("INSERT INTO assessments(score,payload) VALUES(?,?)",(s,json.dumps(a.controls)));c.commit()
 gaps=sorted([{"id":x["id"],"lost":dict(CONTROLS)[x["id"]]*(1-{"yes":1,"partial":0.5}.get(x.get("status"),0))} for x in a.controls if x.get("status")!="yes"],key=lambda x:-x["lost"])
 return {"id":cur.lastrowid,"score":s,"gaps":gaps}
@app.get("/assessments")
def list_all():
 c=db();return [{"id":r[0],"created":r[1],"score":r[2]} for r in c.execute("SELECT id,created,score FROM assessments ORDER BY id DESC")]
@app.get("/trend")
def trend():
 c=db();return [{"created":r[0],"score":r[1]} for r in c.execute("SELECT created,score FROM assessments ORDER BY id")]
