from datetime import date, timedelta

from fastapi.testclient import TestClient

from app.main import app, normalize_expiry, parse_date

c = TestClient(app)


def rel(days):
    return (date.today() + timedelta(days=days)).isoformat()


def doc(title, **kw):
    base = {"title": title, "type": "Model Card", "system": "Copilot",
            "owner": "ML Lead", "approver": "CTO",
            "evidence": "https://docs.acme.com/evidence", "expiry": rel(180)}
    base.update(kw)
    return base


def test_flow_and_approve_gate():
    assert c.get("/health").json()["service"] == "docwarden"
    r = c.post("/documents", json=doc("Gate Card", approver="", evidence=""))
    assert r.status_code == 201
    did = r.json()["id"]
    resp = c.post(f"/documents/{did}/approve")
    assert resp.status_code == 409  # no evidence/approver
    assert "approver" in resp.json()["detail"]
    r2 = c.post("/documents", json=doc("Gate DPIA", type="DPIA",
                                       owner="DPO", approver="Legal"))
    assert c.post(f"/documents/{r2.json()['id']}/approve").json()["status"] == "approved"


def test_gate_blocks_self_approval_expired_and_bad_evidence():
    for title, patch in [
            ("Self Approved", {"owner": "Jane", "approver": " jane "}),
            ("Expired Doc", {"expiry": rel(-1)}),
            ("JS Evidence", {"evidence": "javascript:alert(1)"}),
            ("Cred Evidence", {"evidence": "https://u:p@docs.acme.com/x"}),
            ("No System", {"system": ""})]:
        r = c.post("/documents", json=doc(title, **{"system": "GateSys", **patch}))
        assert r.status_code == 201, title
        assert c.post(f"/documents/{r.json()['id']}/approve").status_code == 409, title
    # expires today is in date and approvable
    r = c.post("/documents", json=doc("Expires Today", system="GateSys",
                                      expiry=rel(0)))
    assert c.post(f"/documents/{r.json()['id']}/approve").status_code == 200


def test_create_downgrades_approved_incomplete_and_dedupes():
    r = c.post("/documents", json=doc("Sneaky Approved", system="SneakSys",
                                      status="approved", evidence=""))
    assert r.json()["status"] == "draft"  # never trusted
    r2 = c.post("/documents", json=doc("sneaky approved", system="sneaksys"))
    assert r2.status_code == 409  # duplicate title/type/system


def test_expiry_variants_and_strict_dates():
    assert normalize_expiry("31/12/2027") == "2027-12-31"
    assert normalize_expiry("12/31/2027") == "2027-12-31"
    assert normalize_expiry("05/06/2027") == ""      # ambiguous, not guessed
    assert normalize_expiry("2027-02-29") == ""      # not a leap year
    assert parse_date("2028-02-29") is not None
    r = c.post("/documents", json=doc("Ambiguous Date", expiry="05/06/2027"))
    assert r.status_code == 422
    r = c.post("/documents", json=doc("Slash Date", system="DateSys",
                                      expiry=f"31/12/{date.today().year + 1}"))
    assert r.status_code == 201
    assert r.json()["expiry"] == f"{date.today().year + 1}-12-31"


def test_canonical_type_framework_control():
    r = c.post("/documents", json=doc(
        "Alias Card", type="model card", system="AliasSys",
        framework="iso/iec 42001", control="lifecycle controls"))
    body = r.json()
    assert body["type"] == "Model Card"
    assert body["framework"] == "ISO 42001"
    assert body["control"] == "A.6 — AI system life cycle"


def test_gaps_coverage_and_frameworks():
    # Complete system, mixed-case system names group as one system.
    for i, t in enumerate(["Model Card", "DPIA", "Risk Assessment",
                           "Transparency Notice", "Human Oversight Plan"]):
        r = c.post("/documents", json=doc(
            f"FullSys {t}", type=t, status="approved",
            system="FullSys" if i % 2 else " fullsys "))
        assert r.json()["status"] == "approved", t
    g = c.get("/gaps").json()
    assert not any("FullSys: no approved" in x["detail"].lower()
                   or "fullsys: no approved" in x["detail"].lower()
                   for x in g["gaps"])
    assert any("Human Oversight Plan" in x["detail"] for x in g["gaps"])
    fw = c.get("/frameworks").json()
    assert any("Art. 14" in x for x in fw["EU AI Act"])
    assert any("Art. 35" in x and "DPIA" in x for x in fw["GDPR"])
    assert [x.split()[0] for x in fw["NIST AI RMF"]] == \
        ["GOVERN", "MAP", "MEASURE", "MANAGE"]
    assert "GDPR" in c.get("/frameworks/notes").json()


def test_404():
    assert c.post("/documents/nope/approve").status_code == 404
