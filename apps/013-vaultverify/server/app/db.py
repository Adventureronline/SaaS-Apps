import os,sqlite3,pathlib
JOB_COLS="id TEXT PRIMARY KEY,name TEXT NOT NULL,source TEXT,schedule TEXT,retention_days INT,last_success TEXT,owner TEXT,rto_target_min INT,rpo_target_min INT,immutable INT,backup_timestamps TEXT,provenance TEXT,imported_at TEXT,external_key TEXT"
DRILL_COLS="id TEXT PRIMARY KEY,job_id TEXT,date TEXT,result TEXT,rto_actual_min INT,rpo_actual_min INT,checksum_ok INT,notes TEXT,created_at TEXT,rpo_source TEXT,backup_point_at TEXT"
SCHEMA=[f"CREATE TABLE IF NOT EXISTS jobs({JOB_COLS})",f"CREATE TABLE IF NOT EXISTS drills({DRILL_COLS})"]
# Columns added after first release; migrated in-place on existing databases.
MIGRATIONS={"jobs":{"immutable":"INT","backup_timestamps":"TEXT","provenance":"TEXT","imported_at":"TEXT","external_key":"TEXT"},
            "drills":{"created_at":"TEXT","rpo_source":"TEXT","backup_point_at":"TEXT"}}
class DB:
 def __init__(self,url=None):
  self.url=url or os.environ.get("DATABASE_URL","sqlite:///vaultverify.db");self.pg=self.url.startswith("postgres")
  if self.pg:
   import psycopg;from psycopg.rows import dict_row;self.conn=psycopg.connect(self.url,row_factory=dict_row,autocommit=True)
   schema=pathlib.Path(__file__).parent.parent.joinpath("schema.sql")
   if schema.exists(): self.conn.execute(schema.read_text())
  else:
   path=self.url.replace("sqlite:///","") or ":memory:";self.conn=sqlite3.connect(path,check_same_thread=False);self.conn.row_factory=sqlite3.Row
   for s in SCHEMA:self.conn.execute(s)
   for table,cols in MIGRATIONS.items():
    have=[r[1] for r in self.conn.execute(f"PRAGMA table_info({table})")]
    for col,typ in cols.items():
     if col not in have:self.conn.execute(f"ALTER TABLE {table} ADD COLUMN {col} {typ}")
   self.conn.commit()
 def q(self,sql,args=()):
  if self.pg: sql=sql.replace("?","%s")
  cur=self.conn.execute(sql,args)
  if not self.pg:self.conn.commit()
  return cur
 def all(self,sql,args=()):return [dict(r) for r in self.q(sql,args).fetchall()]
 def one(self,sql,args=()):
  r=self.q(sql,args).fetchone();return dict(r) if r else None
