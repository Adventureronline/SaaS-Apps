from fastapi.testclient import TestClient
from app.main import app
c = TestClient(app)
def post(docs): return c.post("/analyze", json={"documents": docs, "today": "2027-01-02"})
def test_health(): assert c.get("/health").json()["app"] == "expiryvault"
def test_renew_now_boundary():
    r = post([{"title":"Passport","expires_on":"2027-04-02","lead_days":90,"renewal_cost":1500,"currency":"INR"}]).json()
    assert r["items"][0]["state"] == "renew-now" and r["items"][0]["renew_by"] == "2027-01-02"
    assert r["forecast"] == [{"period":"2027 INR","total":1500}]
def test_lifetime_and_unknown():
    r = post([{"title":"W","lifetime":True},{"title":"P"}]).json()
    assert r["counts"] == {"lifetime":1,"unknown":1} and r["unknown_date"] == 1
def test_superseded_never_overdue():
    r = post([{"title":"Old","expires_on":"2020-01-01","status":"renewed","superseded_by":"x"}]).json()
    assert r["counts"] == {"superseded":1}
def test_sample_excluded():
    assert post([{"title":"S","sample":True,"expires_on":"2020-01-01"}]).json()["total"] == 0
def test_full_number_rejected():
    assert post([{"title":"4111 1111 1111 1111"}]).status_code == 422
    assert post([{"title":"Card","last4":"411111"}]).status_code == 422
def test_secret_field_rejected():
    assert c.post("/analyze", json={"documents":[{"title":"X","api_key":"sk-1234567890abcdef"}]}).status_code == 422
def test_unknown_cost_separate():
    r = post([{"title":"Permit","expires_on":"2027-05-01"}]).json()
    assert r["unknown_cost"] == 1 and r["forecast"] == []
