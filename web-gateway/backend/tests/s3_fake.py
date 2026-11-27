"""A public Anvil S3 bucket in memory, for the tests of the model-input reader and the checks
before a submit.

`tree_browse` reads the bucket with two calls (`_get`: a `ListObjectsV2` page, `_get_head`: a
ranged `GET`); `FakeBucket.install` puts this in their place. The seven published model inputs
(ADR 0045: one per data category) the tests use are recorded in `tests/fixtures/model_input/<prefix>/`:

* `keys.txt`  every key of the model input as it was listed on 2026-11-22, relative to its root.
  A line `@days <folder> <stem> <first> <last>` stands for one file per day under
  `<folder>/<year>/<stem><date>.nc`, which the listing had without a gap (only the Climate input,
  7571ae79, has them: 1980-01-01 to 2024-12-31).
* `files/`    the `.init` files, the crop parameter table, the Masks input's state table and the `metadata.json`, as
  published.

Every object that is not a recorded file holds the byte `x`.
"""

from __future__ import annotations

import datetime as dt
import functools
import json
from pathlib import Path
from urllib.parse import unquote
from xml.sax.saxutils import escape

import httpx

from app.core.config import settings
from app.services import tree_browse

FIXTURES = Path(__file__).parent / "fixtures" / "model_input"
BASE = "https://s3.example.test"
BUCKET = "openghm"

#: the seven published model inputs, by fixture folder (the 8-char prefix of the id).
MODEL_INPUTS = {
    "16260387": "162603872cab81194692af1e05139053fa2b9e9b0c912b3d1928447759f2160c",  # Masks
    "27b7c8e7": "27b7c8e7d32b8902e1d5829289a7bf92f5221af52a280943326e97dc32f36c2c",  # Hydroinfrastructure
    "4f39c9fa": "4f39c9fa374dce7023f563c242fa0a01e8385037fae2ab64bd52329e1b2193f3",  # Digital river network
    "d2f5a290": "d2f5a29088bd073c787b54db621e80cd7367a6fa98f150800b04ee4e01b3f1b3",  # Soil
    "5ec96e37": "5ec96e3775367757e9930e4b80e7ed144310370edab1161808e255af96debfd0",  # Glaciers
    "fbf1305f": "fbf1305f6558d6290cc2532f3a6c784e64fdb127f8b4007aad8df88d099e6ed5",  # Crops
    "7571ae79": "7571ae7929a1fb37f8d18d68bf8d27042ca36f66457f2786efb9dab3ee5ed943",  # Climate
}
_BY_ID = {v: k for k, v in MODEL_INPUTS.items()}

#: snapshot example file name -> fixture folders of model inputs `example_doc` links besides the ones
#: the example cites. Empty: the examples are used as published. A test module that needs a snapshot
#: linking more inputs than the example does sets it (see `tests/test_wbm_switch_on.py`).
EXTRA_LINKS: dict[str, tuple[str, ...]] = {}


def example_doc(path: Path) -> dict:
    """A snapshot example (`schemas/snapshot-spec/examples/<name>.json`) as loaded, with the model
    inputs `EXTRA_LINKS` names for it linked after its own."""
    doc = json.loads(path.read_text())
    doc["uses"]["modelInputs"] += [{"id": MODEL_INPUTS[p]} for p in EXTRA_LINKS.get(path.name, ())]
    return doc


@functools.lru_cache(maxsize=None)
def _recorded(fixture: str) -> dict[str, bytes]:
    """The objects of a recorded model input, by key relative to its root: what a recorded
    `keys.txt` stands for (`@days` lines expanded), each with its recorded bytes or `x`."""
    recorded = FIXTURES / fixture / "files"
    out: dict[str, bytes] = {}

    def add(key: str) -> None:
        file = recorded / key
        out[key] = file.read_bytes() if file.is_file() else b"x"

    for line in (FIXTURES / fixture / "keys.txt").read_text().splitlines():
        if not line:
            continue
        if line.startswith("@days "):
            _, folder, stem, first, last = line.split()
            day, end = dt.date.fromisoformat(first), dt.date.fromisoformat(last)
            while day <= end:
                add(f"{folder}{day.year}/{stem}{day.isoformat()}.nc")
                day += dt.timedelta(days=1)
        else:
            add(line)
    out["SHA256SUMS"] = "".join(f"{'0' * 64}  {key}\n" for key in sorted(out) if key != "SHA256SUMS").encode()
    return out


