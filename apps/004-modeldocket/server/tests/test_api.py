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
    assert "licence-proprietary" in rules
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
    assert "licence-non-commercial" in rules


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


def test_licence_classes_copyleft_is_not_noncommercial():
    from app.main import licence_class
    for lic in ("gpl-3.0", "agpl-3.0", "lgpl-2.1", "mpl-2.0", "cc-by-sa-4.0"):
        assert licence_class(lic) == "copyleft", lic
    for lic in ("cc-by-nc-4.0", "cc-by-nc-sa-4.0",
                "flux-1-dev-non-commercial-license"):
        assert licence_class(lic) == "non-commercial", lic
    for lic in ("proprietary", "llama3.1", "gemma"):
        assert licence_class(lic) == "proprietary", lic
    assert licence_class("apache-2.0") == "permissive"
    assert licence_class("openrail++") == "restrictive"
    assert licence_class("") == "unknown"
    assert licence_class("some-custom-terms") == "unknown"


def test_lint_copyleft_and_deprecation():
    from datetime import date, timedelta
    base = {"name": "X", "owner": "T", "purpose": "search",
            "approval": "approved", "approver": "Board", "version": "1",
            "deployment": "api", "review_due": "2999-01-01"}
    findings = client.post("/lint", json={
        **base, "license": "gpl-3.0",
        "deprecation_date": str(date.today() + timedelta(days=30)),
    }).json()["findings"]
    rules = {f["rule"]: f["message"] for f in findings}
    assert "licence-copyleft" in rules
    assert "commercial use is generally allowed" in rules["licence-copyleft"]
    assert "licence-non-commercial" not in rules
    assert "deprecation-soon" in rules
    past = client.post("/lint", json={
        **base, "license": "mit",
        "deprecation_date": str(date.today() - timedelta(days=5)),
    }).json()["findings"]
    assert "deprecation-passed" in {f["rule"] for f in past}


class FakeOpenRouterResp:
    status_code = 200

    def json(self):
        return {"data": [
            {"id": "openai/gpt-4o", "name": "OpenAI: GPT-4o",
             "context_length": 128000,
             "pricing": {"prompt": "0.0000025", "completion": "0.00001"},
             "expiration_date": None},
            {"id": "vendor/old", "name": "Old",
             "pricing": {"prompt": "0", "completion": "junk"},
             "expiration_date": "2027-03-01T00:00:00Z"},
            {"id": "no-slash"}, None]}


def test_openrouter_proxy_pricing_and_unknowns():
    mock_client = AsyncMock()
    mock_client.get.return_value = FakeOpenRouterResp()
    mock_client.__aenter__.return_value = mock_client
    with patch("app.main.httpx.AsyncClient", return_value=mock_client):
        resp = client.get("/openrouter/models")
    body = resp.json()
    assert resp.status_code == 200 and body["count"] == 2
    assert body["source"] == "OpenRouter" and body["checked_at"]
    gpt = body["models"][0]
    assert gpt["price_prompt_per_1m"] == 2.5
    assert gpt["price_completion_per_1m"] == 10.0
    assert gpt["licence_class"] == "unknown"  # never invented as a pass
    old = body["models"][1]
    assert old["price_prompt_per_1m"] == 0.0
    assert old["price_completion_per_1m"] is None  # junk = unknown, not 0
    assert old["expiration_date"] == "2027-03-01"


def test_openrouter_failure_is_502_unknown():
    import httpx as _httpx
    mock_client = AsyncMock()
    mock_client.get.side_effect = _httpx.ConnectError("down")
    mock_client.__aenter__.return_value = mock_client
    with patch("app.main.httpx.AsyncClient", return_value=mock_client):
        assert client.get("/openrouter/models").status_code == 502


def test_recheck_diff_and_hostile_helpers():
    from app.main import redact_secrets, safe_url
    resp = client.post("/recheck-diff", json={
        "stored": {"name": "M", "license": "mit", "gated": False,
                   "price_prompt_per_1m": 2.5},
        "snapshot": {"license": "gpl-3.0", "gated": True,
                     "price_prompt_per_1m": 3.0, "likes": None},
        "source": "Hugging Face"})
    body = resp.json()
    assert body["changed"] is True
    joined = " ".join(body["diff"])
    assert "licence: mit" in joined and "gated: no" in joined
    assert "likes" not in joined  # unknown claims nothing
    assert safe_url("javascript:alert(1)") == ""
    assert safe_url("https://example.com/x") == "https://example.com/x"
    assert "sk-or-v1-" not in redact_secrets("k sk-or-v1-abcdefgh12345678")
    assert redact_secrets("api_key=supersecret") == "api_key=[redacted]"
