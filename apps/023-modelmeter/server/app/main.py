"""ModelMeter API — mirrors the app core maths. Zero LLM calls, no keys.

Cached-token shapes (same as src/lib.ts, never undercount silently):
  subset     OpenAI-shaped: input_tokens includes cached_tokens.
  additional Anthropic-shaped: cache read/creation tokens are extra on top of
             input_tokens; creation prices at cache-write rate, else input rate.
Unknown model => cost None, never $0. Re-import dedupes by stable content
identity (multiset). Projection uses known-model rows only, recent 30-day
pace, and refuses to project stale data onto the current month.
"""
import json
import re
from datetime import date, timedelta
from typing import Any, Optional

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

from .db import conn, init

app = FastAPI(title="ModelMeter API", version="0.2.0")
OPENROUTER_URL = "https://openrouter.ai/api/v1/models"
PRICES = [
    ("gpt-5.4-mini", "OpenAI", .75, 4.5, .075, "2026-12-05"),
    ("claude-sonnet-5.6", "Anthropic", 2, 10, .1, "2026-12-28"),
    ("claude-haiku-5.5", "Anthropic", .1, .5, .01, "2026-12-28"),
    ("gemini-3.8-flash", "Google", 1.5, 7.5, .15, "2027-01-01"),
    ("gemini-3.5-flash-lite", "Google", .3, 2.5, .03, "2026-12-31"),
    ("gemini-2.5-flash-lite", "Google", .1, .4, .01, "2026-12-31"),
]
# Date-aware shipped price history: (model, until_inclusive, input, output, cached).
# Gemini 3.8 Flash promo ran through 2026-12-31; from 2027-01-01 the rate doubled.
PRICE_HISTORY = [("gemini-3.8-flash", "2026-12-31", .75, 3.75, .075)]


class Usage(BaseModel):
    id: str
    date: str
    model: str
    feature: str = "untagged"
    input_tokens: int = Field(ge=0)
    output_tokens: int = Field(ge=0)
    cached_tokens: int = Field(default=0, ge=0)
    cache_creation_tokens: int = Field(default=0, ge=0)
    cached_mode: str = "subset"  # subset | additional
    calls: int = Field(default=1, ge=0)
    sample: bool = False


class ImportBatch(BaseModel):
    rows: list[Usage]


class Estimate(BaseModel):
    calls: int = Field(ge=0)
    input_per_call: int = Field(ge=0)
    output_per_call: int = Field(ge=0)
    model: str
    cached_pct: float = Field(default=0, ge=0, le=100)


def norm(s: str) -> str:
    return re.sub(r"[\s_]+", "-", str(s).strip().lower())


def row_key(u: dict) -> str:
    """Stable content identity for dedupe (mirrors rowKey in src/lib.ts)."""
    return "|".join(str(x) for x in [
        u["date"], norm(u["model"]), norm(u.get("feature") or "untagged"),
        u.get("calls", 1), u["input_tokens"], u.get("cached_tokens", 0),
        u.get("cache_creation_tokens", 0), u["output_tokens"],
        u.get("cached_mode") or "subset",
    ])


def price_map():
    init()
    with conn() as c:
        rows = c.execute("SELECT * FROM prices").fetchall()
    m = {}
    for r in rows:
        d = {**dict(r), "custom": True}
        if d.get("prior_json"):
            try:
                d["prior"] = json.loads(d["prior_json"])
            except (ValueError, TypeError):
                pass
        m[d["model"].lower()] = d
    for model, prov, i, o, cached, asof in PRICES:
        m.setdefault(model, {"model": model, "provider": prov, "input_per_m": i,
                             "output_per_m": o, "cached_per_m": cached,
                             "cache_write_per_m": None, "as_of": asof})
    return m


