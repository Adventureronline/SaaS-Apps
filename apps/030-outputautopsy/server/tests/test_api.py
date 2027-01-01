import os
os.environ["SQLITE_PATH"] = "/tmp/outputautopsy-test.db"
if os.path.exists("/tmp/outputautopsy-test.db"):
    os.remove("/tmp/outputautopsy-test.db")
from fastapi.testclient import TestClient
from app.main import app
from app.db import init

init()
c = TestClient(app)

def add(**kw):
    body = {"date":"2027-01-10","model":"m1","category":"hallucination","severity":"sev2","status":"open"}
    body.update(kw)
    r = c.post("/incidents", json=body)
    assert r.status_code == 200, r.text
    return r.json()["stored"]

def test_health_zero_llm_calls():
    r = c.get("/health")
    assert r.status_code == 200 and r.json()["llm_calls"] == 0

def test_repeat_aging_and_future():
    add(id="a", date="2027-01-05", severity="sev1")
    add(id="b", date="2027-01-12")
    add(id="future", date="2027-03-01", category="toxic")
    s = c.get("/summary", params={"now":"2027-01-15"}).json()
    assert s["llm_calls"] == 0
    assert len(s["repeats"]) == 1 and s["repeats"][0]["count"] == 2
    assert s["analyses"]["a"]["age_days"] == 10
    assert s["analyses"]["a"]["open_critical"] is True
    assert s["analyses"]["future"]["future_dated"] is True
    assert s["analyses"]["future"]["age_days"] is None

def test_closed_without_fix_and_mttr():
    add(id="c1", date="2027-01-01", status="closed", category="format", severity="sev4",
        fix="", root_cause="r", regression_test="yes", resolved_date="2027-01-05")
    add(id="c2", date="2027-01-01", status="fixed", category="format", severity="sev4",
        fix="guardrail", root_cause="r", regression_test="no", resolved_date="2027-01-03")
    s = c.get("/summary", params={"now":"2027-01-15"}).json()
    assert any("Closed without" in w for w in s["analyses"]["c1"]["warnings"])
    assert any("without a regression test" in w for w in s["analyses"]["c2"]["warnings"])
    assert s["mttr_days"] == 3 and s["mttr_count"] == 2

def test_unknown_never_guessed():
    add(id="u", category="weird", severity="banana", status="???")
    s = c.get("/summary", params={"now":"2027-01-15"}).json()
    assert s["by_category"]["unknown"] >= 1
    assert s["by_severity"]["unknown"] >= 1

def test_key_field_rejected_never_stored():
    r = c.post("/incidents", json={"date":"2027-01-10","model":"m1","api_key":"sk-secret"})
    assert r.status_code == 422
    rows = c.get("/incidents").json()["incidents"]
    assert all("sk-secret" not in str(row) for row in rows)

def test_bad_date_rejected():
    r = c.post("/incidents", json={"date":"not-a-date","model":"m1"})
    assert r.status_code == 422

def test_v02_lifecycle_edit_delete():
    add(id="lc", date="2027-01-10", status="open", category="toxic", model="lc-model")
    r = c.post("/incidents/lc/transition", json={"status":"investigating","today":"2027-01-12"})
    assert r.status_code == 200 and r.json()["resolved_date"] == ""
    r = c.post("/incidents/lc/transition", json={"status":"fixed","today":"2027-01-13"})
    assert r.json() == {"id":"lc","status":"fixed","resolved_date":"2027-01-13"}
    r = c.post("/incidents/lc/transition", json={"status":"closed","today":"2027-01-14"})
    assert r.json()["resolved_date"] == "2027-01-13"  # kept
    assert c.post("/incidents/lc/transition", json={"status":"fixed"}).status_code == 422
    r = c.post("/incidents/lc/transition", json={"status":"open","today":"2027-01-15"})  # reopen
    assert r.json() == {"id":"lc","status":"open","resolved_date":""}
    r = c.patch("/incidents/lc", json={"root_cause":"rc","fix":"f","regression_test":"yes",
                                       "action_items":[{"text":"t","due":"2027-01-20","done":True}]})
    assert r.status_code == 200
    row = [x for x in c.get("/incidents").json()["incidents"] if x["id"]=="lc"][0]
    assert row["root_cause"]=="rc" and row["action_items"][0]["done"] is True
    assert c.delete("/incidents/lc").status_code == 200
    assert c.delete("/incidents/lc").status_code == 404

