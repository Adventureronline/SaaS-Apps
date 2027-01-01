import json, os, tempfile
os.environ["GRANTSCOPE_DB"]=tempfile.mktemp(suffix=".db")
from fastapi.testclient import TestClient
from app.main import app
c=TestClient(app)
def test_cloudtrail_admin():
    payload={"Records":[{"eventTime":"2026-12-26T10:00:00Z","eventName":"AttachUserPolicy","userIdentity":{"arn":"arn:aws:iam::1:user/ops"},"requestParameters":{"userName":"ravi","policyArn":"arn:aws:iam::aws:policy/AdministratorAccess"}}]}
    r=c.post("/import",json={"text":json.dumps(payload)});assert r.status_code==200;assert r.json()["findings"][0]["severity"]=="HIGH"
def test_gcp_owner_and_health():
    assert c.get("/health").json()["ok"]
    payload=[{"timestamp":"2026-12-26T10:00:00Z","protoPayload":{"methodName":"SetIamPolicy","authenticationInfo":{"principalEmail":"a@co.com"},"resourceName":"projects/x","request":{"role":"roles/owner"}}}]
    r=c.post("/import",json={"text":json.dumps(payload)});assert r.json()["provider"]=="GCP"
def test_bad_import_422():
    assert c.post("/import",json={"text":""}).status_code==422

import urllib.parse
from app.main import parse_report, parse_grants_report, findings as py_findings, diff_grants, VERSION

def _ct(action, rp):
    return json.dumps({"Records": [{"eventTime": "2027-01-01T10:00:00Z", "eventName": action,
        "userIdentity": {"arn": "arn:aws:iam::1:user/ops"}, "requestParameters": rp}]})

def test_version():
    assert VERSION == "0.2.0" and c.get("/health").json()["version"] == "0.2.0"

def test_detach_admin_never_high_inverse_attach_high():
    for action, rp in [
        ("DetachUserPolicy", {"userName": "ravi", "policyArn": "arn:aws:iam::aws:policy/AdministratorAccess"}),
        ("DetachRolePolicy", {"roleName": "svc", "policyArn": "arn:aws:iam::aws:policy/AdministratorAccess"}),
        ("RemoveUserFromGroup", {"userName": "ravi", "groupName": "Administrators"}),
        ("DeleteRole", {"roleName": "Owner"}),
    ]:
        f = py_findings(parse_report(_ct(action, rp))[0])
        assert [x for x in f if x["severity"] == "HIGH"] == [], action
        assert len(f) == 1 and f[0]["severity"] == "LOW"
    f = py_findings(parse_report(_ct("AttachUserPolicy",
        {"userName": "ravi", "policyArn": "arn:aws:iam::aws:policy/AdministratorAccess"}))[0])
    assert any(x["severity"] == "HIGH" and "Admin-level grant" in x["title"] for x in f)
    f = py_findings(parse_report(_ct("AddUserToGroup",
        {"userName": "ravi", "groupName": "Administrators"}))[0])
    assert any(x["severity"] == "HIGH" for x in f)

def test_azure_owner_delete_vs_write_and_gcp_remove():
    mk = lambda op: json.dumps({"value": [{"eventTimestamp": "2027-01-01T10:00:00Z", "caller": "a@co.com",
        "operationName": {"value": op}, "resourceId": "/subscriptions/x", "properties": {"role": "Owner"}}]})
    assert not [x for x in py_findings(parse_report(mk("Microsoft.Authorization/roleAssignments/delete"))[0]) if x["severity"] == "HIGH"]
    assert [x for x in py_findings(parse_report(mk("Microsoft.Authorization/roleAssignments/write"))[0]) if x["severity"] == "HIGH"]
    gcp = lambda a: json.dumps([{"timestamp": "2027-01-01T10:00:00Z", "protoPayload": {"methodName": "SetIamPolicy",
        "authenticationInfo": {"principalEmail": "a@co.com"}, "resourceName": "projects/x",
        "request": {"policyDelta": {"bindingDeltas": [{"action": a, "role": "roles/owner"}]}}}}])
    assert not [x for x in py_findings(parse_report(gcp("REMOVE"))[0]) if x["severity"] == "HIGH"]
    assert [x for x in py_findings(parse_report(gcp("ADD"))[0]) if x["severity"] == "HIGH"]

