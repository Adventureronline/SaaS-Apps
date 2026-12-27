import os, sqlite3
DATABASE_URL=os.environ.get("DATABASE_URL","")
def conn():
    if DATABASE_URL.startswith("postgres"):
        import psycopg as psycopg2
        c=psycopg2.connect(DATABASE_URL); return c, True
    path=os.environ.get("TRUSTFOLIO_DB") or "trustfolio.db"
    c=sqlite3.connect(path); c.row_factory=sqlite3.Row; return c, False
def init():
    c,pg=conn(); cur=c.cursor()
    cur.execute("""CREATE TABLE IF NOT EXISTS items(
      id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '', owner TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'draft', evidence_url TEXT NOT NULL DEFAULT '',
      expires TEXT NOT NULL DEFAULT '', region TEXT NOT NULL DEFAULT '')""")
    c.commit(); c.close()
def q(sql,params=(),one=False):
    c,pg=conn(); cur=c.cursor()
    if pg: sql=sql.replace("?","%s")
    cur.execute(sql,params)
    rows=[]
    if cur.description:
        cols=[d[0] for d in cur.description]
        rows=[dict(zip(cols,r)) for r in cur.fetchall()]
    c.commit(); c.close()
    return (rows[0] if rows else None) if one else rows
