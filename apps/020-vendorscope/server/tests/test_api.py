import os
import sys

os.environ["VENDORSCOPE_DB"] = "/tmp/vendorscope-test.db"
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from fastapi.testclient import TestClient

from app.main import (
    app, score, interpret_doh, parse_rdap, parse_certspotter, parse_security_txt,
    validate_domain, sanitize_url,
)

c = TestClient(app)
GOOD = {"name": "Stripe", "domain": "stripe.com", "owner": "Finance", "reviewDue": "2028-06-01",
        "contractEnd": "2028-06-01", "criticality": "medium", "dataAccess": "Internal docs",
        "evidence": [{"type": "SOC 2", "expiry": "2028-06-01"}],
        "questionnaire": {"total": 10, "answered": 10, "status": "complete"},
        "dmarc": "reject", "spf": True}


def test_flow_and_version():
    assert c.get("/health").json()["version"] == "0.2.0"
    r = c.post("/vendors", json=GOOD)
    assert r.status_code == 201 and r.json()["score"] == 100
    vid = r.json()["id"]
    assert c.get(f"/vendors/{vid}").status_code == 200
    assert c.get("/vendors/nope").status_code == 404
    assert c.post("/vendors", json={"name": "Bad", "domain": "not a domain", "reviewDue": "2027-01-01"}).status_code == 422
    assert c.post("/vendors", json={"name": "Bad2", "domain": "https://evil.example.com/path"}).status_code == 422


def test_upsert_by_domain_and_edit_in_place():
    first = c.post("/vendors", json={**GOOD, "domain": "upsert.example.com", "name": "Upsert Co"}).json()
    again = c.post("/vendors", json={**GOOD, "domain": "upsert.example.com", "name": "Upsert Co", "owner": "Security"}).json()
    assert again["id"] == first["id"] and again["owner"] == "Security"
    assert len([v for v in c.get("/vendors").json() if v["domain"] == "upsert.example.com"]) == 1
    edited = c.put(f"/vendors/{first['id']}", json={**GOOD, "domain": "upsert.example.com",
                                                     "name": "Upsert Co", "criticality": "critical",
                                                     "dataAccess": "Payment tokens", "dmarc": "missing"})
    assert edited.status_code == 200
    assert any("High exposure" in r for r in edited.json()["reasons"])
    assert c.put("/vendors/nope", json=GOOD).status_code == 404


def test_score_deductions_and_unknowns():
    v = {"reviewDue": "2020-01-01", "contractEnd": "2020-01-01", "evidence": [],
         "questionnaire": {"total": 0, "answered": 0, "status": "not-sent"},
         "owner": "", "dmarc": "missing", "spf": False, "subprocessors": [],
         "criticality": "medium", "dataAccess": "Internal"}
    s = score(v)
    assert s["score"] < 40 and len(s["reasons"]) >= 6
    # unknown inputs never deduct
    u = {**GOOD, "dmarc": "unknown", "spf": None, "contractEnd": "", "reviewDue": "",
         "criticality": "unknown", "dataAccess": "",
         "questionnaire": {"total": 0, "answered": 0, "status": "unknown"}}
    su = score(u)
    assert su["score"] == 100 and len(su["unknowns"]) >= 6


def test_nxdomain_is_unknown_not_missing():
    # The old bug: DoH Status ignored -> NXDOMAIN read as missing (-18).
    assert interpret_doh({"Status": 3}, "dmarc") == {
        "status": "unknown", "value": "unknown",
        "detail": "NXDOMAIN — domain does not resolve, result unknown"}
    assert interpret_doh({"Status": 3}, "spf")["value"] is None
    assert interpret_doh({"Status": 2}, "dmarc")["status"] == "unknown"  # SERVFAIL
    assert interpret_doh({}, "spf")["status"] == "unknown"
    # inverse: Status 0 + no record IS genuinely missing
    assert interpret_doh({"Status": 0, "Answer": []}, "dmarc")["value"] == "missing"
    assert interpret_doh({"Status": 0}, "spf")["value"] is False
    assert interpret_doh({"Status": 0, "Answer": [{"data": '"v=DMARC1; p=reject"'}]}, "dmarc")["value"] == "reject"
    assert interpret_doh({"Status": 0, "Answer": [{"data": '"v=spf1 -all"'}]}, "spf")["value"] is True
    # and scoring: unknown dmarc/spf costs nothing, missing costs 18
    assert score({**GOOD, "dmarc": "unknown", "spf": None})["score"] == 100
    assert score({**GOOD, "dmarc": "missing", "spf": False})["score"] == 82


def test_signal_parsers():
    assert parse_rdap({"events": []})["status"] == "unknown"
    rdap = parse_rdap({"events": [{"eventAction": "registration", "eventDate": "2015-03-01T00:00:00Z"},
                                  {"eventAction": "expiration", "eventDate": "2030-03-01T00:00:00Z"}]})
    assert rdap["status"] == "present" and rdap["ageDays"] > 4000
    assert parse_certspotter("nope")["status"] == "unknown"
    assert parse_certspotter([])["status"] == "missing"
    assert parse_certspotter([{"not_after": "2028-01-01T00:00:00Z"}])["status"] == "present"
    assert parse_security_txt("<html>fallback</html>")["status"] == "unknown"
    assert parse_security_txt("Contact: mailto:security@example.com\nExpires: 2028-01-01T00:00:00Z\n")["status"] == "present"


def test_domain_and_url_validation():
    assert validate_domain("Stripe.COM.") == "stripe.com"
    assert validate_domain("münchen.de") == "xn--mnchen-3ya.de"
    for bad in ["https://example.com", "example.com/path", "example.com:8080",
                "user@example.com", "exa mple.com", "example", "javascript:alert(1)", ""]:
        assert validate_domain(bad) is None, bad
    assert sanitize_url("javascript:alert(1)") == ""
    assert sanitize_url("https://example.com/trust") == "https://example.com/trust"
    r = c.post("/vendors", json={**GOOD, "domain": "evil.example.com", "name": "Evil",
                                 "website": "javascript:alert(1)"})
    assert r.json()["website"] == ""
