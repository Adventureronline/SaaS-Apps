import os
from datetime import date

os.environ["SQLITE_PATH"] = "/tmp/modelmeter-test.db"
try:
    os.remove("/tmp/modelmeter-test.db")
except FileNotFoundError:
    pass
from fastapi.testclient import TestClient

from app.main import (app, apply_openrouter, calc, parse_openrouter, price_map,
                      row_key, summarize_rows)

c = TestClient(app)


def usage(**kw):
    base = {"id": "u1", "date": "2027-01-10", "model": "gemini-2.5-flash-lite",
            "feature": "chat", "input_tokens": 10_000_000, "output_tokens": 0,
            "cached_tokens": 0, "calls": 1}
    return {**base, **kw}


def reset(rows=()):
    r = c.post("/backup/restore", json={"rows": list(rows), "prices": [], "budget": 100,
                                        "settings": {"cachedMode": "auto", "priceProvenance": None}})
    assert r.status_code == 200, r.text
    # prices=[] leaves stored prices; restore shipped set explicitly when needed
    return r


def test_health_zero_llm():
    assert c.get("/health").json() == {"ok": True, "service": "modelmeter",
                                       "version": "0.2.0", "llm_calls": 0}


def test_estimate_hand_checked():
    r = c.post("/estimate", json={"calls": 1000, "input_per_call": 2000, "output_per_call": 500,
                                  "model": "gemini-3.5-flash-lite"})
    assert r.status_code == 200 and abs(r.json()["cost_usd"] - 1.85) < 1e-9


def test_unknown_model_404_not_guessed():
    assert c.post("/estimate", json={"calls": 1, "input_per_call": 1, "output_per_call": 1,
                                     "model": "no-such-model"}).status_code == 404
    assert calc("no-such-model", 10**6, 10**6, 0, price_map()) is None


def test_negative_rejected():
    assert c.post("/estimate", json={"calls": -1, "input_per_call": 1, "output_per_call": 1,
                                     "model": "gemini-3.5-flash-lite"}).status_code == 422


def test_date_aware_gemini_price():
    pm = price_map()
    dec = calc("gemini-3.8-flash", 10**6, 10**6, 0, pm, "2026-12-31")
    jan = calc("gemini-3.8-flash", 10**6, 10**6, 0, pm, "2027-01-01")
    assert abs(dec - 4.5) < 1e-9 and abs(jan - 9.0) < 1e-9 and abs(jan / dec - 2) < 1e-9
    assert abs(calc("gemini-3.8-flash", 10**6, 0, 10**6, pm, "2026-12-31") - .075) < 1e-9
    assert abs(calc("gemini-3.8-flash", 10**6, 0, 10**6, pm, "2027-01-01") - .15) < 1e-9
    r = c.post("/estimate", json={"calls": 1000, "input_per_call": 1000, "output_per_call": 1000,
                                  "model": "gemini-3.8-flash"})
    assert r.status_code == 200 and abs(r.json()["cost_usd"] - 9.0) < 1e-9


def test_cached_shapes_subset_vs_additional():
    pm = price_map()
    # subset: 2M in incl 1M cached -> 1M*2 + 1M*.1 = 2.1
    assert abs(calc("claude-sonnet-5.6", 2_000_000, 0, 1_000_000, pm) - 2.1) < 1e-9
    # additional (Anthropic): 1M fresh + 2M cache-read + 1M creation@input rate = 2+.2+2
    v = calc("claude-sonnet-5.6", 1_000_000, 0, 2_000_000, pm,
             cached_mode="additional", cache_creation=1_000_000)
    assert abs(v - 4.2) < 1e-9
    # subset cached>input rejected at the API, never silently clamped/undercounted
    r = c.post("/usage", json=usage(id="bad-cache", cached_tokens=20_000_000))
    assert r.status_code == 422


def test_dedupe_reimport_and_sample_purge():
    reset([{"id": "s1", "date": "2027-01-09", "model": "gpt-5.4-mini", "feature": "x (SAMPLE)",
            "inputTokens": 1_000_000, "outputTokens": 0, "cachedTokens": 0, "calls": 1,
            "sample": True}])
    batch = {"rows": [usage(id="a"), usage(id="b")]}  # identical content, legit count 2
    r1 = c.post("/import", json=batch).json()
    assert r1 == {"added": 2, "duplicates_skipped": 0}
    r2 = c.post("/import", json=batch).json()  # same file again: nothing double-counts
    assert r2 == {"added": 0, "duplicates_skipped": 2}
    s = c.get("/summary", params={"today": "2027-01-10"}).json()
    assert s["rows"] == 2 and abs(s["total_usd"] - 2.0) < 1e-9  # sample purged, $1 each
    # single re-post also dedupes
    assert c.post("/usage", json=usage(id="c")).json()["duplicate"] is True
    assert row_key({"date": "2027-01-10", "model": "M", "feature": "chat", "calls": 1,
                    "input_tokens": 1, "cached_tokens": 0, "cache_creation_tokens": 0,
                    "output_tokens": 0, "cached_mode": "subset"}).startswith("2027-01-10|m|chat|")


