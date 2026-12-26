import os, tempfile
from datetime import date, timedelta
os.environ["SQLITE_PATH"] = tempfile.mktemp(suffix=".db")
from fastapi.testclient import TestClient
from app.main import app

c = TestClient(app)
rel = lambda days: (date.today() + timedelta(days=days)).isoformat()


def test_flow():
    assert c.get("/health").json() == {"ok": True, "service": "answervault"}
    a = c.post("/answers", json={"topic": "Encryption at rest", "answer": "AES-256",
               "evidence": "https://example.com/e", "approved_by": "CISO",
               "expires_at": rel(300), "keywords": "encryption rest aes256 aes 256 data"}).json()
    # expired answer seeded directly would be rejected by the API now; use past via second app path:
    assert c.post("/answers", json={"topic": "Old", "answer": "x", "approved_by": "CISO",
                  "expires_at": rel(-1)}).status_code == 422
    assert c.post("/answers", json={"topic": "No approver", "answer": "x",
                  "approved_by": " "}).status_code == 422
    q1 = c.post("/questions", json={"text": "Is data encrypted at rest?"}).json()["id"]
    q2 = c.post("/questions", json={"text": "Do you hold ISO 27001 certification?"}).json()["id"]
    q3 = c.post("/questions", json={"text": "Is data encrypted in transit?"}).json()["id"]
    c.post("/match")
    qs = {q["id"]: q for q in c.get("/questions").json()}
    assert qs[q1]["status"] == "matched" and qs[q1]["answer_id"] == a["id"]
    assert qs[q1]["confidence"] >= 50 and "encrypt" in qs[q1]["matched_terms"]
    assert qs[q2]["status"] == "gap" and qs[q2]["gap_reason"] == "no-approved-answer"
    # transit question must not receive the at-rest answer
    assert qs[q3]["status"] == "gap"
    assert c.post(f"/questions/{q1}/approve").json()["status"] == "approved"
    assert c.post(f"/questions/{q2}/approve").status_code == 409
    assert len(c.get("/gaps").json()) == 2
    s = c.get("/stats").json()
    assert s["questions"] == 3 and s["approved"] == 1 and s["gaps"] == 2


def test_expired_never_matched_and_approved_demoted():
    import sqlite3
    from app.main import DB
    conn = sqlite3.connect(DB)
    conn.execute("INSERT INTO answers VALUES('old1','Incident response','incident response plan',"
                 "'old plan','https://example.com/ir','Security','CISO',?,?,?)",
                 (rel(-200), rel(-21), "incident response breach plan"))
    conn.execute("INSERT INTO questions VALUES('qx','Do you have an incident response plan for breaches?',"
                 "'IR','approved','old1',90,NULL,NULL)")
    conn.commit(); conn.close()
    c.post("/match")
    qs = {q["id"]: q for q in c.get("/questions").json()}
    assert qs["qx"]["status"] == "gap" and qs["qx"]["gap_reason"] == "answer-expired"
    assert any(a["id"] == "old1" for a in c.get("/stale").json())


def test_matching_audit_no_false_matches():
    from app.main import diagnose
    today = date.today().isoformat()
    def A(i, topic, q, kw, exp=300):
        return {"id": i, "topic": topic, "question": q, "keywords": kw, "expires_at": rel(exp)}
    bank = [A("a1", "Encryption at rest", "Is customer data encrypted at rest?", "encryption rest aes256 aes 256 data storage disk keys"),
            A("a2", "Encryption in transit", "Is data encrypted in transit?", "encryption transit tls https transport certificate network traffic api"),
            A("a3", "MFA", "Do you enforce multi-factor authentication?", "mfa multi factor authentication 2fa login access employee enforced"),
            A("a5", "Incident response", "Do you have an incident response plan?", "incident response breach notification plan tabletop", exp=-21)]
    assert diagnose("Is data encrypted in transit using TLS?", bank, today)["answer"]["id"] == "a2"
    assert diagnose("Is customer data encrypted at rest?", bank, today)["answer"]["id"] == "a1"
    for q in ["Do you hold ISO 27001 certification?",
              "Do you perform background checks on employees?",
              "Do you support SSO via SAML?",
              "Do you enforce least privilege access?",
              "Describe physical security at your data centers"]:
        assert diagnose(q, bank, today)["answer"] is None, q
    assert diagnose("Do you have an incident response plan?", bank, today)["reason"] == "only-expired-answer"
    assert diagnose("Are backups encrypted?", bank + [
        A("a4", "Backups", "How often are backups taken and tested?", "backup restore recovery retention")],
        today)["reason"] == "ambiguous-match"