def calc(model, inp, out, cached, pm, date_=None, cached_mode="subset", cache_creation=0):
    p = pm.get(model.strip().lower())
    if not p:
        return None  # unknown stays unknown, never $0
    i, o, cp, wp = p["input_per_m"], p["output_per_m"], p.get("cached_per_m"), p.get("cache_write_per_m")
    prior = p.get("prior")
    if date_ and prior and date_ <= prior.get("until", ""):
        i, o = prior["input"], prior["output"]
        cp, wp = prior.get("cached", cp), prior.get("cacheWrite", wp)
    elif date_ and not p.get("custom"):
        # A user-stored DB price overrides shipped history; shipped defaults are date-aware.
        for mname, until, hi, ho, hc in PRICE_HISTORY:
            if mname == model.strip().lower() and date_ <= until:
                i, o, cp = hi, ho, hc
    if cached_mode == "additional":
        fresh, cached_amt = inp, cached
    else:
        cached_amt = min(cached, inp)
        fresh = inp - cached_amt
    return (fresh * i + cached_amt * (cp if cp is not None else i)
            + cache_creation * (wp if wp is not None else i) + out * o) / 1e6


def summarize_rows(rows, pm, today=None):
    """Mirror of summarize() in src/lib.ts."""
    today = today or date.today()
    real = [r for r in rows if not r.get("sample")]
    eff = real if real else rows
    sample_only = bool(rows) and not real
    known, unknown = [], []
    for r in eff:
        v = calc(r["model"], r["input_tokens"], r["output_tokens"], r.get("cached_tokens", 0),
                 pm, r["date"], r.get("cached_mode") or "subset", r.get("cache_creation_tokens", 0))
        (known if v is not None else unknown).append({**r, "cost": v})
    total = sum(r["cost"] for r in known)
    by = {}
    for r in known:
        by[r["model"]] = by.get(r["model"], 0) + r["cost"]
    dates = sorted({r["date"] for r in known})
    first = dates[0] if dates else None
    last = dates[-1] if dates else None
    span = (date.fromisoformat(last) - date.fromisoformat(first)).days + 1 if first else 0
    window_days = min(span, 30)
    daily = 0.0
    if last and window_days:
        start = (date.fromisoformat(last) - timedelta(days=window_days - 1)).isoformat()
        daily = sum(r["cost"] for r in known if r["date"] >= start) / window_days
    age = (today - date.fromisoformat(last)).days if last else None
    stale = age is not None and age > 7
    future = age is not None and age < 0
    dim = (date(today.year + (today.month == 12), today.month % 12 + 1, 1) - timedelta(days=1)).day
    month_prefix = today.isoformat()[:7]
    mtd = sum(r["cost"] for r in known if r["date"].startswith(month_prefix))
    projected, basis = None, "No priced data yet — nothing to project."
    if last and daily > 0 and not future:
        if last.startswith(month_prefix):
            remaining = dim - int(last[8:10])
            projected = mtd + daily * remaining
            basis = f"Month-to-date + {daily:.4f}/day recent pace x {remaining} remaining day(s) after last data ({last})."
        elif not stale:
            projected = mtd + daily * (dim - today.day + 1)
            basis = f"No data this month yet; recent pace applied to the rest of this month (last data {last})."
        else:
            basis = f"Stale data: last priced row is {last} ({age} days ago) — not projected onto this month."
    elif future:
        basis = f"Last priced row is future-dated ({last}) — no projection."
    elif last:
        basis = "Priced rows total $0 at current rates — no pace to project."
    return {
        "total_usd": round(total, 6), "by_model": {k: round(v, 6) for k, v in by.items()},
        "unknown_models": sorted({r["model"] for r in unknown}),
        "unknown_rows": len(unknown), "rows": len(eff), "sample_only": sample_only,
        "span_days": span, "first_date": first, "last_date": last,
        "window_days": window_days, "daily_usd": round(daily, 6),
        "projected_month_usd": round(projected, 6) if projected is not None else None,
        "pace_equivalent_month_usd": round(daily * dim, 6),
        "projection_basis": basis, "data_age_days": age, "stale_data": stale,
        "future_data": future, "current_month_usd": round(mtd, 6),
    }


