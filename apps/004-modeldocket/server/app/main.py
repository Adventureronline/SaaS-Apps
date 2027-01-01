"""ModelDocket companion API (Python + FastAPI).

Optional stack layer beside the downloadable register — the app itself is
local-first and does not call this service. It mirrors the app's rules so a
team can lint a register or proxy Hugging Face metadata from their own host:

- GET  /health                     liveness
- GET  /hf/models/{model_id}       Hugging Face public-metadata proxy
                                   (no key/token; gated/missing = honest
                                   401/403/404, upstream failure = 502)
- GET  /openrouter/models          OpenRouter live catalogue + pricing
                                   (no key; failure = honest 502, pricing
                                   unknown is null, never 0)
- POST /lint                       governance lint over a model record,
                                   same rules/severities as the app
                                   (review prompts, not a compliance verdict)
- POST /recheck-diff               what changed between a stored card and
                                   a fresh live snapshot (licence/gated/
                                   downloads/pricing/EOL)

Run: uvicorn app.main:app --reload   (or: docker build -t modeldocket-api .)
"""
import os
import re
from datetime import datetime, timezone
from datetime import date
from typing import Literal, Union
from urllib.parse import quote

import httpx
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

HF_API = os.environ.get("HF_API_BASE", "https://huggingface.co/api/models").rstrip("/")
OPENROUTER_API = os.environ.get(
    "OPENROUTER_API_BASE", "https://openrouter.ai/api/v1").rstrip("/")
app = FastAPI(title="ModelDocket API", version="0.3.0")

MODEL_ID = re.compile(r"[A-Za-z0-9][\w.\-]*(/[A-Za-z0-9][\w.\-]*)?")


@app.get("/health")
def health():
    return {"status": "ok", "service": "modeldocket-api"}


def _licence(data: dict):
    card = data.get("cardData") or {}
    raw = card.get("license")
    if isinstance(raw, list):
        raw = ", ".join(str(x) for x in raw) or None
    # 'other' hides the real terms (e.g. FLUX.1-dev non-commercial).
    if (not raw or str(raw).lower() in ("other", "unknown")) and card.get("license_name"):
        return card["license_name"]
    if raw:
        return raw
    for tag in data.get("tags") or []:
        if isinstance(tag, str) and tag.startswith("license:"):
            return tag[len("license:"):]
    return None


@app.get("/hf/models/{model_id:path}")
async def hf_model(model_id: str):
    if not MODEL_ID.fullmatch(model_id) or ".." in model_id:
        raise HTTPException(422, "invalid model id (expected owner/model-name)")
    expand = "&".join(f"expand%5B%5D={f}" for f in (
        "downloads", "downloadsAllTime", "likes", "lastModified",
        "pipeline_tag", "library_name", "gated", "cardData", "tags"))
    url = (f"{HF_API}/" + "/".join(quote(seg, safe="") for seg in model_id.split("/"))
           + "?" + expand)
    try:
        async with httpx.AsyncClient(timeout=10) as client:
            resp = await client.get(url)
    except httpx.HTTPError:
        raise HTTPException(502, "could not reach Hugging Face")
    if resp.status_code in (401, 403, 404):
        raise HTTPException(resp.status_code,
                            "model gated, private, or not found on Hugging Face")
    if resp.status_code != 200:
        raise HTTPException(502, f"Hugging Face returned {resp.status_code}")
    try:
        data = resp.json()
    except ValueError:
        raise HTTPException(502, "Hugging Face returned invalid JSON")
    if not isinstance(data, dict) or not data.get("id"):
        raise HTTPException(502, "unexpected response from Hugging Face")
    return {
        "id": data["id"],
        "provider": data["id"].split("/")[0] if "/" in data["id"] else "",
        "license": _licence(data),
        "downloads": data.get("downloads"),  # trailing 30 days, per Hub API
        "downloads_all_time": data.get("downloadsAllTime"),
        "likes": data.get("likes"),
        "last_modified": data.get("lastModified"),
        "pipeline_tag": data.get("pipeline_tag"),
        "library": data.get("library_name"),
        "gated": data.get("gated") is True or data.get("gated") in ("manual", "auto"),
    }


