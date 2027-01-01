import os, sqlite3
DATABASE_URL = os.getenv("DATABASE_URL", "")

def conn():
    if DATABASE_URL.startswith("postgres"):
        import psycopg
        from psycopg.rows import dict_row
        return psycopg.connect(DATABASE_URL, row_factory=dict_row)
    c = sqlite3.connect(os.getenv("SQLITE_PATH", "runbookrehearsal.db"))
    c.row_factory = sqlite3.Row
    return c

def init():
    with conn() as c:
        c.execute("""CREATE TABLE IF NOT EXISTS drill_log(
        id INTEGER PRIMARY KEY, created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        steps INTEGER NOT NULL, readiness INTEGER, pass INTEGER NOT NULL,
        fail INTEGER NOT NULL, blocked INTEGER NOT NULL)""")
        c.commit()


def placeholder():
    return "%s" if DATABASE_URL.startswith("postgres") else "?"

def insert_log(steps, readiness, passed, failed, blocked):
    ph = placeholder()
    with conn() as c:
        c.execute(f"INSERT INTO drill_log(steps,readiness,pass,fail,blocked) VALUES ({ph},{ph},{ph},{ph},{ph})",
                  (steps, readiness, passed, failed, blocked))
        c.commit()