def test_v02_strict_dates_and_users_unknown():
    assert c.post("/incidents", json={"date":"2027-02-31","model":"m1"}).status_code == 422
    assert c.post("/incidents", json={"date":"2027-01-10","model":"m1",
                                      "resolved_date":"2027-02-31"}).status_code == 422
    add(id="neg-users", users_affected=-5)
    add(id="nan-users", users_affected="many")
    rows = {x["id"]:x for x in c.get("/incidents").json()["incidents"]}
    assert rows["neg-users"]["users_affected"] is None
    assert rows["nan-users"]["users_affected"] is None

def test_v02_future_resolved_excluded_from_mttr():
    add(id="future-resolved", date="2027-01-01", status="closed", category="format",
        model="fr-model", fix="f", root_cause="r", regression_test="yes",
        resolved_date="2027-03-01")
    s = c.get("/summary", params={"now":"2027-01-15"}).json()
    assert any("in the future" in w for w in s["analyses"]["future-resolved"]["warnings"])
    # MTTR still only the two earlier resolved cases (3.0 over 2).
    assert s["mttr_days"] == 3 and s["mttr_count"] == 2

def test_v02_dedupe_upsert_and_import_report():
    body = {"id":"dup","date":"2027-01-10","model":"dup-model","category":"toxic",
            "severity":"sev3","status":"open"}
    assert c.post("/incidents", json=body).json()["result"] in ("added","skipped")
    assert c.post("/incidents", json=body).json()["result"] == "skipped"
    changed = dict(body, fix="new fix")
    assert c.post("/incidents", json=changed).json()["result"] == "updated"
    rows = [x for x in c.get("/incidents").json()["incidents"] if x["id"]=="dup"]
    assert len(rows) == 1 and rows[0]["fix"] == "new fix"
    r = c.post("/incidents/import", json={"incidents":[changed,
               {"id":"imp-1","date":"2027-01-11","model":"m9"},
               {"id":"imp-bad","date":"2027-02-31","model":"m9"}]})
    assert r.json() == {"added":1,"updated":0,"skipped":2}

def test_v02_backup_round_trip_and_legacy_shape():
    add(id="bk", date="2027-01-10", model="bk-model", category="pii-leak", severity="sev1",
        status="closed", fix="f", root_cause="r", regression_test="yes",
        resolved_date="2027-01-12", source="AI Incident Database",
        checked_at="2027-01-15T00:00:00Z", bad_output="leaked sk-ant-abcdefgh12345678")
    backup = c.get("/export").json()
    assert backup["version"] == "0.2.0" and backup["app"] == "OutputAutopsy"
    bk = [x for x in backup["incidents"] if x["id"]=="bk"][0]
    assert bk["source"] == "AI Incident Database" and bk["checkedAt"].startswith("2027-01-15")
    assert "sk-ant-abcdefgh" not in str(backup)  # key-like stripped
    # Re-importing our own backup adds nothing new (upsert dedupe).
    r = c.post("/incidents/import", json=backup)
    assert r.json()["added"] == 0
    # Legacy v0.1 shape with camelCase rows restores.
    legacy = {"app":"OutputAutopsy","exportedIncidents":[
        {"id":"legacy-1","date":"2027-01-09","model":"m1","promptSummary":"p",
         "badOutput":"bad","expectedOutput":"good","category":"toxic","severity":"sev2",
         "usersAffected":3,"detectedBy":"user","status":"open","rootCause":"","fix":"",
         "regressionTest":"unknown","resolvedDate":"","actionItems":[],"link":""}]}
    assert c.post("/incidents/import", json=legacy).json() == {"added":1,"updated":0,"skipped":0}
    # Key fields inside an import are rejected outright.
    r = c.post("/incidents/import", json={"incidents":[{"date":"2027-01-10","api_key":"sk-x"}]})
    assert r.status_code == 422
    assert c.get("/health").json()["version"] == "0.2.0"
