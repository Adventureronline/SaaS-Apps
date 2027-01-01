import os
os.environ["SQLITE_PATH"] = "/tmp/runbookrehearsal-test.db"
if os.path.exists("/tmp/runbookrehearsal-test.db"):
    os.remove("/tmp/runbookrehearsal-test.db")

from fastapi.testclient import TestClient
from app.main import app

client = TestClient(app)

RB = {
    "id": "r1", "title": "Failover", "rtoMinutes": 60,
    "steps": [
        {"id": "a", "title": "Declare", "owner": "Lead", "expectedMinutes": 5,
         "dependsOn": [], "verification": "channel", "rollback": "stand down"},
        {"id": "b", "title": "Fail over", "owner": "", "expectedMinutes": None,
         "dependsOn": ["a", "ghost"], "verification": "", "rollback": ""},
    ],
}


def test_health():
    r = client.get("/health")
    assert r.status_code == 200
    assert r.json()["app"] == "RunbookRehearsal"
    assert r.json()["llm_calls"] == 0


def test_analyze_gaps_and_missing_dep():
    r = client.post("/analyze", json=RB)
    assert r.status_code == 200
    body = r.json()
    assert body["gaps"]["noOwner"] == ["Fail over"]
    assert body["gaps"]["expectedTotal"] is None  # unknown, never partial sum
    assert body["gaps"]["readiness"] < 100
    assert body["dependencies"]["missing"] == [{"step": "Fail over", "dep": "ghost"}]


def test_empty_readiness_unknown():
    r = client.post("/analyze", json={"steps": []})
    assert r.json()["gaps"]["readiness"] is None


def test_cycle_order_null():
    rb = {"steps": [
        {"id": "a", "title": "A", "dependsOn": ["b"]},
        {"id": "b", "title": "B", "dependsOn": ["a"]},
    ]}
    r = client.post("/analyze", json=rb)
    assert r.json()["dependencies"]["order"] is None
    assert r.json()["dependencies"]["cycles"]


def test_drill_score_rto_met_and_exceeded():
    ok = client.post("/drill-score", json={"runbook": RB, "results": {
        "a": {"status": "pass", "actualMinutes": 20},
        "b": {"status": "pass", "actualMinutes": 20}}}).json()
    assert ok["rto"] == "met" and ok["passRate"] == 100
    over = client.post("/drill-score", json={"runbook": RB, "results": {
        "a": {"status": "pass", "actualMinutes": 50},
        "b": {"status": "pass", "actualMinutes": 20}}}).json()
    assert over["rto"] == "exceeded"


def test_unknown_actual_never_met():
    sc = client.post("/drill-score", json={"runbook": RB, "results": {
        "a": {"status": "pass", "actualMinutes": None},
        "b": {"status": "pass", "actualMinutes": 1}}}).json()
    assert sc["actualTotal"] is None
    assert sc["rto"] == "unknown"


def test_not_drilled_unknown():
    sc = client.post("/drill-score", json={"runbook": RB, "results": {}}).json()
    assert sc["passRate"] is None
    assert "unknown" in sc["verdict"]


def test_key_fields_rejected():
    r = client.post("/analyze", json={**RB, "api_key": "sk-1234567890abcdef"})
    assert r.status_code == 422
    r = client.post("/drill-score", json={"runbook": RB, "results": {}, "token": "x"})
    assert r.status_code == 422


def test_skip_loophole_closed():
    steps = [{"id": f"s{i}", "title": f"S{i}", "owner": "Ops", "expectedMinutes": 5,
              "verification": "v", "rollback": "r"} for i in range(10)]
    results = {"s0": {"status": "pass", "actualMinutes": 5}}
    results.update({f"s{i}": {"status": "skip"} for i in range(1, 10)})
    sc = client.post("/drill-score", json={"runbook": {"rtoMinutes": 60, "steps": steps},
                                           "results": results, "wallClockMinutes": 5}).json()
    assert sc["passRate"] == 10
    assert "Incomplete" in sc["verdict"] and "passed" not in sc["verdict"]
    assert sc["rto"] == "unknown" and sc["complete"] is False


def test_wall_clock_and_rpo():
    rb = {**RB, "rpoMinutes": 15}
    sc = client.post("/drill-score", json={"runbook": rb, "wallClockMinutes": 75,
                                           "rpoActualMinutes": 40, "results": {
        "a": {"status": "pass", "actualMinutes": 10},
        "b": {"status": "pass", "actualMinutes": 10}}}).json()
    assert sc["actualTotal"] == 20 and sc["rtoBasisMinutes"] == 75
    assert sc["rto"] == "exceeded" and sc["rpo"] == "exceeded"
    blank = client.post("/drill-score", json={"runbook": rb, "results": {
        "a": {"status": "pass", "actualMinutes": 10},
        "b": {"status": "pass", "actualMinutes": 10}}}).json()
    assert blank["rpo"] == "unknown"


def test_negative_durations_rejected():
    assert client.post("/analyze", json={"steps": [
        {"id": "a", "title": "A", "expectedMinutes": -5}]}).status_code == 422
    assert client.post("/analyze", json={"rtoMinutes": -1, "steps": []}).status_code == 422
    assert client.post("/drill-score", json={"runbook": RB, "results": {
        "a": {"status": "pass", "actualMinutes": -1}}}).status_code == 422
    assert client.post("/drill-score", json={"runbook": RB, "results": {},
                                             "wallClockMinutes": -3}).status_code == 422


def test_critical_path_and_placeholders_and_rounding():
    chain = {"rtoMinutes": 60, "steps": [
        {"id": "a", "title": "A", "owner": "TBD", "expectedMinutes": 50,
         "verification": "v", "rollback": "r"},
        {"id": "b", "title": "B", "owner": "Ops", "expectedMinutes": 50,
         "dependsOn": ["a"], "verification": "none", "rollback": "r"}]}
    g = client.post("/analyze", json=chain).json()["gaps"]
    assert g["expectedCritical"] == 100 and g["rtoFeasible"] is False
    assert g["noOwner"] == ["A"] and g["noVerification"] == ["B"]
    assert g["readiness"] <= 99
    # missing dep -> order null
    body = client.post("/analyze", json=RB).json()
    assert body["dependencies"]["order"] is None
    # JS rounding parity: 1/8 pass = 12.5 -> 13 (not banker's 12)
    steps = [{"id": f"s{i}", "title": f"S{i}", "owner": "o", "expectedMinutes": 1,
              "verification": "v", "rollback": "r"} for i in range(8)]
    sc = client.post("/drill-score", json={"runbook": {"steps": steps}, "results": {
        "s0": {"status": "pass", "actualMinutes": 1},
        **{f"s{i}": {"status": "fail", "actualMinutes": 1} for i in range(1, 8)}}}).json()
    assert sc["passRate"] == 13
