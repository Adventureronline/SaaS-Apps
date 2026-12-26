import os,sqlite3,pathlib
SCHEMA=["CREATE TABLE IF NOT EXISTS subs(id TEXT PRIMARY KEY,tool TEXT NOT NULL,vendor TEXT,category TEXT,owner TEXT,department TEXT,amount REAL,currency TEXT,cycle TEXT,seats INT,renewal TEXT,notice_days INT,contract_end TEXT,auto_renew INT,criticality TEXT)"]
class DB:
 def __init__(self,url=None):
  self.url=url or os.environ.get("DATABASE_URL","sqlite:///spendledger.db");self.pg=self.url.startswith("postgres")
  if self.pg:
   import psycopg;from psycopg.rows import dict_row;self.conn=psycopg.connect(self.url,row_factory=dict_row,autocommit=True)
   schema=pathlib.Path(__file__).parent.parent.joinpath("schema.sql")
   if schema.exists(): self.conn.execute(schema.read_text())
  else:
   path=self.url.replace("sqlite:///","") or ":memory:";self.conn=sqlite3.connect(path,check_same_thread=False);self.conn.row_factory=sqlite3.Row
   for s in SCHEMA:self.conn.execute(s)
   self.conn.commit()
 def q(self,sql,args=()):
  if self.pg: sql=sql.replace("?","%s")
  cur=self.conn.execute(sql,args)
  if not self.pg:self.conn.commit()
  return cur
 def all(self,sql,args=()):return [dict(r) for r in self.q(sql,args).fetchall()]
 def one(self,sql,args=()):
  r=self.q(sql,args).fetchone();return dict(r) if r else None