class FakeBucket:
    """`objects` maps a full key to its bytes; `calls` is every request made; `fail` makes every
    request raise it; `max_keys` caps a listing page below what the request asks (a small one
    makes a listing take several pages)."""

    def __init__(self):
        self.objects: dict[str, bytes] = {}
        self.calls: list[tuple] = []
        self.fail: Exception | None = None
        self.max_keys: int | None = None

    # ---- what is published -------------------------------------------------------------

    def put(self, key: str, data: bytes | str = b"x") -> None:
        self.objects[key] = data.encode() if isinstance(data, str) else data

    def add_model_input(self, prefix: str) -> str:
        """The recorded model input `prefix` (`7571ae79`), under its own id; returns the id."""
        artifact_id = MODEL_INPUTS[prefix]
        root = f"model-inputs/{artifact_id}/"
        self.objects.update({root + key: data for key, data in _recorded(prefix).items()})
        return artifact_id

    def add_snapshot_inputs(self, example: Path | dict) -> list[str]:
        """Every model input a snapshot example (a path, or the loaded document) links, as
        published; returns their ids in the order the snapshot lists them."""
        doc = example_doc(example) if isinstance(example, Path) else example
        ids = [link["id"] for link in doc["uses"]["modelInputs"]]
        for artifact_id in ids:
            self.add_model_input(_BY_ID[artifact_id])
        return ids

    def drop_days_after(self, artifact_id: str, last: str) -> None:
        """Delete the daily files of `artifact_id` dated after `last` (`2001-12-31`): what a
        model input that holds only the first years of a series looks like, which the recorded
        Climate input (1980 to 2024) does not."""
        self._drop_days(artifact_id, lambda stamp: stamp > last)

    def drop_days_before(self, artifact_id: str, first: str) -> None:
        """Delete the daily files of `artifact_id` dated before `first` (`2000-01-01`)."""
        self._drop_days(artifact_id, lambda stamp: stamp < first)

    def _drop_days(self, artifact_id: str, doomed) -> None:
        root = f"model-inputs/{artifact_id}/"
        for key in [k for k in self.objects if k.startswith(root) and k.endswith(".nc")]:
            stamp = key[-13:-3]
            if stamp[:4].isdigit() and stamp[4] == "-" and doomed(stamp):
                del self.objects[key]

    def install(self, monkeypatch) -> "FakeBucket":
        monkeypatch.setattr(tree_browse, "_get", self.get)
        monkeypatch.setattr(tree_browse, "_get_head", self.get_head)
        monkeypatch.setattr(settings, "S3_PUBLIC_BASE_URL", BASE)
        monkeypatch.setattr(settings, "S3_BUCKET", BUCKET)
        return self

    # ---- the two calls -----------------------------------------------------------------

    async def get(self, url, *, params):
        self.calls.append(("list", params["prefix"], params.get("continuation-token")))
        if self.fail:
            raise self.fail
        prefix = params["prefix"]
        delimiter = params.get("delimiter")
        size = min(int(params["max-keys"]), self.max_keys or 10**9)
        entries: list[tuple[str, bool]] = []  # (key or common prefix, is_folder)
        seen: set[str] = set()
        for key in sorted(k for k in self.objects if k.startswith(prefix)):
            rest = key[len(prefix) :]
            if delimiter and delimiter in rest:
                folder = prefix + rest.split(delimiter)[0] + delimiter
                if folder not in seen:
                    seen.add(folder)
                    entries.append((folder, True))
            else:
                entries.append((key, False))
        start = int(params.get("continuation-token") or 0)
        page = entries[start : start + size]
        more = start + size < len(entries)
        contents = "".join(
            f"<Contents><Key>{escape(k)}</Key><LastModified>2026-10-23T00:00:00.000Z</LastModified>"
            f"<ETag>&quot;x&quot;</ETag><Size>{len(self.objects[k])}</Size>"
            "<StorageClass>STANDARD</StorageClass></Contents>"
            for k, folder in page
            if not folder
        )
        common = "".join(
            f"<CommonPrefixes><Prefix>{escape(k)}</Prefix></CommonPrefixes>" for k, folder in page if folder
        )
        token = f"<NextContinuationToken>{start + size}</NextContinuationToken>" if more else ""
        xml = (
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">'
            f"<Name>{BUCKET}</Name><Prefix>{escape(prefix)}</Prefix><MaxKeys>{size}</MaxKeys>"
            f"<IsTruncated>{'true' if more else 'false'}</IsTruncated>{token}{contents}{common}"
            "</ListBucketResult>"
        )
        return httpx.Response(200, text=xml, request=httpx.Request("GET", url))

    async def get_head(self, url, *, headers):
        key = unquote(httpx.URL(url).path.removeprefix(f"/{BUCKET}/"))
        self.calls.append(("get", key, None))
        if self.fail:
            raise self.fail
        data = self.objects.get(key)
        if data is None:
            return 404, httpx.Headers(), b""
        first, _, last = headers.get("Range", "bytes=0-").removeprefix("bytes=").partition("-")
        start = int(first)
        if not data or start >= len(data):
            return 416, httpx.Headers({"Content-Range": f"bytes */{len(data)}"}), b""
        end = min(int(last) + 1 if last else len(data), start + tree_browse.PREVIEW_BYTES, len(data))
        return (
            206,
            httpx.Headers({"Content-Range": f"bytes {start}-{end - 1}/{len(data)}"}),
            data[start:end],
        )

    def listings(self) -> list[str]:
        """The prefixes listed, in order."""
        return [prefix for kind, prefix, _ in self.calls if kind == "list"]
