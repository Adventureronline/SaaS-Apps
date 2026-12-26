"""Redis check queue. Real Redis in docker compose; fakeredis for tests/local.

Set REDIS_URL (default redis://localhost:6379/0). Set QUEUE_BACKEND=fake
to run without a Redis server (in-process fake, same API).
"""
from __future__ import annotations

import json
import os

QUEUE_KEY = "integrationpulse:checks"


_fake_client = None


def get_client():
    global _fake_client
    if os.environ.get("QUEUE_BACKEND") == "fake":
        if _fake_client is None:  # one shared fake, or depth/enqueue disagree
            import fakeredis
            _fake_client = fakeredis.FakeRedis(decode_responses=True)
        return _fake_client
    import redis
    return redis.Redis.from_url(os.environ.get("REDIS_URL", "redis://localhost:6379/0"),
                                decode_responses=True)


def enqueue_check(client, integration_id: str) -> int:
    return client.rpush(QUEUE_KEY, json.dumps({"integration_id": integration_id}))


def queue_depth(client) -> int:
    return client.llen(QUEUE_KEY)


async def process_one(client, run_and_record, timeout: int = 5) -> dict | None:
    """Pop one job and run it. run_and_record(integration_id) -> check dict."""
    item = client.blpop(QUEUE_KEY, timeout=timeout)
    if item is None:
        return None
    try:
        job = json.loads(item[1])
        integration_id = job["integration_id"]
    except (ValueError, KeyError, TypeError):
        return None  # malformed job: drop it, never kill the worker
    return await run_and_record(integration_id)
