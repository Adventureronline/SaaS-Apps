import os,sqlite3,json
DATABASE_URL=os.environ.get("DATABASE_URL","")
def conn():
    if DATABASE_URL.startswith("postgres"):
        import psycopg
        return psycopg.connect(DATABASE_URL),True
    c=sqlite3.connect(os.environ.get("VENDORSCOPE_DB","vendorscope.db"));c.row_factory=sqlite3.Row;return c,False
def init():
    c,pg=conn();cur=c.cursor()
    cur.execute("CREATE TABLE IF NOT EXISTS vendors(id TEXT PRIMARY KEY, data TEXT NOT NULL)")
    c.commit();c.close()
def put(v):
    c,pg=conn();cur=c.cursor();sql="INSERT INTO vendors(id,data) VALUES(%s,%s) ON CONFLICT(id) DO UPDATE SET data=EXCLUDED.data" if pg else "INSERT OR REPLACE INTO vendors(id,data) VALUES(?,?)"
    cur.execute(sql,(v["id"],json.dumps(v)));c.commit();c.close()
def allv():
    c,pg=conn();cur=c.cursor();cur.execute("SELECT data FROM vendors");rows=cur.fetchall();c.close()
    return [json.loads(r[0]) for r in rows]
def delete(vid):
    c,pg=conn();cur=c.cursor();cur.execute("DELETE FROM vendors WHERE id=%s" if pg else "DELETE FROM vendors WHERE id=?",(vid,));n=cur.rowcount;c.commit();c.close();return n
