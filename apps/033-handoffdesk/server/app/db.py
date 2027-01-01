import os, sqlite3
DATABASE_URL = os.getenv("DATABASE_URL", "")
def conn():
    if DATABASE_URL.startswith("postgres"):
        import psycopg
        from psycopg.rows import dict_row
        return psycopg.connect(DATABASE_URL, row_factory=dict_row)
    c = sqlite3.connect(os.getenv("SQLITE_PATH", "handoffdesk.db")); c.row_factory = sqlite3.Row; return c
def init():
    with conn() as c:
        c.execute("""CREATE TABLE IF NOT EXISTS analysis_log(
        id INTEGER PRIMARY KEY, created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        open_items INTEGER NOT NULL, critical_flags INTEGER NOT NULL, total_flags INTEGER NOT NULL)""")
        c.commit()
