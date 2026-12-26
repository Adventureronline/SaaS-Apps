"""Queue worker: pops check jobs from Redis, runs and records them.

Run:  python -m app.worker
"""
from __future__ import annotations

import asyncio

from . import db
from .checker import run_check
from .queue import get_client, process_one


async def run_and_record(integration_id: str) -> dict | None:
    item = db.get_integration(integration_id)
    if item is None:
        return None
    return db.record_check(integration_id, await run_check(item))


async def main() -> None:
    db.init_db()
    client = get_client()
    print("integrationpulse worker: waiting for check jobs…", flush=True)
    while True:
        try:
            result = await process_one(client, run_and_record, timeout=5)
        except Exception as exc:  # redis blip / bad job: log, keep working
            print(f"worker error: {exc!r}", flush=True)
            await asyncio.sleep(2)
            continue
        if result:
            print(f"checked {result['integration_id']}: {result['state']} "
                  f"status={result['status']} latency={result['latency_ms']}ms", flush=True)


if __name__ == "__main__":
    asyncio.run(main())
