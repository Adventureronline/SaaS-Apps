import os, sys
os.environ["SQLITE_PATH"] = "/tmp/contractorwatch-test.db"
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from fastapi.testclient import TestClient
from app.main import app

client = TestClient(app)
NOW = "2027-01-01T12:00:00Z"
BASE = {"person": "Alex", "company": "VendorCo", "sponsor": "priya", "systems": ["VPN"],
        "accessLevel": "write", "startAt": "2026-10-01T00:00:00Z",
        "endAt": "2027-04-01T00:00:00Z", "endState": "dated",
        "lastUsedAt": "2026-12-30T00:00:00Z", "status": "active"}


def analyze(grants):
    r = client.post("/analyze", json={"grants": grants, "now": NOW})
    assert r.status_code == 200, r.text
    return r.json()


def test_health():
    assert client.get("/health").json()["app"] == "contractorwatch"


def test_expired_active_critical():
    out = analyze([{**BASE, "endAt": "2026-12-20T00:00:00Z", "accessLevel": "admin"}])
    assert out["results"][0]["category"] == "critical"
    assert out["results"][0]["daysToExpiry"] == -12
    assert "ADMIN" in out["results"][0]["findings"][0]["label"]


def test_revoked_never_alerts():
    out = analyze([{**BASE, "status": "revoked", "endAt": "2025-01-01T00:00:00Z", "sponsor": ""}])
    assert out["results"][0]["category"] == "closed"
    assert len(out["results"][0]["findings"]) == 1


def test_unknown_end_never_safe_and_no_expiry_distinct():
    unk = analyze([{**BASE, "endAt": None, "endState": "unknown"}])["results"][0]
    none = analyze([{**BASE, "endAt": None, "endState": "none"}])["results"][0]
    assert unk["category"] == "attention"
    assert unk["findings"][0]["code"] == "unknown-end"
    assert none["findings"][0]["code"] == "no-expiry"


def test_expiring_sponsorless_dormant_and_ok():
    soon = analyze([{**BASE, "endAt": "2027-01-06T00:00:00Z"}])["results"][0]
    assert soon["category"] == "expiring"
    assert soon["findings"][0]["code"] == "expiring-7"
    bad = analyze([{**BASE, "sponsor": "", "lastUsedAt": "2026-11-01T00:00:00Z"}])["results"][0]
    codes = [f["code"] for f in bad["findings"]]
    assert "sponsorless" in codes and "dormant" in codes
    assert analyze([BASE])["results"][0]["category"] == "ok"


def test_pending_and_sample_excluded():
    out = analyze([{**BASE, "status": "pending", "endAt": "2026-12-01T00:00:00Z"},
                   {**BASE, "person": "S", "sample": True}])
    assert out["total"] == 1
    assert out["counts"]["pending"] == 1


def test_secret_field_and_value_rejected():
    assert client.post("/analyze", json={"grants": [{**BASE, "api_key": "x"}]}).status_code == 422
    assert client.post("/analyze", json={"grants": [{**BASE, "sponsor": "api_key=supersecretvalue"}]}).status_code == 422
    assert client.post("/analyze", json={"grants": [{**BASE, "status": "bogus"}]}).status_code == 422
    assert client.post("/analyze", json={"grants": [{**BASE, "systems": ["sk-abcdefgh12345678"]}]}).status_code == 422
