"""ModelDocket companion API (Python + FastAPI).

Optional stack layer beside the downloadable register — the app itself is
local-first and does not call this service. It mirrors the app's rules so a
team can lint a register or proxy Hugging Face metadata from their own host:

- GET  /health                     liveness
- GET  /hf/models/{model_id}       Hugging Face public-metadata proxy
                                   (no key/token; gated/missing = honest
                                   401/403/404, upstream failure = 502)
- POST /lint                       governance lint over a model record,
                                   same rules/severities as the app
                                   (review prompts, not a compliance verdict)

Run: uvicorn app.main:app --reload   (or: docker build -t modeldocket-api .)
"""
import os
import re
from datetime import date
from typing import Literal, Union
from urllib.parse import quote

import httpx
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

HF_API = os.environ.get("HF_API_BASE", "https://huggingface.co/api/models").rstrip("/")
app = FastAPI(title="ModelDocket API", version="0.1.0")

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


HIGH_RISK = re.compile(
    r"\b(hiring|recruit\w*|candidate (screening|ranking|scoring)|cv screening|"
    r"resume screening|credit|loan|lending|insurance (underwriting|pricing|claims?)|"
    r"health\w*|medical|clinical|diagnos\w*|patient|triage|biometric\w*|"
    r"facial recognition|emotion recognition|surveillance|"
    r"benefits eligibility|law enforcement)\b", re.I)
RESTRICTIVE = re.compile(
    r"(^|[-_ /])(nc|noncommercial|non-commercial|nd|no-derivatives|research-only|"
    r"gpl|agpl|lgpl|mpl|cc-by-nc|cc-by-nd|cc-by-sa|openrail|proprietary|"
    r"commercial|llama|gemma)", re.I)
PERMISSIVE = re.compile(
    r"^(apache|mit|bsd|isc|cc0|cc-by($|-)|unlicense|zlib|python|postgresql|"
    r"ofl|artistic)", re.I)
SENSITIVE = {"confidential", "personal", "sensitive", "restricted"}


def licence_class(licence: str | None) -> str:
    lic = (licence or "").strip().lower()
    if not lic or lic in ("unknown", "other", "none", "custom", "n/a"):
        return "unknown"
    if RESTRICTIVE.search(lic):
        return "restrictive"
    if PERMISSIVE.search(lic):
        return "permissive"
    return "unknown"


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
                "Licence unknown or unrecognised — commercial use not verified.")
        elif lc == "restrictive":
            add("licence-restrictive", "high",
                f'Restrictive licence "{record.license}" — check commercial-use terms.')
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
