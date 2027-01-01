import os, sqlite3
DATABASE_URL = os.getenv("DATABASE_URL", "")
def conn():
    if DATABASE_URL.startswith("postgres"):
        import psycopg
        from psycopg.rows import dict_row
        return psycopg.connect(DATABASE_URL, row_factory=dict_row)
    c = sqlite3.connect(os.getenv("SQLITE_PATH", "credcensus.db")); c.row_factory = sqlite3.Row; return c
def init():
    with conn() as c:
        c.execute("""CREATE TABLE IF NOT EXISTS credentials(
        id TEXT PRIMARY KEY,name TEXT NOT NULL,type TEXT NOT NULL,owner TEXT NOT NULL DEFAULT '',
        system TEXT NOT NULL DEFAULT 'unknown',env TEXT NOT NULL DEFAULT 'unknown',scope TEXT NOT NULL DEFAULT '',
        created TEXT NOT NULL DEFAULT '',expiry TEXT NOT NULL DEFAULT '',last_used TEXT NOT NULL DEFAULT '',
        shared INTEGER NOT NULL DEFAULT 0,status TEXT NOT NULL DEFAULT 'active',
        sample INTEGER NOT NULL DEFAULT 0,source TEXT NOT NULL DEFAULT 'manual',
        imported_at TEXT NOT NULL DEFAULT '')""")
        # migrate pre-0.2 databases in place
        for col, ddl in (("sample", "INTEGER NOT NULL DEFAULT 0"),
                         ("source", "TEXT NOT NULL DEFAULT 'manual'"),
                         ("imported_at", "TEXT NOT NULL DEFAULT ''")):
            try:
                c.execute(f"ALTER TABLE credentials ADD COLUMN {col} {ddl}")
            except Exception:
                pass
        try: c.commit()
        except Exception: pass
