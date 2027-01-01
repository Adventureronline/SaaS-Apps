import os, sqlite3
DATABASE_URL=os.getenv("DATABASE_URL","")
def conn():
    if DATABASE_URL.startswith("postgres"):
        import psycopg
        from psycopg.rows import dict_row
        return psycopg.connect(DATABASE_URL,row_factory=dict_row)
    c=sqlite3.connect(os.getenv("SQLITE_PATH","freshpipe.db"));c.row_factory=sqlite3.Row;return c
def init():
    with conn() as c:
        c.execute("""CREATE TABLE IF NOT EXISTS runs(
        id TEXT PRIMARY KEY,pipeline TEXT NOT NULL,owner TEXT NOT NULL DEFAULT '',
        interval_min DOUBLE PRECISION,sla_min DOUBLE PRECISION,ts TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'unknown',rows_written BIGINT,downstream TEXT NOT NULL DEFAULT '')""")
