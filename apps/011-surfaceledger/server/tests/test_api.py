"""Mocked-network tests: no real CT/DoH/RDAP calls leave the process."""
import json
from datetime import datetime, timedelta, timezone

import httpx
import pytest
from fastapi.testclient import TestClient

from app import main
from app.db import Store
from app.rules import (build_findings, dangling_risk, diff_hosts,
                       expiry_severity, parse_dmarc, parse_spf, risk_score)

NOW = datetime.now(timezone.utc)
SOON = (NOW + timedelta(days=5)).isoformat()       # cert <=7d -> high
FAR = (NOW + timedelta(days=200)).isoformat()


def issuances(hosts):
    return [{"dns_names": [h], "not_before": "2026-01-01T00:00:00Z",
             "not_after": SOON if h.startswith("old") else FAR,
             "issuer": {"name": "Test CA"}} for h in hosts]


def make_handler(state):
    """Fake Cert Spotter + Cloudflare DoH + RDAP."""
    def handler(request: httpx.Request) -> httpx.Response:
        host, path = request.url.host, request.url.path
        if host == "api.certspotter.com":
            return httpx.Response(200, json=issuances(state["hosts"]))
        if host == "cloudflare-dns.com":
            name, rtype = request.url.params["name"], request.url.params["type"]
            answers = []
            if name == "example.com" and rtype == "TXT":
                answers = [{"name": name, "type": 16, "TTL": 300,
                            "data": '"v=spf1 -all"'}]
            elif name == "_dmarc.example.com":
                answers = [{"name": name, "type": 16, "TTL": 300,
                            "data": '"v=DMARC1; p=none"'}]
            elif name == "old.example.com" and rtype == "CNAME":
                answers = [{"name": name, "type": 5, "TTL": 300,
                            "data": "gone-app.herokuapp.com."}]
            elif name == "gone-app.herokuapp.com":
                return httpx.Response(200, json={"Status": 3, "Answer": []})
            elif rtype == "A" and name in ("example.com", "www.example.com"):
                answers = [{"name": name, "type": 1, "TTL": 300, "data": "192.0.2.1"}]
            return httpx.Response(200, json={"Status": 0, "Answer": answers})
        if host == "rdap.org":
            return httpx.Response(200, json={
                "events": [{"eventAction": "expiration", "eventDate": FAR}],
                "entities": [{"roles": ["registrar"],
                              "vcardArray": ["vcard", [["fn", {}, "text", "Test Registrar"]]]}]})
        return httpx.Response(404, json={})
    return handler


@pytest.fixture()
def client(tmp_path):
    state = {"hosts": ["example.com", "www.example.com", "old.example.com"]}
    main.store = Store(sqlite_path=str(tmp_path / "test.db"))
    main.transport = httpx.MockTransport(make_handler(state))
    with TestClient(main.app) as c:
        c.state = state
        yield c
    main.transport = None


def scan(client):
    r = client.post("/scans", json={"domain": "example.com", "attested": True})
    assert r.status_code == 201, r.text
    return r.json()


def test_attestation_required(client):
    r = client.post("/scans", json={"domain": "example.com", "attested": False})
    assert r.status_code == 403
    r = client.post("/scans", json={"domain": "not a domain", "attested": True})
    assert r.status_code == 422


def test_scan_findings_and_severity(client):
    body = scan(client)
    kinds = {(f["kind"], f["severity"]) for f in body["findings"]}
    assert ("dangling-cname", "high") in kinds          # NXDOMAIN cloud target
    assert ("cert-expiry", "high") in kinds             # cert <=7d
    assert ("dmarc-none", "low") in kinds               # p=none
    assert ("caa-missing", "low") in kinds
    assert body["dns"]["spf"]["all"] == "-all"
    assert body["rdap"]["registrar"] == "Test Registrar"
    assert body["risk"]["score"] == min(
        100, sum({"high": 25, "medium": 10, "low": 3, "info": 1}[f["severity"]]
                 for f in body["findings"]))
    assert sorted(body["diff"]["added"]) == sorted(
        ["example.com", "www.example.com", "old.example.com"])


def test_snapshot_diff_and_two_miss_grace(client):
    scan(client)
    client.state["hosts"] = ["example.com", "www.example.com", "new.example.com"]
    body = scan(client)
    assert body["diff"]["added"] == ["new.example.com"]
    assert body["diff"]["removed"] == ["old.example.com"]
    assert body["diff"]["missing_once"] == ["old.example.com"]   # grace, not gone
    assert body["diff"]["gone"] == []
    body = scan(client)                                          # second miss
    assert body["diff"]["gone"] == ["old.example.com"]
    assert any(f["kind"] == "disappeared" and f["severity"] == "medium"
               for f in body["findings"])
    snaps = client.get("/domains/example.com/snapshots").json()
    assert len(snaps) == 3 and snaps[-1]["hosts"] == sorted(client.state["hosts"])
    d = client.get("/domains/example.com/diff").json()
    assert d["added"] == [] and d["removed"] == []


def test_get_scan_roundtrip(client):
    body = scan(client)
    got = client.get(f"/scans/{body['scan_id']}").json()
    assert got["domain"] == "example.com" and len(got["assets"]) == 3
    assert client.get("/scans/9999").status_code == 404
    assert client.get("/health").json()["database"] == "sqlite"


def test_rules_units():
    assert parse_spf([])["present"] is False
    assert parse_spf(['"v=spf1 +all"'])["weak"] is True
    assert parse_dmarc(['"v=DMARC1; p=reject; sp=reject"'])["weak"] is False
    assert dangling_risk("x.herokuapp.com", 3, False)["risk"] == "high"
    assert dangling_risk("x.herokuapp.com", 0, False)["risk"] == "medium"
    assert dangling_risk("x.example.org", 3, False)["risk"] == "none"
    assert diff_hosts(["a", "b"], ["b", "c"]) == {
        "added": ["c"], "removed": ["a"], "kept": ["b"]}
    assert expiry_severity("cert", -1) == "high"
    assert expiry_severity("cert", 30) == "medium"
    assert expiry_severity("domain", 61) is None
    assert risk_score([{"severity": "high"}, {"severity": "low", "suppressed": True}]
                      )["score"] == 25


def test_build_findings_missing_email_dns():
    dns = {"spf": parse_spf([]), "dmarc": parse_dmarc([]), "caa": []}
    findings = build_findings("example.com", dns, {"expiry": None}, [], {})
    kinds = {(f["kind"], f["severity"]) for f in findings}
    assert ("spf-missing", "medium") in kinds
    assert ("dmarc-missing", "medium") in kinds
