import os
import sys

os.environ["SQLITE_PATH"] = "/tmp/shieldscore-test.db"
sys.path.insert(0, "server")
from fastapi.testclient import TestClient  # noqa: E402
from app.main import CONTROLS, app, compute  # noqa: E402

c = TestClient(app)
ALL_YES = [{"id": cid, "status": "yes"} for cid, _ in CONTROLS]
SAMPLE = [  # mirrors the frontend sample; must score the same 51
    {"id": "mfa", "status": "yes"}, {"id": "backup", "status": "partial"},
    {"id": "patch", "status": "partial"}, {"id": "edr", "status": "yes"},
    {"id": "dmarc", "status": "no"}, {"id": "passwords", "status": "partial"},
    {"id": "training", "status": "no"}, {"id": "access", "status": "yes"},
    {"id": "encryption", "status": "unknown"}, {"id": "incident", "status": "no"},
]


def test_health():
    body = c.get("/health").json()
    assert body["ok"] and body["service"] == "shieldscore"


def test_weights_sum_to_100():
    assert sum(w for _, w in CONTROLS) == 100


def test_score_matches_frontend():
    assert compute(SAMPLE) == 51          # 50.5, half-up like Math.round
    assert compute(ALL_YES) == 100
    assert compute([]) == 0               # nothing assessed = 0, not rescaled
    # unsubmitted controls count as unknown (0): 15 + 7.5 = 22.5 -> 23
    assert compute([{"id": "mfa", "status": "yes"},
                    {"id": "backup", "status": "partial"}]) == 23


def test_create_gaps_include_unsubmitted_as_unknown():
    r = c.post("/assessments", json={"controls": SAMPLE})
    assert r.status_code == 200
    body = r.json()
    assert body["score"] == 51 and body["grade"] == "At risk"
    assert body["gaps"][0]["id"] == "dmarc" and body["gaps"][0]["lost"] == 10
    assert all(g["id"] != "mfa" for g in body["gaps"])  # yes is not a gap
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