def test_parse_failures_counted_and_dedupe_and_secrets():
    events, skipped, errors = parse_report(json.dumps({"Records": [{"eventName": "AttachUserPolicy"}, None, {"eventTime": "x"}]}))
    assert len(events) == 1 and skipped == 2 and len(errors) == 2
    assert parse_report("{not json")[1] == 1
    payload = _ct("CreateAccessKey", {"userName": "svc-dedupe-1",
        "secretAccessKey": "wJalrXUtnFEMI/K7MDENG", "accessKeyId": "AKIAIOSFODNN7EXAMPLE"})
    r1 = c.post("/import", json={"text": payload, "source": "file:x.json"}).json()
    r2 = c.post("/import", json={"text": payload, "source": "file:x.json"}).json()
    assert r1["imported"] == 1 and r2["imported"] == 0 and r2["duplicates"] == 1
    assert "wJalr" not in json.dumps(r1) and "AKIAIOSFODNN7EXAMPLE" not in json.dumps(c.get("/events").json())

def test_credential_report_dormant_unknown():
    from datetime import datetime, timedelta, timezone
    old = (datetime.now(timezone.utc) - timedelta(days=200)).isoformat()
    recent = (datetime.now(timezone.utc) - timedelta(days=2)).isoformat()
    head = ("user,arn,user_creation_time,password_enabled,password_last_used,mfa_active,"
            "access_key_1_active,access_key_1_last_used_date,access_key_2_active,access_key_2_last_used_date")
    csv_text = "\n".join([head,
        f"<root_account>,arn:root,2020-01-01T00:00:00Z,true,{recent},true,false,N/A,false,N/A",
        f"dormant-user,arn:x,2020-01-01T00:00:00Z,true,{old},false,true,{old},false,N/A",
        f"no-dates,arn:x,2020-01-01T00:00:00Z,false,no_information,false,false,N/A,false,N/A",
        ",arn:x,2020-01-01T00:00:00Z,false,N/A,false,false,N/A,false,N/A"])
    grants, skipped, _ = parse_grants_report(csv_text, "file:credential-report.csv")
    assert len(grants) == 3 and skipped == 1
    d = diff_grants([], grants)
    assert [g["principal"] for g in d["dormant"]] == ["dormant-user"]
    assert [g["principal"] for g in d["dormantUnknown"]] == ["no-dates"]
    r = c.post("/snapshot", json={"text": csv_text, "source": "file:credential-report.csv"})
    assert r.status_code == 200 and r.json()["skipped"] == 1
    assert [g["principal"] for g in r.json()["admin"]] == ["<root_account>"]

def test_gaad_snapshot_admin_detection():
    doc = urllib.parse.quote(json.dumps({"Statement": [{"Effect": "Allow", "Action": "*", "Resource": "*"}]}))
    payload = json.dumps({
        "UserDetailList": [{"UserName": "ravi", "AttachedManagedPolicies": [{"PolicyName": "AdministratorAccess"}], "GroupList": ["Admins"]}],
        "GroupDetailList": [{"GroupName": "Admins", "AttachedManagedPolicies": [{"PolicyName": "ReadOnlyAccess"}]}],
        "RoleDetailList": [{"RoleName": "deploy", "RolePolicyList": [{"PolicyName": "inline-admin", "PolicyDocument": doc}]}],
        "Policies": [{"PolicyName": "CustomAdmin", "AttachmentCount": 1,
                      "PolicyVersionList": [{"IsDefaultVersion": True, "Document": doc}]}]})
    grants, skipped, _ = parse_grants_report(payload, "file:gaad.json")
    roles = {f"{g['principal']}|{g['role']}" for g in grants}
    assert "ravi|AdministratorAccess" in roles and "ravi|group:Admins" in roles
    assert "group:Admins|ReadOnlyAccess" in roles
    assert any(r.startswith("role:deploy|inline:inline-admin (full-admin") for r in roles)
    assert "policy:CustomAdmin|full-admin policy (Action * on *)" in roles
    d = diff_grants([], grants)
    assert len(d["adminAdded"]) >= 3 and d["dormant"] == [] and len(d["dormantUnknown"]) == len(grants)
