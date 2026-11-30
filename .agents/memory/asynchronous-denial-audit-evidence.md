---
name: Asynchronous fixture isolation
description: Drain delayed audit writes and concurrent workers before resetting isolated fixtures.
---

Drain outstanding denial audit writes before resetting disposable test fixtures; match audit evidence to the request's real actor and event rather than selecting the first security record after a reset.

**Why:** A denied request's audit insert can finish after its HTTP response. A later test reset did not prevent that insert from appearing in the next test, causing a false actor-attribution failure.

**How to apply:** Track and await pending audit promises in isolated routed tests before cleanup. In live verification, bound audit evidence by actor, action, path and time; do not equate an HTTP response completing with all appended audit evidence being settled.

Concurrent verification workers must all settle before the next fixture reset,
including when one worker fails early.

**Why:** `Promise.all` rejects before sibling transactions finish. An immediate
TRUNCATE can then deadlock against those still-running workers, manufacturing
fixture failures that look like application concurrency defects.

**How to apply:** Drain concurrent probes with an all-settled barrier, report the
original rejection after the drain, and release deliberate lock holders in
`finally` before awaiting the blocked probes.
