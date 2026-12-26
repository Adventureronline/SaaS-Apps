import os,re,sqlite3,uuid
from datetime import date
from fastapi import FastAPI,HTTPException
from pydantic import BaseModel
app=FastAPI(title="AnswerLedger API",description="Approved-answer bank matching. No LLM, expired answers never matched, gaps stay gaps.")
DB=os.environ.get("SQLITE_PATH","/tmp/answerledger.db")
STOP=set("do you your the a an is are have has how what when where which who with for and or to of in on at by we our us it this that be been can could please describe provide list state".split())
def db():
 c=sqlite3.connect(DB);c.row_factory=sqlite3.Row
 c.executescript("CREATE TABLE IF NOT EXISTS answers(id TEXT PRIMARY KEY,topic TEXT,question TEXT,answer TEXT,evidence TEXT,owner TEXT,approved_by TEXT,approved_at TEXT,expires_at TEXT,keywords TEXT);CREATE TABLE IF NOT EXISTS questions(id TEXT PRIMARY KEY,text TEXT,section TEXT,status TEXT,answer_id TEXT,confidence INTEGER DEFAULT 0);")
 return c
class AnswerIn(BaseModel):
 topic:str;answer:str;evidence:str="";owner:str="";approved_by:str;expires_at:str="";keywords:str="";question:str=""
class QIn(BaseModel): text:str;section:str="General"
def tokens(s):return list(dict.fromkeys(w for w in re.sub(r'[^a-z0-9 ]',' ',s.lower()).split() if len(w)>2 and w not in STOP))
def match(q,bank):
 qt=tokens(q);best=None
 for a in bank:
  if a["expires_at"] and a["expires_at"]<date.today().isoformat():continue
  kw=tokens(a["keywords"]+" "+a["topic"]+" "+(a["question"] or ""))
  hit=sum(1 for t in qt if t in kw or (len(t)>4 and any(k.startswith(t[:5]) for k in kw)))
  score=round(hit/len(qt)*100) if qt else 0
  if not best or score>best[1]:best=(a,score)
 return best if best and best[1]>=25 else None
@app.get("/health")
def health():return{"ok":True,"service":"answerledger"}
@app.post("/answers")
def add_answer(a:AnswerIn):
 if not a.approved_by.strip():raise HTTPException(422,"approver required")
 i=uuid.uuid4().hex[:8];c=db();c.execute("INSERT INTO answers VALUES(?,?,?,?,?,?,?,?,?,?)",(i,a.topic,a.question or a.topic,a.answer,a.evidence,a.owner,a.approved_by,date.today().isoformat(),a.expires_at,a.keywords));c.commit();return{"id":i}
@app.get("/answers")
def list_answers():c=db();return[dict(r) for r in c.execute("SELECT * FROM answers")]
@app.post("/questions")
def add_q(q:QIn):
 i=uuid.uuid4().hex[:8];c=db();c.execute("INSERT INTO questions VALUES(?,?,?,?,NULL,0)",(i,q.text,q.section,"unanswered"));c.commit();return{"id":i}
@app.post("/match")
def run_match():
 c=db();bank=[dict(r) for r in c.execute("SELECT * FROM answers")];out=[]
 for q in c.execute("SELECT * FROM questions WHERE status!='approved'").fetchall():
  m=match(q["text"],bank)
  if m:c.execute("UPDATE questions SET status='matched',answer_id=?,confidence=? WHERE id=?",(m[0]["id"],m[1],q["id"]));out.append({"id":q["id"],"status":"matched","confidence":m[1],"answer_id":m[0]["id"]})
  else:c.execute("UPDATE questions SET status='gap',answer_id=NULL,confidence=0 WHERE id=?",(q["id"],));out.append({"id":q["id"],"status":"gap","confidence":0})
 c.commit();return out
@app.get("/questions")
def list_q():c=db();return[dict(r) for r in c.execute("SELECT * FROM questions")]
@app.post("/questions/{qid}/approve")
def approve(qid:str):
 c=db();r=c.execute("SELECT status FROM questions WHERE id=?",(qid,)).fetchone()
 if not r:raise HTTPException(404,"not found")
 if r["status"]!="matched":raise HTTPException(409,"only matched questions can be approved; gaps need a bank answer first")
 c.execute("UPDATE questions SET status='approved' WHERE id=?",(qid,));c.commit();return{"id":qid,"status":"approved"}
@app.get("/gaps")
def gaps():c=db();return[dict(r) for r in c.execute("SELECT * FROM questions WHERE status='gap'")]
@app.get("/stale")
def stale():c=db();return[dict(r) for r in c.execute("SELECT * FROM answers WHERE expires_at!='' AND expires_at<?",(date.today().isoformat(),))]
