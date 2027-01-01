import datetime
import os
import sys

os.environ["SQLITE_PATH"] = "/tmp/shieldscore-test.db"
sys.path.insert(0, "server")
from fastapi.testclient import TestClient  # noqa: E402
from app.main import CONTROLS, app, compute, freshness, grade  # noqa: E402

c = TestClient(app)
TODAY = datetime.date(2027, 1, 1)
FRESH = "2026-12-15"
ALL_YES = [{"id": cid, "status": "yes", "evidenceDate": FRESH} for cid, *_ in CONTROLS]
ALL_NO = [{"id": cid, "status": "no", "evidenceDate": FRESH} for cid, *_ in CONTROLS]
SAMPLE = [  # mirrors the frontend sample; must score the same 51
    {"id": "mfa", "status": "yes"}, {"id": "backup", "status": "partial"},
    {"id": "patch", "status": "partial"}, {"id": "edr", "status": "yes"},
    {"id": "dmarc", "status": "no"}, {"id": "passwords", "status": "partial"},
    {"id": "training", "status": "no"}, {"id": "access", "status": "yes"},
    {"id": "encryption", "status": "unknown"}, {"id": "incident", "status": "no"},
]
SAMPLE = [{**x, "evidenceDate": FRESH} for x in SAMPLE]


def test_health():
    body = c.get("/health").json()
    assert body["ok"] and body["service"] == "shieldscore" and body["version"] == "0.3.0"


def test_weights_sum_to_100_and_framework_mapping_present():
    assert sum(w for _, w, *_ in CONTROLS) == 100
    assert all(ce and nist for _, _, ce, nist in CONTROLS)


def test_score_matches_frontend():
    assert compute(SAMPLE, TODAY) == 51          # 50.5, half-up like Math.round
    assert compute(ALL_YES, TODAY) == 100
    # unsubmitted controls count as unknown (0), never rescaled: 15 + 7.5 = 22.5 -> 23
    assert compute([{"id": "mfa", "status": "yes", "evidenceDate": FRESH},
                    {"id": "backup", "status": "partial", "evidenceDate": FRESH}], TODAY) == 23


def test_blank_is_not_assessed_never_zero_exposed():
    assert compute([], TODAY) is None
    assert compute([{"id": cid, "status": "unknown"} for cid, *_ in CONTROLS], TODAY) is None
    assert grade(None) == "Not assessed"
    r = c.post("/assessments", json={"controls": []})
    assert r.status_code == 200
    body = r.json()
    assert body["score"] is None and body["grade"] == "Not assessed"
    assert body["assessedWeight"] == 0 and body["unknownWeight"] == 100


def test_all_no_legitimately_scores_zero_exposed():
    assert compute(ALL_NO, TODAY) == 0
    assert grade(0) == "Exposed"


def test_staleness_boundary_and_unknown_date():
    assert freshness("2026-01-01", TODAY) == "fresh"   # exactly 365 days
    assert freshness("2025-12-31", TODAY) == "stale"   # 366 days
    assert freshness("", TODAY) == "unknown"
    assert freshness("2026-02-30", TODAY) == "unknown"
    assert freshness("2027-06-01", TODAY) == "unknown"  # future-dated
    # stale / undated yes counts half, same as the app
    assert compute([{"id": "mfa", "status": "yes", "evidenceDate": "2020-01-01"}], TODAY) == 8
    assert compute([{"id": "mfa", "status": "yes"}], TODAY) == 8
    assert compute([{"id": "mfa", "status": "yes", "evidence_date": FRESH}], TODAY) == 15


def test_create_gaps_include_unsubmitted_as_unknown():
    r = c.post("/assessments", json={"controls": SAMPLE})
    assert r.status_code == 200
    body = r.json()
    assert body["score"] == 51 and body["grade"] == "At risk"
    assert body["gaps"][0]["id"] == "dmarc" and body["gaps"][0]["lost"] == 10
    assert all(g["id"] != "mfa" for g in body["gaps"])  # fresh yes is not a gap
    assert all(g["cyberEssentialsIndicative"] and g["nistCsfIndicative"] for g in body["gaps"])
    enc = next(g for g in body["gaps"] if g["id"] == "encryption")
    assert enc["status"] == "unknown" and enc["freshness"] == "not assessed"
    assert c.get("/trend").status_code == 200
    assert c.get("/assessments").status_code == 200


def test_unknown_control_rejected():
    assert c.post("/assessments", json={"controls": [{"id": "nope", "status": "yes"}]}).status_code == 422


def test_duplicate_control_rejected_not_double_counted():
    dup = [{"id": "mfa", "status": "yes"}, {"id": "mfa", "status": "yes"}]
    assert c.post("/assessments", json={"controls": dup}).status_code == 422


def test_invalid_status_rejected_not_guessed():
    bad = [{"id": "mfa", "status": "mostly"}]
    assert c.post("/assessments", json={"controls": bad}).status_code == 422
    missing = [{"id": "mfa"}]
    assert c.post("/assessments", json={"controls": missing}).status_code == 422
