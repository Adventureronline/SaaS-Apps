import os, sqlite3
DATABASE_URL=os.getenv("DATABASE_URL","")
def conn():
    if DATABASE_URL.startswith("postgres"):
        import psycopg
        from psycopg.rows import dict_row
        return psycopg.connect(DATABASE_URL,row_factory=dict_row)
    c=sqlite3.connect(os.getenv("SQLITE_PATH","modelmeter.db"));c.row_factory=sqlite3.Row;return c
def init():
    with conn() as c:
        c.execute("""CREATE TABLE IF NOT EXISTS usage_rows(
        id TEXT PRIMARY KEY,date TEXT NOT NULL,model TEXT NOT NULL,feature TEXT NOT NULL,
        input_tokens BIGINT NOT NULL,output_tokens BIGINT NOT NULL,cached_tokens BIGINT NOT NULL DEFAULT 0,calls BIGINT NOT NULL DEFAULT 1)""")
        c.execute("""CREATE TABLE IF NOT EXISTS prices(
        model TEXT PRIMARY KEY,provider TEXT,input_per_m DOUBLE PRECISION NOT NULL,
        output_per_m DOUBLE PRECISION NOT NULL,cached_per_m DOUBLE PRECISION,as_of TEXT NOT NULL,source TEXT)""")
        c.execute("CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT)")
        # v0.2.0 columns, added in place so existing databases keep their data.
        pg = DATABASE_URL.startswith("postgres")
        for table, col, decl in [
            ("usage_rows", "cached_mode", "TEXT DEFAULT 'subset'"),
            ("usage_rows", "cache_creation_tokens", "BIGINT DEFAULT 0"),
            ("usage_rows", "sample", "INTEGER DEFAULT 0"),
            ("usage_rows", "row_key", "TEXT"),
            ("prices", "cache_write_per_m", "DOUBLE PRECISION"),
            ("prices", "note", "TEXT"),
            ("prices", "prior_json", "TEXT"),
        ]:
            try:
                c.execute(f"ALTER TABLE {table} ADD COLUMN {'IF NOT EXISTS ' if pg else ''}{col} {decl}")
            except Exception:
                if pg:
                    raise
        c.execute("CREATE INDEX IF NOT EXISTS idx_usage_row_key ON usage_rows(row_key)")
