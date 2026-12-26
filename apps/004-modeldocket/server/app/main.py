"""ModelDocket companion API (Python + FastAPI).

Real stack layer for the downloadable register:
- GET  /health                     liveness
- GET  /hf/models/{model_id}       Hugging Face public-metadata proxy
                                   (no key/token; gated/missing = honest 404/401)
- POST /lint                       governance lint over a model record,
                                   same rules as the app (review prompts,
                                   not a compliance verdict)

Run: uvicorn app.main:app --reload   (or docker compose up)
"""
import os
import re
from datetime import date

import httpx
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

HF_API = os.environ.get("HF_API_BASE", "https://huggingface.co/api/models")
app = FastAPI(title="ModelDocket API", version="0.1.0")


@app.get("/health")
def health():
    return {"status": "ok", "service": "modeldocket-api"}


@app.get("/hf/models/{model_id:path}")
async def hf_model(model_id: str):
    if not re.fullmatch(r"[\w.\-]+(/[\w.\-]+)?", model_id):
        raise HTTPException(422, "invalid model id")
    async with httpx.AsyncClient(timeout=10) as client:
        resp = await client.get(f"{HF_API}/{model_id}")
    if resp.status_code in (401, 403, 404):
        raise HTTPException(resp.status_code,
                            "model gated, private, or not found on Hugging Face")
    if resp.status_code != 200:
        raise HTTPException(502, f"Hugging Face returned {resp.status_code}")
    data = resp.json()
    card = data.get("cardData") or {}
    return {
        "id": data.get("id", model_id),
        "license": card.get("license"),
        "downloads": data.get("downloads"),
        "likes": data.get("likes"),
        "last_modified": data.get("lastModified"),
        "pipeline_tag": data.get("pipeline_tag"),
        "gated": bool(data.get("gated")),
    }


class ModelRecord(BaseModel):
    name: str
    owner: str | None = None
    purpose: str = ""
    data_sensitivity: str = "public"      # public|internal|confidential|restricted
    approval: str = "proposed"            # approved|conditional|proposed|retired
    license: str | None = None
    version: str | None = None            # pinned version/revision
    human_oversight: bool = False
    review_due: date | None = None


HIGH_RISK = re.compile(r"hiring|credit|health|biometric|recruit", re.I)
RESTRICTIVE = re.compile(r"non-?commercial|cc-by-nc|proprietary|unknown", re.I)


@app.post("/lint")
def lint(record: ModelRecord):
    findings = []
    if not record.owner:
        findings.append({"rule": "no-owner", "severity": "high",
                         "message": "No accountable owner recorded."})
    if record.data_sensitivity in ("confidential", "restricted") \
            and record.approval not in ("approved", "conditional"):
        findings.append({"rule": "unapproved-sensitive-data", "severity": "high",
                         "message": "Unapproved model touching confidential+ data."})
    if record.review_due and record.review_due < date.today() \
            and record.approval != "retired":
        findings.append({"rule": "review-overdue", "severity": "medium",
                         "message": f"Review was due {record.review_due}."})
    if not record.license or RESTRICTIVE.search(record.license):
        findings.append({"rule": "licence-risk", "severity": "medium",
                         "message": "Licence unknown or restrictive — verify before use."})
    if HIGH_RISK.search(record.purpose) and not record.human_oversight:
        findings.append({"rule": "high-risk-no-oversight", "severity": "high",
                         "message": "High-risk use without documented human oversight."})
    if not record.version:
        findings.append({"rule": "unpinned-version", "severity": "low",
                         "message": "Version not pinned; upstream can change silently."})
    return {"model": record.name, "findings": findings,
            "note": "Review prompts, not a compliance verdict."}
