import os,sqlite3,json,uuid
URL=os.environ.get("DATABASE_URL","")
_pg=URL.startswith("postgres")
COLS=["id","title","type","system","owner","approver","status","framework","control","evidence","expiry","version","supersedesId","riskClass","source","checkedAt","notes"]
QCOLS=['"'+c+'"' for c in COLS]
if _pg:
    import psycopg
    _conn=psycopg.connect(URL,autocommit=True)
    _conn.execute(open(os.path.join(os.path.dirname(__file__),"..","schema.sql")).read())
else:
    _conn=sqlite3.connect(":memory:",check_same_thread=False);_conn.row_factory=sqlite3.Row
    _conn.execute("CREATE TABLE documents(id TEXT PRIMARY KEY,data TEXT)")
def add(d):
    d=dict(d);d["id"]=uuid.uuid4().hex[:12]
    if _pg:_conn.execute(f"INSERT INTO documents({','.join(QCOLS)}) VALUES({','.join(['%s']*len(COLS))})",[(d.get(c) or None) if c=="expiry" else d.get(c,"") for c in COLS])
    else:_conn.execute("INSERT INTO documents VALUES(?,?)",(d["id"],json.dumps(d)));_conn.commit()
    return d
def all_docs():
    if _pg:return [dict(zip(COLS,[str(v) if i==10 and v else (v or "") for i,v in enumerate(r)])) for r in _conn.execute(f"SELECT {','.join(QCOLS)} FROM documents").fetchall()]
    return [json.loads(r["data"]) for r in _conn.execute("SELECT data FROM documents")]
def get(did):
    return next((d for d in all_docs() if d["id"]==did),None)
def update(d):
    if _pg:_conn.execute(f"UPDATE documents SET {','.join(c+'=%s' for c in QCOLS[1:])} WHERE id=%s",[(d.get(c) or None) if c=="expiry" else d.get(c,"") for c in COLS[1:]]+[d["id"]])
    else:_conn.execute("UPDATE documents SET data=? WHERE id=?",(json.dumps(d),d["id"]));_conn.commit()
    return d
