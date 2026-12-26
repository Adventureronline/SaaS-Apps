import sys
from pathlib import Path
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).parent.parent))
from fastapi.testclient import TestClient  # noqa: E402
from app.main import app  # noqa: E402

client = TestClient(app)


def test_health():
    assert client.get("/health").json()["status"] == "ok"


def test_lint_flags_risky_record():
    resp = client.post("/lint", json={
        "name": "ResumeRanker", "purpose": "hiring screening",
        "data_sensitivity": "confidential", "approval": "proposed"})
    rules = {f["rule"] for f in resp.json()["findings"]}
    assert {"no-owner", "unapproved-sensitive-data",
            "high-risk-no-oversight", "licence-unknown",
            "unpinned-version"} <= rules


def test_lint_clean_record():
    resp = client.post("/lint", json={
        "name": "Embedder", "owner": "Platform", "purpose": "search",
        "data_sensitivity": "internal", "approval": "approved", "approver": "Board",
        "license": "apache-2.0", "version": "v2.2", "deployment": "self-hosted",
        "human_oversight": "Search lead reviews changes",
        "review_due": "2999-01-01"})
    assert resp.json()["findings"] == []


class FakeResp:
    status_code = 200

    def json(self):
        return {"id": "openai-community/gpt2", "downloads": 27135813,
                "likes": 100, "lastModified": "2024-02-19T00:00:00.000Z",
                "pipeline_tag": "text-generation", "gated": False,
                "cardData": {"license": "mit"}}


def test_hf_proxy_mocked():
    mock_client = AsyncMock()
    mock_client.get.return_value = FakeResp()
    mock_client.__aenter__.return_value = mock_client
    with patch("app.main.httpx.AsyncClient", return_value=mock_client):
        resp = client.get("/hf/models/openai-community/gpt2")
    assert resp.status_code == 200
    assert resp.json()["license"] == "mit"
    assert resp.json()["downloads"] == 27135813


def test_hf_invalid_id():
    assert client.get("/hf/models/bad..id!").status_code in (404, 422)


def test_lint_personal_data_unapproved_is_critical():
    # Regression: the app's 'personal'/'sensitive' bands must not slip past.
    for band in ("personal", "sensitive", "confidential"):
        resp = client.post("/lint", json={
            "name": "Bot", "owner": "Team", "purpose": "support",
            "data_sensitivity": band, "approval": "proposed",
            "license": "mit", "version": "1.0", "deployment": "api",
            "review_due": "2999-01-01"})
        rules = {f["rule"]: f["severity"] for f in resp.json()["findings"]}
        assert rules.get("unapproved-sensitive-data") == "critical", band


def test_lint_retired_and_rejected_never_flag():
    for status in ("retired", "rejected"):
        resp = client.post("/lint", json={"name": "Old", "approval": status})
        assert resp.json()["findings"] == [], status


def test_lint_proprietary_and_unrecognised_licences():
    base = {"name": "X", "owner": "T", "purpose": "search", "approval": "approved",
            "approver": "Board", "version": "1", "deployment": "api",
            "review_due": "2999-01-01"}
    rules = {f["rule"] for f in client.post(
        "/lint", json={**base, "license": "proprietary"}).json()["findings"]}
    assert "licence-restrictive" in rules
    rules = {f["rule"] for f in client.post(
        "/lint", json={**base, "license": "some-custom-terms"}).json()["findings"]}
    assert "licence-unknown" in rules


def test_lint_unverified_approval_and_oversight_text():
    resp = client.post("/lint", json={
        "name": "Ranker", "owner": "People Ops", "purpose": "candidate screening",
        "data_sensitivity": "sensitive", "approval": "conditional",
        "approver": "CHRO", "approval_verified": False,
        "license": "cc-by-nc-4.0", "version": "1.4", "deployment": "api",
        "human_oversight": "Recruiter reviews every shortlist",
        "review_due": "2999-01-01"})
    rules = {f["rule"] for f in resp.json()["findings"]}
    assert "approval-unverified" in rules
    assert "high-risk-no-oversight" not in rules  # oversight text counts
    assert "licence-restrictive" in rules


def test_lint_rejects_bad_enums():
    assert client.post("/lint", json={
        "name": "X", "data_sensitivity": "top-secret"}).status_code == 422
    assert client.post("/lint", json={"name": ""}).status_code == 422


class FakeTagResp:
    status_code = 200

    def json(self):
        return {"id": "org/model", "downloads": 10, "likes": 1,
                "lastModified": "2025-01-01T00:00:00.000Z",
                "pipeline_tag": "text-generation", "gated": "manual",
                "tags": ["license:llama3.1"], "cardData": {}}


def test_hf_proxy_tag_licence_and_gated_manual():
    mock_client = AsyncMock()
    mock_client.get.return_value = FakeTagResp()
    mock_client.__aenter__.return_value = mock_client
    with patch("app.main.httpx.AsyncClient", return_value=mock_client):
        resp = client.get("/hf/models/org/model")
    assert resp.json()["license"] == "llama3.1"
    assert resp.json()["gated"] is True
    assert resp.json()["provider"] == "org"


def test_hf_proxy_upstream_failure_is_502():
    import httpx as _httpx
    mock_client = AsyncMock()
    mock_client.get.side_effect = _httpx.ConnectError("down")
    mock_client.__aenter__.return_value = mock_client
    with patch("app.main.httpx.AsyncClient", return_value=mock_client):
        assert client.get("/hf/models/org/model").status_code == 502
