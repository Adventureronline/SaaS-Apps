"""IntegrationPulse companion API — FastAPI + SQLite + Redis queue.

Run:  uvicorn app.main:app --host 0.0.0.0 --port 8000
Docs: http://localhost:8000/docs
"""
from __future__ import annotations

from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

from . import db
from .checker import run_check
from .guards import BlockedUrl, validate_url
from .queue import enqueue_check, get_client, queue_depth


@asynccontextmanager
async def lifespan(app: FastAPI):
    db.init_db()
    yield


app = FastAPI(title="IntegrationPulse API", version="0.2.0", lifespan=lifespan)


class IntegrationIn(BaseModel):
    name: str
    provider: str = ""
    url: str
    method: str = Field(default="GET", pattern="^(GET|HEAD)$")
    expected: int = 200
    keyword: str = ""
    timeout_ms: int = Field(default=8000, ge=1000, le=20000)
    interval_min: int = Field(default=5, ge=1)
    owner: str = ""
    criticality: str = Field(default="normal", pattern="^(critical|high|normal)$")
    slow_ms: int = 2000
    allow_local: bool = False


class AdHocCheck(BaseModel):
    url: str
    method: str = Field(default="GET", pattern="^(GET|HEAD)$")
    expected: int = 200
    keyword: str = ""
    timeout_ms: int = Field(default=8000, ge=1000, le=20000)
    slow_ms: int = 2000
    allow_local: bool = False


def _validate_or_422(url: str, allow_local: bool) -> None:
    try:
        validate_url(url, allow_local=allow_local)
    except BlockedUrl as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.get("/health")
def health():
    return {"status": "ok", "service": "integrationpulse-api"}


@app.post("/integrations", status_code=201)
def create_integration(payload: IntegrationIn):
    _validate_or_422(payload.url, payload.allow_local)
    return db.create_integration(payload.model_dump())


@app.get("/integrations")
def list_integrations():
    return db.list_integrations()


@app.get("/integrations/{integration_id}")
def get_integration(integration_id: str):
    item = db.get_integration(integration_id)
    if item is None:
        raise HTTPException(status_code=404, detail="integration not found")
    return item


@app.put("/integrations/{integration_id}")
def update_integration(integration_id: str, payload: IntegrationIn):
    if db.get_integration(integration_id) is None:
        raise HTTPException(status_code=404, detail="integration not found")
    _validate_or_422(payload.url, payload.allow_local)
    return db.update_integration(integration_id, payload.model_dump())


@app.delete("/integrations/{integration_id}", status_code=204)
def delete_integration(integration_id: str):
    if not db.delete_integration(integration_id):
        raise HTTPException(status_code=404, detail="integration not found")


@app.post("/checks")
async def ad_hoc_check(payload: AdHocCheck):
    """Run one check without storing it (same guards/classification)."""
    _validate_or_422(payload.url, payload.allow_local)
    return await run_check(payload.model_dump())


@app.post("/integrations/{integration_id}/check")
async def check_now(integration_id: str):
    item = db.get_integration(integration_id)
    if item is None:
        raise HTTPException(status_code=404, detail="integration not found")
    result = await run_check(item)
    return db.record_check(integration_id, result)


@app.post("/integrations/{integration_id}/enqueue", status_code=202)
def enqueue(integration_id: str):
    if db.get_integration(integration_id) is None:
        raise HTTPException(status_code=404, detail="integration not found")
    try:
        depth = enqueue_check(get_client(), integration_id)
    except Exception as exc:  # redis down: say so, never fake-queued
        raise HTTPException(status_code=503, detail=f"queue unavailable: {exc}") from exc
    return {"queued": integration_id, "depth": depth}


@app.get("/queue")
def queue_status():
    try:
        return {"depth": queue_depth(get_client())}
    except Exception as exc:
        raise HTTPException(status_code=503, detail=f"queue unavailable: {exc}") from exc


@app.get("/integrations/{integration_id}/history")
def history(integration_id: str, limit: int = 200):
    if db.get_integration(integration_id) is None:
        raise HTTPException(status_code=404, detail="integration not found")
    return db.history(integration_id, limit)


@app.get("/integrations/{integration_id}/uptime")
def uptime(integration_id: str, hours: float = 24):
    if db.get_integration(integration_id) is None:
        raise HTTPException(status_code=404, detail="integration not found")
    return db.uptime(integration_id, hours)


@app.get("/incidents")
def incidents(integration_id: str | None = None):
    return db.list_incidents(integration_id)
