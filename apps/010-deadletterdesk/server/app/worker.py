"""Replay worker: pops delivery ids from Redis and replays them.

Run:  python -m app.worker   (docker compose service `worker`)
"""
from __future__ import annotations

import asyncio

from . import db
from .queue import get_client, process_one
from .replay import run_replay


async def _run(delivery_id: str, allow_local: bool,
               acknowledge_duplicate_risk: bool = False) -> dict:
    # State may have changed since enqueue (e.g. delivered via the API):
    # re-check the duplicate gate at send time, never trust the queue alone.
    delivery = db.get_delivery(None, delivery_id)
    if delivery is None:
        raise KeyError(delivery_id)
    if delivery["state"] == "delivered":
        raise RuntimeError("already delivered — queued replay skipped")
    if delivery["duplicate_risk"]["level"] == "high" and not acknowledge_duplicate_risk:
        raise RuntimeError("DO NOT DOUBLE-FRANK: high duplicate risk, job not acknowledged")
    return await run_replay(None, delivery_id, allow_local=allow_local)


async def main() -> None:
    db.init_db()
    client = get_client()
    print("deadletterdesk worker: waiting for replay jobs", flush=True)
    while True:
        try:
            result = await process_one(client, _run, timeout=5)
        except Exception as exc:  # one bad job must not kill the worker
            print(f"replay job failed: {type(exc).__name__}: {exc}", flush=True)
            continue
        if result is not None:
            print(f"replayed {result['id']} -> state={result['state']} "
                  f"last_status={result['last_status']}", flush=True)


if __name__ == "__main__":
    asyncio.run(main())