class ModelRecord(BaseModel):
    """Field names/enums match the app's register (src/lib.ts)."""
    name: str = Field(min_length=1)
    provider: str = ""
    hf_id: str = ""
    owner: str | None = None
    purpose: str = ""
    # 'restricted' accepted as a legacy alias for the top sensitivity band.
    data_sensitivity: Literal["public", "internal", "confidential",
                              "personal", "sensitive", "restricted"] = "internal"
    autonomy: Literal["assistive", "supervised", "autonomous"] = "supervised"
    approval: Literal["proposed", "approved", "conditional",
                      "rejected", "retired"] = "proposed"
    approver: str = ""
    approval_verified: bool | None = None
    license: str | None = None
    version: str | None = None            # pinned version/revision
    human_oversight: Union[bool, str] = ""  # app stores a description
    deployment: Literal["api", "self-hosted", "embedded", "unknown"] = "unknown"
    review_due: date | None = None
    last_modified: date | None = None     # upstream last-modified, if known
    deprecation_date: date | None = None  # provider EOL/deprecation date
    gated: bool | None = None
    provider_model_id: str = ""           # OpenRouter model id
    price_prompt_per_1m: float | None = None      # USD/1M, None = unknown
    price_completion_per_1m: float | None = None
    check_diff: list[str] = []            # changes since last live check
    downloads: int | None = None
    downloads_all_time: int | None = None
    likes: int | None = None


HIGH_RISK = re.compile(
    r"\b(hiring|recruit\w*|candidate (screening|ranking|scoring)|cv screening|"
    r"resume screening|credit|loan|lending|insurance (underwriting|pricing|claims?)|"
    r"health\w*|medical|clinical|diagnos\w*|patient|triage|biometric\w*|"
    r"facial recognition|emotion recognition|surveillance|"
    r"benefits eligibility|law enforcement)\b", re.I)
# Licence classes are distinct: copyleft (GPL/MPL/CC-BY-SA) allows commercial
# use with share-alike obligations -- it is NOT non-commercial/proprietary.
NON_COMMERCIAL = re.compile(
    r"(^|[-_ /])(nc|noncommercial|non-commercial)([-_ /0-9.]|$)|research-only", re.I)
COPYLEFT = re.compile(
    r"(^|[-_ /])(a?gpl|lgpl|mpl|epl|eupl|cddl)([-_ /0-9.]|$)|cc-by-sa|share-?alike", re.I)
PROPRIETARY = re.compile(
    r"(^|[-_ /])(proprietary|llama|gemma|commercial)([-_ /0-9.]|$)", re.I)
RESTRICTIVE = re.compile(r"(^|[-_ /])(nd|no-derivatives|openrail)", re.I)
PERMISSIVE = re.compile(
    r"^(apache|mit|bsd|isc|cc0|cc-by($|-)|unlicense|zlib|python|postgresql|"
    r"ofl|artistic|boost|bsl)", re.I)
SECRET_PATTERNS = [
    (re.compile(r"\bsk-or-v1-[A-Za-z0-9_-]{8,}"), "[redacted]"),
    (re.compile(r"\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}"), "[redacted]"),
    (re.compile(r"\bhf_[A-Za-z0-9]{16,}"), "[redacted]"),
    (re.compile(r"\bgh[pousr]_[A-Za-z0-9]{16,}"), "[redacted]"),
    (re.compile(r"\bAKIA[0-9A-Z]{16}\b"), "[redacted]"),
    (re.compile(r"\bBearer\s+[A-Za-z0-9._-]{12,}", re.I), "Bearer [redacted]"),
    (re.compile(r"\b(api[_-]?key|access[_-]?token|secret|password)\s*[:=]\s*\S+", re.I),
     r"\1=[redacted]"),
]


def safe_url(url: str | None) -> str:
    """Only http(s) links survive -- javascript:/data: etc. are dropped."""
    u = (url or "").strip()
    return u if re.fullmatch(r"https?://[^\s\"'<>]+", u, re.I) else ""


def redact_secrets(text: str) -> str:
    out = text or ""
    for pattern, sub in SECRET_PATTERNS:
        out = pattern.sub(sub, out)
    return out
