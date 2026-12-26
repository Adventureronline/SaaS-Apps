import os,sqlite3,json,uuid
URL=os.environ.get("DATABASE_URL","sqlite:///:memory:")
_pg=URL.startswith("postgres")
if _pg:
    import psycopg
    _conn=psycopg.connect(URL,autocommit=True)
    _conn.execute(open(os.path.join(os.path.dirname(__file__),"..","schema.sql")).read())
else:
    _conn=sqlite3.connect(":memory:",check_same_thread=False);_conn.row_factory=sqlite3.Row
    _conn.execute("CREATE TABLE grants(id TEXT PRIMARY KEY,data TEXT)")
def add(d):
    d=dict(d);d["id"]=uuid.uuid4().hex[:12]
    if _pg:_conn.execute("INSERT INTO grants(id,app,email,role,admin,mfa,external,employment,last_login,review) VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)",(d["id"],d["app"],d["email"],d["role"],d["admin"],d["mfa"],d["external"],d["employment"],d["last_login"] or None,d["review"]))
    else:_conn.execute("INSERT INTO grants VALUES(?,?)",(d["id"],json.dumps(d)));_conn.commit()
    return d
def all_grants():
    if _pg:
        cols=["id","app","email","role","admin","mfa","external","employment","last_login","review"]
        return [dict(zip(cols,[str(v) if i==8 and v else v for i,v in enumerate(r)])) for r in _conn.execute("SELECT id,app,email,role,admin,mfa,external,employment,last_login,review FROM grants").fetchall()]
    return [json.loads(r["data"]) for r in _conn.execute("SELECT data FROM grants")]
def decide(gid,review):
    if _pg:
        cur=_conn.execute("UPDATE grants SET review=%s WHERE id=%s",(review,gid));return cur.rowcount>0
    rows=all_grants()
    for d in rows:
        if d["id"]==gid:
            d["review"]=review;_conn.execute("UPDATE grants SET data=? WHERE id=?",(json.dumps(d),gid));_conn.commit();return True
    return False
