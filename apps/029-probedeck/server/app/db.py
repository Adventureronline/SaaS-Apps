import os, sqlite3
DATABASE_URL=os.getenv("DATABASE_URL","")
def conn():
    if DATABASE_URL.startswith("postgres"):
        import psycopg
        from psycopg.rows import dict_row
        return psycopg.connect(DATABASE_URL,row_factory=dict_row)
    c=sqlite3.connect(os.getenv("SQLITE_PATH","probedeck.db"));c.row_factory=sqlite3.Row;return c
def init():
    with conn() as c:
        c.execute("""CREATE TABLE IF NOT EXISTS runs(
        id TEXT PRIMARY KEY,name TEXT NOT NULL,created_at TEXT NOT NULL,
        source TEXT NOT NULL,partial BIGINT NOT NULL DEFAULT 0,
        score_json TEXT NOT NULL)""")