def parse_openrouter(payload, checked_at):
    """Per-token strings -> per-1M. Variable/invalid skipped; real '0' stays $0."""
    data = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(data, list):
        return []
    out = []
    for m in data:
        if not isinstance(m, dict) or not isinstance(m.get("id"), str) or not m["id"].strip():
            continue
        modalities = (m.get("architecture") or {}).get("output_modalities")
        if isinstance(modalities, list) and modalities and "text" not in modalities:
            continue
        pr = m.get("pricing")
        if not isinstance(pr, dict):
            continue

        def per_m(v):
            try:
                n = float(v)
            except (TypeError, ValueError):
                return None
            return n * 1e6 if n >= 0 else None

        i, o = per_m(pr.get("prompt")), per_m(pr.get("completion"))
        if i is None or o is None:
            continue
        provider = m["id"].split("/")[0] if "/" in m["id"] else "OpenRouter"
        out.append({
            "model": m["id"].strip(), "provider": provider[:1].upper() + provider[1:],
            "input_per_m": i, "output_per_m": o,
            "cached_per_m": per_m(pr.get("input_cache_read")),
            "cache_write_per_m": per_m(pr.get("input_cache_write")),
            "as_of": checked_at[:10], "source": OPENROUTER_URL,
            "note": f"OpenRouter list price, checked {checked_at}",
        })
    return out


def _suffix(model):
    return norm(model.split("/")[-1].split(":")[0])


def apply_openrouter(current, fetched):
    """Update matched (exact id, else suffix), add new, keep unmatched + prior."""
    prices = [dict(p) for p in current]
    by_exact = {norm(p["model"]): i for i, p in enumerate(prices)}
    by_suffix = {}
    for i, p in enumerate(prices):
        by_suffix.setdefault(_suffix(p["model"]), i)
    updated_idx, updated, added = set(), 0, 0
    for f in sorted(fetched, key=lambda x: ":" in x["model"]):
        idx = by_exact.get(norm(f["model"]))
        if idx is None:
            cand = by_suffix.get(_suffix(f["model"]))
            idx = cand if cand not in updated_idx else None
        if idx is not None and idx not in updated_idx:
            old = prices[idx]
            merged = {**f, "model": old["model"], "provider": old.get("provider") or f["provider"]}
            if old.get("prior"):
                merged["prior"] = old["prior"]
            prices[idx] = merged
            updated_idx.add(idx)
            updated += 1
        elif idx is None:
            by_exact[norm(f["model"])] = len(prices)
            prices.append(dict(f))
            added += 1
    return prices, updated, added, len(current) - updated


def _validate_usage(u: Usage):
    try:
        date.fromisoformat(u.date[:10])
    except ValueError:
        raise HTTPException(422, "date must be a real YYYY-MM-DD date")
    if u.cached_mode not in ("subset", "additional"):
        raise HTTPException(422, "cached_mode must be subset or additional")
    if u.cached_mode == "subset" and u.cached_tokens > u.input_tokens:
        raise HTTPException(422, "cached_tokens exceeds input_tokens in subset mode — "
                                 "use additional (Anthropic shape) or fix the numbers; never undercounted")


def _insert(c, u: dict):
    c.execute(
        "INSERT OR REPLACE INTO usage_rows"
        "(id,date,model,feature,input_tokens,output_tokens,cached_tokens,calls,"
        "cached_mode,cache_creation_tokens,sample,row_key) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
        (u["id"], u["date"], u["model"], u.get("feature") or "untagged", u["input_tokens"],
         u["output_tokens"], u.get("cached_tokens", 0), u.get("calls", 1),
         u.get("cached_mode") or "subset", u.get("cache_creation_tokens", 0),
         1 if u.get("sample") else 0, row_key(u)))


def _all_rows(c):
    return [dict(r) for r in c.execute("SELECT * FROM usage_rows ORDER BY date").fetchall()]


def _get_setting(c, key, default=None):
    row = c.execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
    if not row:
        return default
    try:
        return json.loads(row["value"])
    except (ValueError, TypeError):
        return default


