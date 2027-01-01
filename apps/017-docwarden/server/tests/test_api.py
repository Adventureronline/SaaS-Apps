from datetime import date, timedelta

from fastapi.testclient import TestClient

from app.main import app, normalize_expiry, parse_date

c = TestClient(app)


def rel(days):
    return (date.today() + timedelta(days=days)).isoformat()


def doc(title, **kw):
    base = {"title": title, "type": "Model Card", "system": "Copilot",
            "owner": "ML Lead", "approver": "CTO",
            "evidence": "https://docs.acme.com/evidence", "expiry": rel(180),
            "riskClass": "high"}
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


def test_advance_risk_unknown_minimal_unacceptable():
    from app.main import system_summaries
    base = {"title": "T", "type": "Model Card", "system": "S", "owner": "O",
            "approver": "A", "status": "approved", "framework": "EU AI Act",
            "control": "", "evidence": "https://docs.acme.com/e",
            "expiry": rel(180), "id": "1"}
    # unclassified: requirements unknown, pct None — never 0
    sm = system_summaries([base])[0]
    assert sm["risk"] == "unknown" and sm["pct"] is None and sm["required"] is None
    # minimal-risk light set complete = 100%
    docs = [{**base, "id": "1", "riskClass": "minimal"},
            {**base, "id": "2", "title": "TN", "type": "Transparency Notice",
             "riskClass": "minimal"}]
    assert system_summaries(docs)[0]["pct"] == 100
    # same docs as high risk: full set, 2/6
    docs = [{**d, "riskClass": "high"} for d in docs]
    sm = system_summaries(docs)[0]
    assert (sm["have"], sm["total"]) == (2, 6)
    # unacceptable: prohibited, no score
    sm = system_summaries([{**base, "riskClass": "unacceptable"}])[0]
    assert sm["pct"] is None and sm["required"] is None
    # conflicting classes: unknown
    docs = [{**base, "id": "1", "riskClass": "minimal"},
            {**base, "id": "2", "title": "X", "type": "DPIA",
             "riskClass": "high"}]
    assert system_summaries(docs)[0]["conflict"] is True


def test_advance_version_chain_edit_and_unsafe_links():
    r1 = c.post("/documents", json=doc(
        "Chain Card", system="ChainSys", version="1.0", status="approved",
        riskClass="minimal"))
    assert r1.status_code == 201
    id1 = r1.json()["id"]
    # self-supersede / dangling target rejected on edit/create
    assert c.put(f"/documents/{id1}", json=doc(
        "Chain Card", system="ChainSys", version="1.0",
        supersedesId=id1)).status_code == 422
    assert c.post("/documents", json=doc(
        "Chain Card", system="ChainSys", version="2.0",
        supersedesId="ghost")).status_code == 422
    r2 = c.post("/documents", json=doc(
        "Chain Card", system="ChainSys", version="2.0", status="approved",
        riskClass="minimal", supersedesId=id1))
    assert r2.status_code == 201  # same title, new version coexists
    id2 = r2.json()["id"]
    # cycle rejected
    assert c.put(f"/documents/{id1}", json=doc(
        "Chain Card", system="ChainSys", version="1.0",
        supersedesId=id2)).status_code == 422
    # edit-in-place keeps id; breaking the gate downgrades approved -> draft
    r = c.put(f"/documents/{id2}", json=doc(
        "Chain Card", system="ChainSys", version="2.0", status="approved",
        riskClass="minimal", supersedesId=id1, approver="ML Lead"))
    assert r.status_code == 200 and r.json()["id"] == id2
    assert r.json()["status"] == "draft"  # owner == approver now
    # unsafe evidence stripped, never stored
    r = c.post("/documents", json=doc(
        "Evil Link", system="ChainSys", evidence="javascript:alert(1)"))
    assert r.status_code == 201 and r.json()["evidence"] == ""


def test_advance_timeline_systems_health_version():
    assert c.get("/health").json()["version"] == "0.3.0"
    t = c.get("/timeline").json()
    dates = [m["date"] for m in t["milestones"]]
    assert dates == ["2024-08-01", "2025-02-02", "2025-08-02",
                     "2026-08-02", "2027-12-02", "2028-08-02"]
    assert all(m["state"] in ("past", "today", "upcoming")
               for m in t["milestones"])
    assert "official source" in t["note"]
    systems = c.get("/systems").json()
    assert any(s["system"] == "ChainSys" for s in systems)
    g = c.get("/gaps").json()
    assert g["coverage_pct"] is None or 0 <= g["coverage_pct"] <= 100
