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
            "high-risk-no-oversight", "licence-risk",
            "unpinned-version"} <= rules


def test_lint_clean_record():
    resp = client.post("/lint", json={
        "name": "Embedder", "owner": "Platform", "purpose": "search",
        "data_sensitivity": "internal", "approval": "approved",
        "license": "apache-2.0", "version": "v2.2", "human_oversight": True,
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
