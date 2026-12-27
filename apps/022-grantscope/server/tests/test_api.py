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
