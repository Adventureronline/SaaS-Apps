from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)
NOW = "2027-01-02T12:00:00Z"


def sup(**kw):
    return {"id": "s1", "name": "Acme", "category": "software",
            "contact": "ops@acme.test", **kw}


def doc(**kw):
    base = {"supplierId": "s1", "supplierName": "Acme", "type": "insurance",
            "issuer": "Insurer", "reference": "P1", "expiryAt": "2027-12-01T00:00:00Z",
            "expiryState": "dated", "status": "active"}
    return {**base, **kw}


def analyze(suppliers, documents):
    r = client.post("/analyze", json={"suppliers": suppliers, "documents": documents, "now": NOW})
    assert r.status_code == 200, r.text
    return r.json()


def test_health():
    r = client.get("/health")
    assert r.status_code == 200
    assert r.json()["app"] == "supplierpapers"


def test_complete_and_missing():
    docs = [doc(), doc(type="nda"), doc(type="tax")]
    out = analyze([sup()], docs)
    assert out["counts"]["complete"] == 1
    out = analyze([sup()], docs[:2])
    assert out["counts"]["missing"] == 1
    assert any(f["code"] == "missing" and f["type"] == "tax"
               for f in out["results"][0]["findings"])


def test_superseded_only_is_missing_inverse():
    docs = [doc(status="superseded"), doc(type="nda"), doc(type="tax")]
    assert analyze([sup()], docs)["counts"]["missing"] == 1
    docs = [doc(), doc(type="nda"), doc(type="tax"),
            doc(status="superseded", expiryAt="2026-01-01T00:00:00Z")]
    assert analyze([sup()], docs)["counts"]["complete"] == 1


def test_unknown_expiry_and_status_never_compliant():
    docs = [doc(expiryAt=None, expiryState="unknown"), doc(type="nda"), doc(type="tax")]
    assert analyze([sup()], docs)["counts"]["unknown"] == 1
    docs = [doc(status="unknown"), doc(type="nda"), doc(type="tax")]
    assert analyze([sup()], docs)["counts"]["unknown"] == 1
    docs = [doc(expiryAt=None, expiryState="none"), doc(type="nda"), doc(type="tax")]
    assert analyze([sup()], docs)["counts"]["unknown"] == 1


def test_expired_and_expiring():
    docs = [doc(expiryAt="2026-12-01T00:00:00Z"), doc(type="nda"), doc(type="tax")]
    assert analyze([sup()], docs)["counts"]["expired"] == 1
    docs = [doc(expiryAt="2027-01-20T00:00:00Z"), doc(type="nda"), doc(type="tax")]
    assert analyze([sup()], docs)["counts"]["expiring"] == 1


def test_template_and_custom_required():
    out = analyze([sup(category="manufacturing")], [doc()])
    assert out["results"][0]["required"] == ["insurance", "iso", "tax", "audit"]
    out = analyze([sup(requiredTypes=["audit"])], [doc(type="audit")])
    assert out["counts"]["complete"] == 1


def test_sample_excluded_and_secrets_rejected():
    out = analyze([sup(sample=True)], [doc(sample=True)])
    assert out["total"] == 0
    r = client.post("/analyze", json={"suppliers": [sup(name="sk-abcdefgh12345678")],
                                       "documents": [], "now": NOW})
    assert r.status_code == 422
    r = client.post("/analyze", json={"suppliers": [sup(api_key="x")],
                                       "documents": [], "now": NOW})
    assert r.status_code == 422
    r = client.post("/analyze", json={"suppliers": [sup()],
                                       "documents": [doc(status="bogus")], "now": NOW})
    assert r.status_code == 422
