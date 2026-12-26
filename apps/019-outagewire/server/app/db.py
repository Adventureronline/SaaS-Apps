import os, sqlite3
DATABASE_URL=os.environ.get("DATABASE_URL","")
def conn():
    if DATABASE_URL.startswith("postgres"):
        import psycopg as psycopg2
        c=psycopg2.connect(DATABASE_URL); return c, True
    path=os.environ.get("OUTAGEWIRE_DB") or os.environ.get("OUTAGELEDGER_DB","outagewire.db")  # OUTAGELEDGER_DB = pre-rename fallback
    c=sqlite3.connect(path); c.row_factory=sqlite3.Row; return c, False
def init():
    c,pg=conn(); cur=c.cursor()
    cur.execute("""CREATE TABLE IF NOT EXISTS dependencies(
      id TEXT PRIMARY KEY, name TEXT NOT NULL, status_url TEXT NOT NULL,
      features TEXT NOT NULL DEFAULT '', owner TEXT NOT NULL DEFAULT 'Platform',
      criticality TEXT NOT NULL DEFAULT 'high')""")
    cur.execute("""CREATE TABLE IF NOT EXISTS checks(
      id INTEGER PRIMARY KEY AUTOINCREMENT, dep_id TEXT NOT NULL,
      at BIGINT NOT NULL, indicator TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
      latency_ms INTEGER, error TEXT NOT NULL DEFAULT '')""" if not pg else
      """CREATE TABLE IF NOT EXISTS checks(
      id SERIAL PRIMARY KEY, dep_id TEXT NOT NULL,
      at BIGINT NOT NULL, indicator TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
      latency_ms INTEGER, error TEXT NOT NULL DEFAULT '')""")
    cur.execute("""CREATE TABLE IF NOT EXISTS incidents(
      id TEXT PRIMARY KEY, dep_id TEXT NOT NULL, title TEXT NOT NULL,
      started_at BIGINT NOT NULL, resolved_at BIGINT,
      impact TEXT NOT NULL DEFAULT 'major', note TEXT NOT NULL DEFAULT '')""")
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