def _set_setting(c, key, value):
    c.execute("INSERT OR REPLACE INTO settings(key,value) VALUES (?,?)", (key, json.dumps(value)))


@app.get("/health")
def health():
    return {"ok": True, "service": "modelmeter", "version": "0.2.0", "llm_calls": 0}


@app.get("/prices")
def prices():
    return {"prices": list(price_map().values()),
            "note": "dated, editable; stale is flagged in app, never shown as current"}


@app.post("/prices/openrouter")
def prices_openrouter(payload: dict[str, Any]):
    """Apply an OpenRouter /models payload the client fetched (no key; the
    server makes no network/LLM calls). Prior date-aware rates kept."""
    checked_at = str(payload.get("checked_at") or date.today().isoformat())
    fetched = parse_openrouter(payload.get("payload", payload), checked_at)
    if not fetched:
        raise HTTPException(422, "no usable OpenRouter prices in payload — dated table unchanged")
    current = list(price_map().values())
    for p in current:  # shipped Gemini prior lives in PRICE_HISTORY; keep it explicit
        if p["model"] == "gemini-3.8-flash" and not p.get("prior"):
            p["prior"] = {"until": "2026-12-31", "input": .75, "output": 3.75, "cached": .075}
    merged, updated, added, kept = apply_openrouter(current, fetched)
    init()
    with conn() as c:
        for p in merged:
            c.execute(
                "INSERT OR REPLACE INTO prices"
                "(model,provider,input_per_m,output_per_m,cached_per_m,as_of,source,"
                "cache_write_per_m,note,prior_json) VALUES (?,?,?,?,?,?,?,?,?,?)",
                (p["model"], p.get("provider"), p["input_per_m"], p["output_per_m"],
                 p.get("cached_per_m"), p["as_of"], p.get("source"),
                 p.get("cache_write_per_m"), p.get("note"),
                 json.dumps(p["prior"]) if p.get("prior") else None))
        _set_setting(c, "price_provenance",
                     {"source": OPENROUTER_URL, "checkedAt": checked_at, "count": len(fetched)})
    return {"updated": updated, "added": added, "kept": kept,
            "source": OPENROUTER_URL, "checked_at": checked_at}


@app.post("/usage", status_code=201)
def add(u: Usage):
    _validate_usage(u)
    init()
    d = u.model_dump()
    with conn() as c:
        existing = c.execute("SELECT id FROM usage_rows WHERE row_key=?", (row_key(d),)).fetchone()
        if existing and not d["sample"]:
            return {"stored": existing["id"], "duplicate": True,
                    "cost_usd": calc(u.model, u.input_tokens, u.output_tokens, u.cached_tokens,
                                     price_map(), u.date, u.cached_mode, u.cache_creation_tokens)}
        if not d["sample"]:
            c.execute("DELETE FROM usage_rows WHERE sample=1")  # first real row purges sample
        _insert(c, d)
    return {"stored": u.id, "duplicate": False,
            "cost_usd": calc(u.model, u.input_tokens, u.output_tokens, u.cached_tokens,
                             price_map(), u.date, u.cached_mode, u.cache_creation_tokens)}


@app.post("/import")
def import_rows(batch: ImportBatch):
    for u in batch.rows:
        _validate_usage(u)
    init()
    added = duplicates = 0
    with conn() as c:
        if any(not u.sample for u in batch.rows):
            c.execute("DELETE FROM usage_rows WHERE sample=1")
        existing = _all_rows(c)
        counts = {}
        for r in existing:
            k = r.get("row_key") or row_key(r)
            counts[k] = counts.get(k, 0) + 1
        used_ids = {r["id"] for r in existing}
        for u in batch.rows:
            d = u.model_dump()
            k = row_key(d)
            if counts.get(k, 0) > 0 and not d["sample"]:
                counts[k] -= 1
                duplicates += 1
                continue
            uid, n = d["id"], 2
            while uid in used_ids:
                uid = f"{d['id']}-{n}"
                n += 1
            used_ids.add(uid)
            _insert(c, {**d, "id": uid})
            added += 1
    return {"added": added, "duplicates_skipped": duplicates}


