import os, sqlite3
DATABASE_URL=os.getenv("DATABASE_URL","")
def conn():
    if DATABASE_URL.startswith("postgres"):
        import psycopg
        from psycopg.rows import dict_row
        return psycopg.connect(DATABASE_URL,row_factory=dict_row)
    c=sqlite3.connect(os.getenv("SQLITE_PATH","vendorgate.db"));c.row_factory=sqlite3.Row;return c
def init():
    with conn() as c:
        c.execute("""CREATE TABLE IF NOT EXISTS assessments(
        id TEXT PRIMARY KEY,vendor TEXT NOT NULL,product TEXT,data_classes TEXT NOT NULL,
        training TEXT NOT NULL,retention_days BIGINT,subprocessors TEXT,evidence_expiry TEXT,
        dpa TEXT NOT NULL,region TEXT,exit_plan TEXT NOT NULL,human_review TEXT NOT NULL,
        criticality TEXT NOT NULL,evidence_url TEXT,verdict TEXT NOT NULL)""")
