"""DeadLetterDesk replay service — FastAPI + SQLite + Redis queue.

Companion backend for the DeadLetterDesk app (App #10): intake of failed
webhook deliveries, classification + duplicate-risk, Stripe/GitHub/Shopify/Slack/Twilio signature
verification (secret per request, never stored), and real guarded replay.

Run:  uvicorn app.main:app --host 0.0.0.0 --port 8000
Docs: http://localhost:8000/docs
"""
from __future__ import annotations

import json
from contextlib import asynccontextmanager
from typing import Any

import httpx
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

from . import db
from .logic import (BlockedUrl, validate_url, verify_github, verify_shopify,
                    verify_slack, verify_stripe, verify_twilio)
from .queue import enqueue_replay, get_client, queue_depth
from .replay import run_replay


class DeliveryIn(BaseModel):
    source: str = Field(default="import", max_length=120)
    event_type: str = Field(default="webhook", max_length=200)
    target_url: str = Field(max_length=2048)
    payload: Any  # exact string preferred; objects are JSON-encoded compactly
    headers: dict[str, str] = Field(default_factory=dict)
    last_status: int | None = Field(default=None, ge=100, le=599)
    last_error: str = Field(default="", max_length=2000)


class VerifyIn(BaseModel):
    provider: str = Field(pattern="^(stripe|github|shopify|slack|twilio)$")
    timestamp: str | None = Field(default=None, max_length=32)  # Slack
    url: str | None = Field(default=None, max_length=2048)  # Twilio (defaults to target_url)
    signature_header: str = Field(max_length=4096)
    secret: str = Field(min_length=1, max_length=512)  # per-request only: never stored, logged, or echoed back


class ReplayIn(BaseModel):
    acknowledge_duplicate_risk: bool = False
    allow_local: bool = False


def create_app(db_path: str | None = None,
               transport: httpx.AsyncBaseTransport | None = None,
               queue_client=None) -> FastAPI:
    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        db.init_db(db_path)
        yield

    app = FastAPI(title="DeadLetterDesk API", version="0.3.0", lifespan=lifespan)
    app.state.db_path = db_path
    app.state.transport = transport
    app.state.queue_client = queue_client

    def _queue():
        if app.state.queue_client is None:
            app.state.queue_client = get_client()
        return app.state.queue_client

    def _get_or_404(delivery_id: str) -> dict:
        delivery = db.get_delivery(db_path, delivery_id)
        if delivery is None:
            raise HTTPException(status_code=404, detail="delivery not found")
        return delivery

    def _guard_replay(delivery: dict, body: ReplayIn) -> None:
        if delivery["state"] == "delivered":
            raise HTTPException(status_code=409,
                                detail="already delivered — replay is a duplicate by definition")
        risk = delivery["duplicate_risk"]
        if risk["level"] == "high" and not body.acknowledge_duplicate_risk:
            raise HTTPException(
                status_code=409,
                detail=f"DO NOT DOUBLE-FRANK: duplicate risk is high. {risk['why']} "
                       "Resend with acknowledge_duplicate_risk=true to arm replay.")
        try:
            validate_url(delivery["target_url"], allow_local=body.allow_local)
        except BlockedUrl as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    @app.get("/health")
    def health() -> dict:
        return {"ok": True, "service": "deadletterdesk", "version": "0.3.0"}

    @app.post("/deliveries", status_code=201)
    def intake(body: DeliveryIn) -> dict:
        try:
            validate_url(body.target_url, resolve=False)
        except BlockedUrl as exc:
            # Local/LAN targets may be intaken; replay re-checks with allow_local.
            if "allow_local" not in str(exc):
                raise HTTPException(status_code=422, detail=str(exc)) from exc
        payload = body.payload if isinstance(body.payload, str) else json.dumps(
            body.payload, separators=(",", ":"))
        if len(payload) > 262_144:
            raise HTTPException(status_code=413, detail="payload over 256 KiB limit")
        if len(body.headers) > 64:
            raise HTTPException(status_code=422, detail="too many headers (max 64)")
        delivery, created = db.create_delivery(
            db_path, source=body.source, event_type=body.event_type,
            target_url=body.target_url, payload=payload, headers=body.headers,
            last_status=body.last_status, last_error=body.last_error)
        return {"created": created, "delivery": delivery}

    @app.get("/deliveries")
    def list_all(state: str | None = None) -> dict:
        if state is not None and state not in (
                "inbox", "ready", "delivered", "dead-letter", "discarded"):
            raise HTTPException(status_code=422, detail=f"unknown state: {state}")
        return {"deliveries": db.list_deliveries(db_path, state)}

    @app.get("/deliveries/{delivery_id}")
    def get_one(delivery_id: str) -> dict:
        return {"delivery": _get_or_404(delivery_id)}

    @app.post("/deliveries/{delivery_id}/verify")
    def verify(delivery_id: str, body: VerifyIn) -> dict:
        delivery = _get_or_404(delivery_id)
        if body.provider == "stripe":
            result = verify_stripe(delivery["payload"], body.signature_header, body.secret)
        elif body.provider == "shopify":
            result = verify_shopify(delivery["payload"], body.signature_header, body.secret)
        elif body.provider == "slack":
            result = verify_slack(delivery["payload"], body.signature_header,
                                  body.timestamp, body.secret)
        elif body.provider == "twilio":
            result = verify_twilio(body.url or delivery["target_url"],
                                   delivery["payload"], body.signature_header, body.secret)
        else:
            result = verify_github(delivery["payload"], body.signature_header, body.secret)
        return {"delivery_id": delivery_id, **result}  # secret never echoed

    @app.post("/deliveries/{delivery_id}/replay")
    async def replay(delivery_id: str, body: ReplayIn) -> dict:
        delivery = _get_or_404(delivery_id)
        _guard_replay(delivery, body)
        try:
            updated = await run_replay(db_path, delivery_id, allow_local=body.allow_local,
                                       transport=transport)
        except RuntimeError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        return {"delivery": updated}

    @app.post("/deliveries/{delivery_id}/replay/queue", status_code=202)
    def replay_queued(delivery_id: str, body: ReplayIn) -> dict:
        delivery = _get_or_404(delivery_id)
        _guard_replay(delivery, body)
        depth = enqueue_replay(_queue(), delivery_id, allow_local=body.allow_local,
                               acknowledge_duplicate_risk=body.acknowledge_duplicate_risk)
        return {"queued": True, "delivery_id": delivery_id, "queue_depth": depth}

    @app.get("/queue")
    def queue() -> dict:
        return {"depth": queue_depth(_queue())}

    return app


app = create_app()
