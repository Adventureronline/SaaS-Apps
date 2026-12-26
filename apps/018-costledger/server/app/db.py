import os,sqlite3,json
class DB:
 def __init__(self,path=None):
  self.url=os.environ.get("DATABASE_URL","")
  self.pg=self.url.startswith("postgres")
  if self.pg:
   import psycopg;self.c=psycopg.connect(self.url,autocommit=True)
   schema=open(os.path.join(os.path.dirname(__file__),"..","schema.sql")).read()
   with self.c.cursor() as cur:cur.execute(schema)
  else:
   self.c=sqlite3.connect(path or os.environ.get("DB_PATH","costledger.db"),check_same_thread=False);self.c.row_factory=sqlite3.Row
   self.c.execute("CREATE TABLE IF NOT EXISTS rows(id TEXT PRIMARY KEY,data TEXT)");self.c.commit()
 def put(self,i,d):
  if self.pg:
   with self.c.cursor() as cur:cur.execute("INSERT INTO bill_rows(id,data) VALUES(%s,%s::jsonb) ON CONFLICT(id) DO UPDATE SET data=EXCLUDED.data",(i,json.dumps(d)))
  else:self.c.execute("INSERT OR REPLACE INTO rows VALUES(?,?)",(i,json.dumps(d)));self.c.commit()
 def all(self):
  if self.pg:
   with self.c.cursor() as cur:cur.execute("SELECT data FROM bill_rows");return[r[0] for r in cur.fetchall()]
  return[json.loads(r[0]) for r in self.c.execute("SELECT data FROM rows")]
 def delete(self,i):
  if self.pg:
   with self.c.cursor() as cur:cur.execute("DELETE FROM bill_rows WHERE id=%s",(i,));return cur.rowcount
  cur=self.c.execute("DELETE FROM rows WHERE id=?",(i,));self.c.commit();return cur.rowcount
