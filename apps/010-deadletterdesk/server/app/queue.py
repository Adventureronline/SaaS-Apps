"""Redis replay queue. Real Redis in docker compose; fakeredis for tests/local.

Set REDIS_URL (default redis://localhost:6379/0). Set QUEUE_BACKEND=fake
to run without a Redis server (in-process fake, same API).
"""
from __future__ import annotations

import json
import os

QUEUE_KEY = "deadletterdesk:replays"


def get_client():
    if os.environ.get("QUEUE_BACKEND") == "fake":
        import fakeredis
        return fakeredis.FakeRedis(decode_responses=True)
    import redis
    return redis.Redis.from_url(os.environ.get("REDIS_URL", "redis://localhost:6379/0"),
                                decode_responses=True)


def enqueue_replay(client, delivery_id: str, allow_local: bool = False,
                   acknowledge_duplicate_risk: bool = False) -> int:
    return client.rpush(QUEUE_KEY, json.dumps(
        {"delivery_id": delivery_id, "allow_local": allow_local,
         "acknowledge_duplicate_risk": acknowledge_duplicate_risk}))


def queue_depth(client) -> int:
    return client.llen(QUEUE_KEY)


async def process_one(client, run_replay, timeout: int = 5) -> dict | None:
    """Pop one job and run it. run_replay(delivery_id, allow_local, ack) -> dict."""
    item = client.blpop(QUEUE_KEY, timeout=timeout)
    if item is None:
        return None
    job = json.loads(item[1])
    return await run_replay(job["delivery_id"], job.get("allow_local", False),
                            job.get("acknowledge_duplicate_risk", False))