@app.put("/usage/{row_id}")
def edit(row_id: str, u: Usage):
    _validate_usage(u)
    init()
    with conn() as c:
        if not c.execute("SELECT id FROM usage_rows WHERE id=?", (row_id,)).fetchone():
            raise HTTPException(404, "row not found")
        c.execute("DELETE FROM usage_rows WHERE sample=1 AND id<>?", (row_id,))
        _insert(c, {**u.model_dump(), "id": row_id, "sample": False})
    return {"stored": row_id, "cost_usd": calc(u.model, u.input_tokens, u.output_tokens,
            u.cached_tokens, price_map(), u.date, u.cached_mode, u.cache_creation_tokens)}


@app.delete("/usage/{row_id}")
def delete(row_id: str):
    init()
    with conn() as c:
        cur = c.execute("DELETE FROM usage_rows WHERE id=?", (row_id,))
        if not cur.rowcount:
            raise HTTPException(404, "row not found")
    return {"deleted": row_id}


@app.get("/summary")
def summary(today: Optional[str] = None):
    init()
    parsed = None
    if today:
        try:
            parsed = date.fromisoformat(today)
        except ValueError:
            raise HTTPException(422, "today must be YYYY-MM-DD")
    with conn() as c:
        rows = _all_rows(c)
    return summarize_rows(rows, price_map(), parsed)


@app.post("/estimate")
def estimate(e: Estimate):
    inp = e.calls * e.input_per_call
    out = e.calls * e.output_per_call
    cached = int(inp * e.cached_pct / 100)
    v = calc(e.model, inp, out, cached, price_map())
    if v is None:
        raise HTTPException(404, "unknown model price — add a dated price first, cost is not guessed")
    return {"calls": e.calls, "input_tokens": inp, "output_tokens": out,
            "cached_tokens": cached, "cost_usd": round(v, 6)}


# Backup: built field-by-field so stray fields (keys) can never leak.
def _clean_row(r):
    return {"id": r["id"], "date": r["date"], "model": r["model"], "feature": r["feature"],
            "calls": r["calls"], "inputTokens": r["input_tokens"],
            "outputTokens": r["output_tokens"], "cachedTokens": r.get("cached_tokens", 0),
            "cacheCreationTokens": r.get("cache_creation_tokens", 0),
            "cachedMode": r.get("cached_mode") or "subset",
            **({"sample": True} if r.get("sample") else {})}


def _clean_price(p):
    out = {"model": p["model"], "provider": p.get("provider") or "Custom",
           "input": p["input_per_m"], "output": p["output_per_m"], "asOf": p["as_of"],
           "source": p["source"] if str(p.get("source") or "").startswith("http") else "#"}
    if p.get("cached_per_m") is not None:
        out["cached"] = p["cached_per_m"]
    if p.get("cache_write_per_m") is not None:
        out["cacheWrite"] = p["cache_write_per_m"]
    if p.get("note"):
        out["note"] = p["note"]
    prior = p.get("prior")
    if not prior and p["model"] == "gemini-3.8-flash" and not p.get("custom"):
        prior = {"until": "2026-12-31", "input": .75, "output": 3.75, "cached": .075}
    if prior:
        out["prior"] = prior
    return out


@app.get("/backup")
def backup():
    init()
    with conn() as c:
        rows = _all_rows(c)
        budget = _get_setting(c, "budget", 100)
        settings = _get_setting(c, "settings", {"cachedMode": "auto", "priceProvenance": None})
    return {"app": "modelmeter", "backupVersion": 2, "appVersion": "0.2.0",
            "rows": [_clean_row(r) for r in rows],
            "prices": [_clean_price(p) for p in price_map().values()],
            "budget": budget, "settings": settings}


