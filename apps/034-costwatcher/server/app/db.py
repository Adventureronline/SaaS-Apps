"""Storage: PostgreSQL when DATABASE_URL is postgres*, else SQLite fallback.
Dialect differences handled explicitly: placeholder style and DDL."""
import os
import sqlite3

DATABASE_URL = os.getenv("DATABASE_URL", "")
IS_POSTGRES = DATABASE_URL.startswith("postgres")
PH = "%s" if IS_POSTGRES else "?"


def conn():
    if IS_POSTGRES:
        import psycopg
        from psycopg.rows import dict_row
        return psycopg.connect(DATABASE_URL, row_factory=dict_row)
    c = sqlite3.connect(os.getenv("SQLITE_PATH", "costwatcher.db"))
    c.row_factory = sqlite3.Row
    return c


def init():
    ddl = (
        """CREATE TABLE IF NOT EXISTS analysis_log(
        id SERIAL PRIMARY KEY, created_at TIMESTAMPTZ DEFAULT now(),
        entries INTEGER NOT NULL, anomalies INTEGER NOT NULL, budgets INTEGER NOT NULL)"""
        if IS_POSTGRES else
        """CREATE TABLE IF NOT EXISTS analysis_log(
        id INTEGER PRIMARY KEY, created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        entries INTEGER NOT NULL, anomalies INTEGER NOT NULL, budgets INTEGER NOT NULL)"""
    )
    with conn() as c:
        c.execute(ddl)
        c.commit()


def log_analysis(entries: int, anomalies: int, budgets: int):
    with conn() as c:
        c.execute(
            f"INSERT INTO analysis_log(entries, anomalies, budgets) VALUES ({PH},{PH},{PH})",
            (entries, anomalies, budgets),
        )
        c.commit()
