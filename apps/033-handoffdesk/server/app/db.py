import os, sqlite3
DATABASE_URL = os.getenv("DATABASE_URL", "")

def is_postgres():
    return DATABASE_URL.startswith("postgres")

def placeholder():
    """DB-API placeholder for the active dialect (psycopg %s, sqlite3 ?)."""
    return "%s" if is_postgres() else "?"

def conn():
    if is_postgres():
        import psycopg
        from psycopg.rows import dict_row
        return psycopg.connect(DATABASE_URL, row_factory=dict_row)
    c = sqlite3.connect(os.getenv("SQLITE_PATH", "handoffdesk.db")); c.row_factory = sqlite3.Row; return c

def init():
    ddl = """CREATE TABLE IF NOT EXISTS analysis_log(
        id {pk}, created_at {ts},
        open_items INTEGER NOT NULL, critical_flags INTEGER NOT NULL, total_flags INTEGER NOT NULL)"""
    if is_postgres():
        ddl = ddl.format(pk="BIGSERIAL PRIMARY KEY", ts="TIMESTAMPTZ DEFAULT now()")
    else:
        ddl = ddl.format(pk="INTEGER PRIMARY KEY", ts="TEXT DEFAULT CURRENT_TIMESTAMP")
    with conn() as c:
        c.execute(ddl)
        c.commit()

def insert_analysis(open_items, critical_flags, total_flags):
    init()
    p = placeholder()
    with conn() as c:
        c.execute(
            f"INSERT INTO analysis_log(open_items,critical_flags,total_flags) VALUES ({p},{p},{p})",
            (open_items, critical_flags, total_flags),
        )
        c.commit()