@app.post("/backup/restore")
def restore(payload: dict[str, Any]):
    rows_in = payload.get("rows")
    if not isinstance(rows_in, list):
        raise HTTPException(422, "not a ModelMeter backup (needs a rows array) — nothing changed")
    rows, errors = [], []
    for i, o in enumerate(rows_in):
        if not isinstance(o, dict):
            errors.append(f"row {i} skipped")
            continue
        try:
            u = Usage(
                id=str(o.get("id") or f"imp-{i}"), date=str(o.get("date", ""))[:10],
                model=str(o.get("model", "")).strip(), feature=str(o.get("feature") or "untagged"),
                input_tokens=int(o.get("inputTokens", o.get("input_tokens", -1))),
                output_tokens=int(o.get("outputTokens", o.get("output_tokens", -1))),
                cached_tokens=int(o.get("cachedTokens", o.get("cached_tokens", 0))),
                cache_creation_tokens=int(o.get("cacheCreationTokens", o.get("cache_creation_tokens", 0))),
                cached_mode=o.get("cachedMode") or o.get("cached_mode") or "subset",
                calls=int(o.get("calls", 1)), sample=o.get("sample") is True)
            _validate_usage(u)
            if not u.model:
                raise HTTPException(422, "model required")
            rows.append(u.model_dump())
        except (ValueError, TypeError, HTTPException):
            errors.append(f"row {i} skipped (invalid)")
    prices_in = payload.get("prices") if isinstance(payload.get("prices"), list) else []
    price_rows = []
    for o in prices_in:
        if not isinstance(o, dict):
            continue
        try:
            model = str(o.get("model", "")).strip()
            i_, o_ = float(o["input"]), float(o["output"])
            as_of = str(o.get("asOf", ""))[:10]
            date.fromisoformat(as_of)
            if not model or i_ < 0 or o_ < 0:
                continue
            cached = float(o["cached"]) if o.get("cached") is not None else None
            write = float(o["cacheWrite"]) if o.get("cacheWrite") is not None else None
            if (cached is not None and cached < 0) or (write is not None and write < 0):
                continue
            prior = o.get("prior") if isinstance(o.get("prior"), dict) else None
            if prior:
                date.fromisoformat(str(prior.get("until", ""))[:10])
                float(prior["input"]); float(prior["output"])
            source = o.get("source") if str(o.get("source") or "").startswith("http") else "#"
            price_rows.append((model, str(o.get("provider") or "Custom"), i_, o_, cached,
                               as_of, source, write,
                               o.get("note") if isinstance(o.get("note"), str) else None,
                               json.dumps(prior) if prior else None))
        except (ValueError, TypeError, KeyError):
            errors.append("a price was skipped (invalid)")
    budget = payload.get("budget", 100)
    if not isinstance(budget, (int, float)) or isinstance(budget, bool) or budget < 0:
        budget = 100
        errors.append("budget invalid — reset to 100")
    s = payload.get("settings") if isinstance(payload.get("settings"), dict) else {}
    prov = s.get("priceProvenance")
    settings = {
        "cachedMode": s.get("cachedMode") if s.get("cachedMode") in ("auto", "subset", "additional") else "auto",
        "priceProvenance": prov if isinstance(prov, dict)
        and isinstance(prov.get("source"), str) and isinstance(prov.get("checkedAt"), str) else None,
    }
    init()
    with conn() as c:
        c.execute("DELETE FROM usage_rows")
        seen = set()
        for d in rows:
            uid, n = d["id"], 2
            while uid in seen:
                uid = f"{d['id']}-{n}"
                n += 1
            seen.add(uid)
            _insert(c, {**d, "id": uid})
        if price_rows:
            c.execute("DELETE FROM prices")
            for pr in price_rows:
                c.execute("INSERT OR REPLACE INTO prices"
                          "(model,provider,input_per_m,output_per_m,cached_per_m,as_of,source,"
                          "cache_write_per_m,note,prior_json) VALUES (?,?,?,?,?,?,?,?,?,?)", pr)
        _set_setting(c, "budget", budget)
        _set_setting(c, "settings", settings)
    return {"restored_rows": len(rows), "restored_prices": len(price_rows),
            "budget": budget, "settings": settings, "errors": errors}
