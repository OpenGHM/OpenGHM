"""`tree_browse.read_object` (chunks after the first are read concurrently) and
`model_input.paths_of` (one in-flight read per model input), against `FakeBucket`."""

from __future__ import annotations

import asyncio

import httpx
import pytest

from app.services import tree_browse
from app.services.tree_browse import PathNotFound, PreviewUnavailable
from app.wbm_init import model_input as mi

from s3_fake import MODEL_INPUTS, FakeBucket

CHUNK = tree_browse.PREVIEW_BYTES
ID = MODEL_INPUTS["7571ae79"]
KEY = f"model-inputs/{ID}/big.bin"


def run(coro):
    return asyncio.run(coro)


@pytest.fixture
def bucket(monkeypatch) -> FakeBucket:
    fake = FakeBucket().install(monkeypatch)
    mi.reset()
    yield fake
    mi.reset()


def read(path="big.bin", max_bytes=10**9):
    return run(tree_browse.read_object("model-inputs", ID, path, max_bytes=max_bytes))


def _data(n: int) -> bytes:
    return bytes((i * 7 + i // 251) % 256 for i in range(n))


@pytest.mark.parametrize("size", [0, 1, CHUNK - 1, CHUNK, CHUNK + 1, 5 * CHUNK, 20 * CHUNK + 17])
def test_a_multi_chunk_read_assembles_the_bytes_in_order(bucket, size):
    data = _data(size)
    bucket.put(KEY, data)
    assert read() == data
    assert len(bucket.calls) == max(1, -(-size // CHUNK))


def test_the_chunks_after_the_first_are_in_flight_together_up_to_the_bound(bucket, monkeypatch):
    data = _data(30 * CHUNK)
    bucket.put(KEY, data)
    inflight = peak = 0
    real = bucket.get_head

    async def slow(url, *, headers):
        nonlocal inflight, peak
        inflight += 1
        peak = max(peak, inflight)
        await asyncio.sleep(0.02)
        try:
            return await real(url, headers=headers)
        finally:
            inflight -= 1

    monkeypatch.setattr(tree_browse, "_get_head", slow)
    assert read() == data
    assert 1 < peak <= tree_browse._READ_CONCURRENCY


def test_a_missing_object_is_not_found(bucket):
    with pytest.raises(PathNotFound):
        read("nope.bin")


def test_a_bucket_that_ignores_the_range_is_refused(bucket, monkeypatch):
    data = _data(3 * CHUNK)

    async def ignore(url, *, headers):
        return 200, httpx.Headers({"Content-Length": str(len(data))}), data[:CHUNK]

    monkeypatch.setattr(tree_browse, "_get_head", ignore)
    with pytest.raises(PreviewUnavailable):
        read()


def test_an_object_over_the_limit_is_refused_after_the_first_chunk(bucket):
    bucket.put(KEY, _data(10 * CHUNK))
    with pytest.raises(PreviewUnavailable):
        read(max_bytes=5 * CHUNK)
    assert len(bucket.calls) == 1


def test_a_failing_later_chunk_is_unavailable_and_stops_the_rest(bucket, monkeypatch):
    bucket.put(KEY, _data(20 * CHUNK))
    real = bucket.get_head

    async def flaky(url, *, headers):
        if headers["Range"].startswith(f"bytes={3 * CHUNK}-"):
            raise httpx.ReadTimeout("slow")
        return await real(url, headers=headers)

    monkeypatch.setattr(tree_browse, "_get_head", flaky)
    with pytest.raises(PreviewUnavailable):
        read()


def test_a_later_chunk_that_is_short_is_unavailable(bucket, monkeypatch):
    bucket.put(KEY, _data(4 * CHUNK))
    real = bucket.get_head

    async def short(url, *, headers):
        status, h, body = await real(url, headers=headers)
        return (status, h, body[:-1]) if headers["Range"].startswith(f"bytes={2 * CHUNK}-") else (status, h, body)

    monkeypatch.setattr(tree_browse, "_get_head", short)
    with pytest.raises(PreviewUnavailable):
        read()


# ---- paths_of ----------------------------------------------------------------------------------


def _sums(bucket, n=20000):
    bucket.put(f"model-inputs/{ID}/SHA256SUMS", "".join(f"{'0' * 64}  a/{i:06d}.nc\n" for i in range(n)))


def test_concurrent_paths_of_for_one_input_read_the_sums_once(bucket):
    _sums(bucket)

    async def both():
        return await asyncio.gather(mi.paths_of(ID), mi.paths_of(ID), mi.paths_of(ID))

    a, b, c = run(both())
    assert len(a) == 20000 and a is b is c
    chunks = -(-sum(len(x) for x in [bucket.objects[f"model-inputs/{ID}/SHA256SUMS"]]) // CHUNK)
    assert len(bucket.calls) == chunks
    assert mi._reading == {}


def test_a_cancelled_waiter_leaves_the_read_to_the_others(bucket):
    _sums(bucket)

    async def go():
        first = asyncio.ensure_future(mi.paths_of(ID))
        second = asyncio.ensure_future(mi.paths_of(ID))
        await asyncio.sleep(0)
        first.cancel()
        return await second

    assert len(run(go())) == 20000
    assert ID in mi._sums


def test_a_failed_read_is_not_cached_as_success_and_all_waiters_see_it(bucket):
    _sums(bucket)
    bucket.fail = OSError("down")

    async def both():
        return await asyncio.gather(mi.paths_of(ID), mi.paths_of(ID), return_exceptions=True)

    results = run(both())
    assert all(isinstance(r, mi.Unavailable) for r in results)
    assert ID not in mi._sums and mi._reading == {}
    assert len(bucket.calls) == 1
    bucket.fail = None
    mi._failed.clear()  # past the retry delay
    assert len(run(mi.paths_of(ID))) == 20000