SENSITIVE = {"confidential", "personal", "sensitive", "restricted"}


def licence_class(licence: str | None) -> str:
    lic = (licence or "").strip().lower()
    if not lic or lic in ("unknown", "other", "none", "custom", "n/a"):
        return "unknown"
    if NON_COMMERCIAL.search(lic):
        return "non-commercial"
    if COPYLEFT.search(lic):
        return "copyleft"
    if PROPRIETARY.search(lic):
        return "proprietary"
    if RESTRICTIVE.search(lic):
        return "restrictive"
    if PERMISSIVE.search(lic):
        return "permissive"
    return "unknown"  # unrecognised names are never assumed permissive


@app.post("/lint")
def lint(record: ModelRecord):
    findings = []

    def add(rule, severity, message):
        findings.append({"rule": rule, "severity": severity, "message": message})

    if record.approval not in ("retired", "rejected"):
        approved = record.approval in ("approved", "conditional")
        if not (record.owner or "").strip():
            add("no-owner", "high", "No owner — nobody accountable for this model.")
        if not record.purpose.strip():
            add("no-purpose", "low", "Purpose / use case not recorded.")
        if not approved and record.data_sensitivity in SENSITIVE:
            add("unapproved-sensitive-data", "critical",
                f"{record.approval} model touching {record.data_sensitivity} "
                "data without approval.")
        if approved and not record.approver.strip():
            add("no-approver", "medium",
                "Marked approved but no approver recorded.")
        if approved and record.approval_verified is False:
            add("approval-unverified", "medium",
                "Approval came from an import and has not been verified.")
        today = date.today()
        if record.review_due is None:
            add("no-review-date", "medium", "No review date set.")
        elif record.review_due < today:
            add("review-overdue", "high",
                f"Review date passed {(today - record.review_due).days} day(s) ago.")
        elif (record.review_due - today).days <= 30:
            add("review-due-soon", "low",
                f"Review due in {(record.review_due - today).days} day(s).")
        lc = licence_class(record.license)
        if lc == "unknown":
            add("licence-unknown", "high",
                "Licence unknown or unrecognised — commercial use not "
                "verified; unknown never passes.")
        elif lc == "non-commercial":
            add("licence-non-commercial", "high",
                f'Non-commercial licence "{record.license}" — commercial '
                "use is not permitted under these terms.")
        elif lc == "copyleft":
            add("licence-copyleft", "medium",
                f'Copyleft licence "{record.license}" — commercial use is '
                "generally allowed, but share-alike obligations apply.")
        elif lc == "proprietary":
            add("licence-proprietary", "medium",
                f'Proprietary / provider terms "{record.license}" — check '
                "the provider's terms.")
        elif lc == "restrictive":
            add("licence-restrictive", "high",
                f'Restrictive licence "{record.license}" — check its use '
                "restrictions before relying on it.")
        if record.deprecation_date is not None:
            delta = (record.deprecation_date - today).days
            if delta < 0:
                add("deprecation-passed", "high",
                    f"Deprecation/EOL date passed {-delta} day(s) ago "
                    f"({record.deprecation_date}) — plan migration.")
            elif delta <= 90:
                add("deprecation-soon", "medium",
                    f"Deprecation/EOL in {delta} day(s) "
                    f"({record.deprecation_date}) — plan migration.")
        if record.check_diff:
            add("upstream-changed", "medium",
                "Upstream changed since last check: "
                + "; ".join(record.check_diff))
        oversight = record.human_oversight
        has_oversight = oversight if isinstance(oversight, bool) else bool(oversight.strip())
        if HIGH_RISK.search(record.purpose) and not has_oversight:
            add("high-risk-no-oversight", "critical",
                "High-risk use case with no documented human oversight.")
        if (record.version or "").strip().lower() in ("", "latest", "main", "master", "stable"):
            add("unpinned-version", "medium",
                'Version unpinned ("latest"/blank) — behaviour can change silently.')
        if record.last_modified and (today - record.last_modified).days > 730:
            add("stale-upstream", "low",
                f"Upstream last modified {(today - record.last_modified).days} "
                "days ago — check it is still maintained.")
        if record.deployment == "unknown":
            add("deployment-unknown", "low",
                "Deployment type unknown (API / self-hosted / embedded).")
    return {"model": record.name, "findings": findings,
            "note": "Review prompts, not a compliance verdict. "
                    "No findings means no configured rules triggered."}