def test_edit_and_delete_row():
    reset()
    c.post("/usage", json=usage(id="e1"))
    r = c.put("/usage/e1", json=usage(id="e1", input_tokens=20_000_000))
    assert r.status_code == 200 and abs(r.json()["cost_usd"] - 2.0) < 1e-9
    assert c.delete("/usage/e1").status_code == 200
    assert c.delete("/usage/e1").status_code == 404
    assert c.put("/usage/nope", json=usage(id="nope")).status_code == 404


def test_projection_honesty_and_unknown_excluded():
    pm = price_map()
    known = [usage(id=f"k{i}", date=f"2027-01-{i:02d}") for i in range(1, 11)]  # $1/day
    s = summarize_rows(known, pm, date(2027, 1, 10))
    assert abs(s["daily_usd"] - 1) < 1e-9 and abs(s["projected_month_usd"] - 31) < 1e-9
    stale = summarize_rows([usage(date="2026-11-01"), usage(date="2026-11-02")], pm, date(2027, 1, 15))
    assert stale["projected_month_usd"] is None and stale["stale_data"] is True
    assert stale["data_age_days"] == 74 and "Stale" in stale["projection_basis"]
    with_unknown = known + [usage(id="x", date="2026-01-01", model="no-such-model")]
    s2 = summarize_rows(with_unknown, pm, date(2027, 1, 10))
    assert s2["daily_usd"] == s["daily_usd"] and s2["span_days"] == 10
    assert s2["unknown_models"] == ["no-such-model"]


def test_openrouter_parse_apply_and_failure():
    payload = {"data": [
        {"id": "google/gemini-3.8-flash",
         "pricing": {"prompt": "0.0000015", "completion": "0.0000075",
                     "input_cache_read": "0.00000015"}},
        {"id": "some/free-model:free", "pricing": {"prompt": "0", "completion": "0"}},
        {"id": "openrouter/auto", "pricing": {"prompt": "-1", "completion": "-1"}},
        {"id": "bad/no-price", "pricing": {"prompt": "abc", "completion": "0.1"}},
    ]}
    fetched = parse_openrouter(payload, "2027-01-02T00:00:00Z")
    assert [p["model"] for p in fetched] == ["google/gemini-3.8-flash", "some/free-model:free"]
    assert abs(fetched[0]["input_per_m"] - 1.5) < 1e-9 and fetched[1]["input_per_m"] == 0
    assert parse_openrouter({"nope": 1}, "2027-01-02") == []
    current = list(price_map().values())
    for p in current:
        if p["model"] == "gemini-3.8-flash":
            p["prior"] = {"until": "2026-12-31", "input": .75, "output": 3.75, "cached": .075}
    merged, updated, added, kept = apply_openrouter(current, fetched)
    assert (updated, added) == (1, 1) and kept == len(current) - 1
    gem = next(p for p in merged if p["model"] == "gemini-3.8-flash")
    assert gem["prior"]["until"] == "2026-12-31"  # promo history preserved
    # endpoint: junk payload rejected, dated table unchanged
    assert c.post("/prices/openrouter", json={"payload": {"data": "x"}}).status_code == 422
    r = c.post("/prices/openrouter", json={"payload": payload, "checked_at": "2027-01-02T00:00:00Z"})
    assert r.status_code == 200 and r.json()["source"] == "https://openrouter.ai/api/v1/models"
    # Dec usage still promo after live refresh; unknown still unknown
    pm = price_map()
    assert abs(calc("gemini-3.8-flash", 10**6, 10**6, 0, pm, "2026-12-31") - 4.5) < 1e-9
    assert calc("no-such-model", 10**6, 10**6, 0, pm) is None


def test_backup_round_trip_incl_prices_budget_settings():
    reset()
    c.post("/usage", json=usage(id="b1", model="gemini-3.8-flash", date="2026-12-31",
                                input_tokens=1_000_000, output_tokens=1_000_000))
    backup = c.get("/backup").json()
    assert backup["appVersion"] == "0.2.0" and backup["rows"] and backup["prices"]
    gem = next(p for p in backup["prices"] if p["model"] == "gemini-3.8-flash")
    assert gem["prior"]["until"] == "2026-12-31"
    backup["budget"] = 250
    backup["settings"] = {"cachedMode": "additional",
                          "priceProvenance": {"source": "https://openrouter.ai/api/v1/models",
                                              "checkedAt": "2027-01-02T00:00:00Z", "count": 2}}
    backup["rows"][0]["apiKey"] = "sk-secret"  # hostile extra field must not survive
    r = c.post("/backup/restore", json=backup)
    assert r.status_code == 200 and r.json()["budget"] == 250
    again = c.get("/backup").json()
    assert again["budget"] == 250 and again["settings"] == backup["settings"]
    assert again["rows"] == [{k: v for k, v in backup["rows"][0].items() if k != "apiKey"}]
    assert "sk-secret" not in str(again)
    assert c.post("/backup/restore", json={"rows": "nope"}).status_code == 422
