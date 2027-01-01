import os, sqlite3
DATABASE_URL = os.getenv("DATABASE_URL", "")

def conn():
    if DATABASE_URL.startswith("postgres"):
        import psycopg
        from psycopg.rows import dict_row
        return psycopg.connect(DATABASE_URL, row_factory=dict_row)
    c = sqlite3.connect(os.getenv("SQLITE_PATH", "outputautopsy.db"))
    c.row_factory = sqlite3.Row
    return c

def ph():
    return "%s" if DATABASE_URL.startswith("postgres") else "?"

def init():
    with conn() as c:
        c.execute("""CREATE TABLE IF NOT EXISTS incidents(
        id TEXT PRIMARY KEY, date TEXT NOT NULL, model TEXT NOT NULL,
        prompt_summary TEXT, bad_output TEXT, expected_output TEXT,
        category TEXT NOT NULL, severity TEXT NOT NULL, users_affected BIGINT,
        detected_by TEXT, status TEXT NOT NULL, root_cause TEXT, fix TEXT,
        regression_test TEXT NOT NULL, resolved_date TEXT,
        action_items TEXT NOT NULL, link TEXT, source TEXT, checked_at TEXT,
        is_sample INTEGER NOT NULL DEFAULT 0)""")
        # v0.2 columns for pre-existing databases (no-op when already present).
        for col, ddl in (("source","TEXT"),("checked_at","TEXT"),("is_sample","INTEGER NOT NULL DEFAULT 0")):
            if DATABASE_URL.startswith("postgres"):
                c.execute(f"ALTER TABLE incidents ADD COLUMN IF NOT EXISTS {col} {ddl}")
            else:
                try:
                    c.execute(f"ALTER TABLE incidents ADD COLUMN {col} {ddl}")
                except Exception:
                    pass
