import sqlite3
import sys
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from load_csv import load  # noqa: E402

CSV = """cve,host,severity,cvss,epss,kev,owner,discovered,due
CVE-2021-44228,web-01,critical,10.0,0.99999,yes,Platform,2026-12-01,2026-12-04
CVE-2021-44228,web-01,critical,10.0,0.99999,yes,Platform,2026-12-01,2026-12-04
CVE-2024-3094,build-02,high,10.0,0.909,no,,2026-12-20,2027-01-03
,orphan,low,,,,,,
"""


def _queries(name):
    raw = (Path(__file__).parent.parent / "db" / name).read_text()
    body = "\n".join(l for l in raw.splitlines()
                     if not l.strip().startswith("--"))
    return [s for s in body.split(";") if "SELECT" in s.upper()]


def test_load_dedupe_and_queries(tmp_path):
    csv_path = tmp_path / "findings.csv"
    csv_path.write_text(CSV)
    db = tmp_path / "rq.db"
    result = load(str(csv_path), str(db), today=date(2026, 12, 24))
    assert result == {"inserted": 2, "skipped_or_duplicate": 2, "warnings": 0}
    conn = sqlite3.connect(db)
    rows = conn.execute(
        "SELECT cve_id, kev, owner, status FROM findings ORDER BY cve_id").fetchall()
    assert rows[0] == ("CVE-2021-44228", 1, "Platform", "new")
    # every statement in queries.sql must execute against the schema
    statements = _queries("queries.sql")
    assert len(statements) == 5
    for stmt in statements:
        conn.execute(stmt).fetchall()
    # aging query keeps all 4 buckets in order
    buckets = [r[0] for r in conn.execute(statements[4]).fetchall()]
    assert buckets == ["0-7d", "8-30d", "31-90d", "90d+"]
    overdue = conn.execute(
        "SELECT COUNT(*) FROM findings WHERE status='new' AND due_on < '2027-06-01'"
    ).fetchone()[0]
    assert overdue == 2


def test_invalid_values_warn_never_crash_or_invent(tmp_path):
    csv_path = tmp_path / "bad.csv"
    csv_path.write_text(
        "cve,host,severity,cvss,epss,status,discovered,due,exposure\n"
        # severity word alone: CVSS stays NULL, not an invented 9.5
        "CVE-2024-6387,bastion,critical,,,open,2026-12-20,,internet\n"
        # out-of-range numbers, unknown status/exposure, future date
        "CVE-2021-44228,web,,99,7,weird,2999-01-01,not-a-date,moon\n"
        # not a CVE ID but has a title: kept as config finding
        "TLS-OLD,portal,,,,new,2026-12-01,,\n")
    # title column absent above; third row has no title -> skipped
    db = tmp_path / "rq.db"
    result = load(str(csv_path), str(db), today=date(2026, 12, 24))
    assert result["inserted"] == 2
    assert result["warnings"] == 1  # only the second row
    conn = sqlite3.connect(db)
    rows = {r[0]: r[1:] for r in conn.execute(
        "SELECT cve_id, cvss, epss, status, discovered_on, due_on FROM findings")}
    assert rows["CVE-2024-6387"][0] is None
    assert rows["CVE-2021-44228"] == (None, None, "new", "2026-12-24", None)


def test_app_statuses_and_sample_roundtrip(tmp_path):
    csv_path = tmp_path / "app.csv"
    csv_path.write_text(
        "cve,title,asset,cvss,severity,epss,kev,exposure,owner,status,"
        "discovered,due,fix,sample\n"
        "CVE-2023-44487,SAMPLE - Rapid Reset,edge (sample),7.5,high,,yes,"
        "internet,Network (sample),triaged,2026-12-04,2026-12-07,patch,yes\n")
    db = tmp_path / "rq.db"
    assert load(str(csv_path), str(db), today=date(2026, 12, 24))["inserted"] == 1
    conn = sqlite3.connect(db)
    row = conn.execute(
        "SELECT status, kev, is_sample, fix FROM findings").fetchone()
    assert row == ("triaged", 1, 1, "patch")
