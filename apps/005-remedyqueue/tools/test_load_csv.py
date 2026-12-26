import sqlite3
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from load_csv import load  # noqa: E402

CSV = """cve,host,severity,cvss,epss,kev,owner,discovered,due
CVE-2021-44228,web-01,critical,10.0,0.99999,yes,Platform,2026-12-01,2026-12-04
CVE-2021-44228,web-01,critical,10.0,0.99999,yes,Platform,2026-12-01,2026-12-04
CVE-2024-3094,build-02,high,10.0,0.909,no,,2026-12-20,2027-01-03
,orphan,low,,,,,,
"""


def test_load_dedupe_and_queries(tmp_path):
    csv_path = tmp_path / "findings.csv"
    csv_path.write_text(CSV)
    db = tmp_path / "rq.db"
    result = load(str(csv_path), str(db))
    assert result == {"inserted": 2, "skipped_or_duplicate": 2}
    conn = sqlite3.connect(db)
    rows = conn.execute(
        "SELECT cve_id, kev, owner FROM findings ORDER BY cve_id").fetchall()
    assert rows[0] == ("CVE-2021-44228", 1, "Platform")
    # every statement in queries.sql must execute against the schema
    raw = (Path(__file__).parent.parent / "db" / "queries.sql").read_text()
    queries = "\n".join(l for l in raw.splitlines()
                        if not l.strip().startswith("--"))
    statements = [s for s in queries.split(";")
                  if "SELECT" in s.upper()]
    assert len(statements) == 5
    for stmt in statements:
        conn.execute(stmt).fetchall()
    # overdue query shape: both findings are past due relative to a fixed check
    overdue = conn.execute(
        "SELECT COUNT(*) FROM findings WHERE status='open' AND due_on < '2027-06-01'"
    ).fetchone()[0]
    assert overdue == 2