def _per_1m(value) -> float | None:
    """OpenRouter prices are USD per token (strings); convert to per-1M.
    Junk/missing = None (unknown), never 0."""
    try:
        n = float(value)
    except (TypeError, ValueError):
        return None
    return round(n * 1_000_000, 6) if n >= 0 else None


def parse_openrouter_models(payload, checked_at: str) -> list[dict]:
    data = payload.get("data") if isinstance(payload, dict) else None
    out = []
    for d in data or []:
        if not isinstance(d, dict) or "/" not in str(d.get("id") or ""):
            continue
        pricing = d.get("pricing") or {}
        expiration = d.get("expiration_date")
        out.append({
            "id": d["id"], "name": d.get("name") or d["id"],
            "provider": d["id"].split("/")[0],
            "context_length": d.get("context_length"),
            "price_prompt_per_1m": _per_1m(pricing.get("prompt")),
            "price_completion_per_1m": _per_1m(pricing.get("completion")),
            "expiration_date": expiration[:10]
                if isinstance(expiration, str) and len(expiration) >= 10 else None,
            "hugging_face_id": d.get("hugging_face_id"),
            "source": "OpenRouter", "checked_at": checked_at,
            # OpenRouter publishes no licence: unknown, never a pass.
            "license": None, "licence_class": "unknown",
        })
    return out


@app.get("/openrouter/models")
async def openrouter_models(q: str = ""):
    try:
        async with httpx.AsyncClient(timeout=20) as client:
            resp = await client.get(f"{OPENROUTER_API}/models")
    except httpx.HTTPError:
        raise HTTPException(502, "could not reach OpenRouter — pricing unknown")
    if resp.status_code != 200:
        raise HTTPException(502, f"OpenRouter returned {resp.status_code} "
                                 "— pricing unknown, nothing invented")
    try:
        payload = resp.json()
    except ValueError:
        raise HTTPException(502, "OpenRouter returned invalid JSON")
    checked_at = datetime.now(timezone.utc).isoformat()
    models = parse_openrouter_models(payload, checked_at)
    if q:
        needle = q.lower()
        models = [m for m in models
                  if needle in f"{m['id']} {m['name']}".lower()]
    return {"source": "OpenRouter", "checked_at": checked_at,
            "count": len(models), "models": models[:100]}


class LiveSnapshot(BaseModel):
    license: str | None = None
    gated: bool | None = None
    downloads: int | None = None
    downloads_all_time: int | None = None
    likes: int | None = None
    price_prompt_per_1m: float | None = None
    price_completion_per_1m: float | None = None
    deprecation_date: date | None = None


class RecheckRequest(BaseModel):
    stored: ModelRecord
    snapshot: LiveSnapshot
    source: str = "upstream"


@app.post("/recheck-diff")
def recheck_diff(req: RecheckRequest):
    """Mirror of the app's diffLiveCheck: unknown new values claim nothing."""
    m, snap, diff = req.stored, req.snapshot, []

    def cmp(label, old, new):
        if new is None or new == "" or new == "unknown":
            return
        if str(old if old is not None else "") != str(new):
            diff.append(f"{label}: {old if old not in (None, '') else 'unknown'}"
                        f" → {new}")

    cmp("licence", m.license, snap.license)
    cmp("gated", None if m.gated is None else ("yes" if m.gated else "no"),
        None if snap.gated is None else ("yes" if snap.gated else "no"))
    cmp("downloads (30d)", m.downloads, snap.downloads)
    cmp("downloads (all time)", m.downloads_all_time, snap.downloads_all_time)
    cmp("likes", m.likes, snap.likes)
    cmp("prompt price $/1M", m.price_prompt_per_1m, snap.price_prompt_per_1m)
    cmp("completion price $/1M", m.price_completion_per_1m,
        snap.price_completion_per_1m)
    cmp("deprecation/EOL date", m.deprecation_date, snap.deprecation_date)
    return {"source": req.source, "changed": bool(diff), "diff": diff}
