"""Replay worker: pops delivery ids from Redis and replays them.

Run:  python -m app.worker   (docker compose service `worker`)
"""
from __future__ import annotations

import asyncio

from . import db
from .queue import get_client, process_one
from .replay import run_replay


async def _run(delivery_id: str, allow_local: bool) -> dict:
    return await run_replay(None, delivery_id, allow_local=allow_local)


async def main() -> None:
    db.init_db()
    client = get_client()
    print("deadletterdesk worker: waiting for replay jobs", flush=True)
    while True:
        result = await process_one(client, _run, timeout=5)
        if result is not None:
            print(f"replayed {result['id']} -> state={result['state']} "
                  f"last_status={result['last_status']}", flush=True)


if __name__ == "__main__":
    asyncio.run(main())
