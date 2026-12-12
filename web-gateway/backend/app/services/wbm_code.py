"""Which WBM code versions exist and what state each is in: the manifest of the
public bucket, `wbm-code/manifest.json` (ADR 0032), and the state of a snapshot's
own code against it.

The manifest lists every published code version under `code.wbm.versions` with a
status:

* `current`: a new snapshot draft may start from a snapshot on this code;
* `legacy`: snapshots on it keep working and stay visible, but no new draft
  starts from them;
* `withdrawn`: known bad (it carries a `reason`); nothing is submitted on it.

`code_state` says where one snapshot stands. The gateway reads the manifest over
the public bucket's HTTPS, as the backend has no S3 credentials, and keeps it in
the process for `CACHE_SECONDS`. A manifest that cannot be fetched or parsed is
*unreadable*: nothing is refused because of it (enforcement fails open, so a
network blip blocks no one) and every snapshot's state is `unknown`. A manifest
that cannot be read is logged and not retried for `RETRY_SECONDS`, so a page of
requests does not each wait on a dead network.

The parse is strict: a wrong shape, an unknown status, a bad hash or a `latest`
alias that names no listed version make the whole manifest unreadable, because a
half-understood list of statuses is worse than none. Keys it does not know are
left alone, so the toolkit can add to the file.
"""

from __future__ import annotations

import dataclasses
import hashlib
import logging
import re
import time
from dataclasses import dataclass, field
from datetime import date
from typing import Any, Literal, Mapping

import httpx

from app.core.config import settings

logger = logging.getLogger(__name__)

Status = Literal["current", "legacy", "withdrawn"]
#: A snapshot's code against the manifest. `unlisted`: its version is not in the
#: manifest. `mismatch`: listed, but the snapshot's tree hash is not the listed
#: one. `unknown`: the manifest is unreadable or the snapshot names no code.
CodeState = Literal["current", "legacy", "withdrawn", "unlisted", "mismatch", "unknown"]

STATUSES: tuple[str, ...] = ("current", "legacy", "withdrawn")
MANIFEST_VERSION = 1
#: The code this module reads from the manifest, and the only `uses.modelCode.name` known.
CODE_NAME = "wbm"

CACHE_SECONDS = 60.0
RETRY_SECONDS = 15.0
_READ_TIMEOUT = 3.0
_HASH_RE = re.compile(r"^[0-9a-f]{64}\Z")
_DIGEST_RE = re.compile(r"^sha256:[0-9a-f]{64}\Z")


class ManifestInvalid(ValueError):
    """The manifest is not what `parse_manifest` accepts; the message says where."""


@dataclass(frozen=True)
class ContainerPin:
    """The image a run on a code version uses (`container` of a manifest entry, ADR 0050), pinned
    by digest (rule 2): `image` and `version` name an entry of `containers/manifest.json`."""

    image: str
    version: str
    #: `sha256:<64 hex>`, the form `uses.container.digest` has.
    digest: str


@dataclass(frozen=True)
class CodeVersion:
    version: str
    tree_hash: str
    status: Status
    published: str
    reason: str | None = None
    #: None: the version has no pinned image, so no draft can start from it (ADR 0050 section 2).
    container: ContainerPin | None = None
    #: The tree hash a snapshot made from this version pins (`uses.modelCode.treeHash`): the same code
    #: without `gdal_test_files/`, which `tree_hash` covers. Not in the manifest: computed from the
    #: version's `SHA256SUMS` (`snapshot_hash_of_sums`) for a version with a pinned image, None until read.
    snapshot_tree_hash: str | None = None


@dataclass(frozen=True)
class Manifest:
    #: In the manifest's own order.
    versions: dict[str, CodeVersion]
    aliases: dict[str, str] = field(default_factory=dict)

    @property
    def current(self) -> list[str]:
        return [v.version for v in self.versions.values() if v.status == "current"]

    @property
    def latest(self) -> str | None:
        return self.aliases.get("latest")

    @property
    def startable(self) -> list[str]:
        """The versions a draft can be started from without a snapshot (ADR 0050): `current` and
        with a pinned image."""
        return [v.version for v in self.versions.values() if v.status == "current" and v.container is not None]


# ---- parsing ---------------------------------------------------------------


def _mapping(value: Any, where: str) -> Mapping[str, Any]:
    if not isinstance(value, dict):
        raise ManifestInvalid(f"{where} must be an object")
    return value


def _text(value: Any, where: str) -> str:
    if not isinstance(value, str) or not value:
        raise ManifestInvalid(f"{where} must be a non-empty string")
    return value


def _parse_container(value: Any, where: str) -> ContainerPin:
    pin = _mapping(value, where)
    if set(pin) != {"image", "version", "digest"}:
        raise ManifestInvalid(f"{where} must have exactly image, version and digest")
    digest = _text(pin["digest"], f"{where}.digest")
    if not _DIGEST_RE.fullmatch(digest):
        raise ManifestInvalid(f"{where}.digest must be sha256:<64 lowercase hex digits>")
    return ContainerPin(_text(pin["image"], f"{where}.image"), _text(pin["version"], f"{where}.version"), digest)


def parse_manifest(data: Any) -> Manifest:
    """The manifest in `data` (decoded JSON), or `ManifestInvalid`."""
    top = _mapping(data, "the manifest")
    # `True == 1` in Python, and a bool is not a version number.
    if type(top.get("manifestVersion")) is not int or top["manifestVersion"] != MANIFEST_VERSION:
        raise ManifestInvalid(f"manifestVersion must be {MANIFEST_VERSION}")
    code = _mapping(top.get("code"), "code")
    wbm = _mapping(code.get(CODE_NAME), f"code.{CODE_NAME}")
    raw_versions = _mapping(wbm.get("versions"), f"code.{CODE_NAME}.versions")
    raw_aliases = _mapping(wbm.get("aliases", {}), f"code.{CODE_NAME}.aliases")

    versions: dict[str, CodeVersion] = {}
    for name, entry in raw_versions.items():
        where = f"versions.{name}"
        _text(name, "a version name")
        item = _mapping(entry, where)
        tree_hash = item.get("treeHash")
        if not isinstance(tree_hash, str) or not _HASH_RE.fullmatch(tree_hash):
            raise ManifestInvalid(f"{where}.treeHash must be 64 lowercase hex digits")
        status = item.get("status")
        if status not in STATUSES:
            raise ManifestInvalid(f"{where}.status must be one of {', '.join(STATUSES)}")
        published = _text(item.get("published"), f"{where}.published")
        try:
            date.fromisoformat(published)
        except ValueError:
            raise ManifestInvalid(f"{where}.published must be a date (YYYY-MM-DD)") from None
        reason = item.get("reason")
        if reason is not None:
            reason = _text(reason, f"{where}.reason")
        container = _parse_container(item.get("container"), f"{where}.container") if "container" in item else None
        versions[name] = CodeVersion(name, tree_hash, status, published, reason, container)

    aliases: dict[str, str] = {}
    for alias, target in raw_aliases.items():
        _text(alias, "an alias name")
        if not isinstance(target, str) or target not in versions:
            raise ManifestInvalid(f"aliases.{alias} must name a listed version")
        aliases[alias] = target
    return Manifest(versions=versions, aliases=aliases)


# ---- a snapshot's state ----------------------------------------------------


def _field(code: Any, name: str) -> Any:
    return code.get(name) if isinstance(code, Mapping) else getattr(code, name, None)


def code_state(uses_model_code: Any, manifest: Manifest | None) -> CodeState:
    """Where a snapshot's `uses.modelCode` (a mapping or the generated model, or
    None) stands against `manifest` (None: unreadable). Pure.

    `unknown` when the manifest is unreadable or the snapshot names no code;
    `unlisted` when its version is not in the manifest; `mismatch` when it is
    but the snapshot's tree hash is another, whatever the status (the bytes are
    not the ones listed); otherwise the listed status."""
    if manifest is None or uses_model_code is None:
        return "unknown"
    name, version, tree_hash = (_field(uses_model_code, f) for f in ("name", "version", "treeHash"))
    if not isinstance(version, str) or not version:
        return "unknown"
    # Only `wbm` is listed; the schema allows no other name today.
    entry = manifest.versions.get(version) if name in (None, CODE_NAME) else None
    if entry is None:
        return "unlisted"
    if tree_hash not in (entry.tree_hash, entry.snapshot_tree_hash):
        return "mismatch"
    return entry.status


def state_of_document(document: Mapping[str, Any], manifest: Manifest | None) -> CodeState:
    """`code_state` of a snapshot's `metadata.json` document."""
    uses = document.get("uses") if isinstance(document, Mapping) else None
    return code_state(uses.get("modelCode") if isinstance(uses, Mapping) else None, manifest)


# ---- reading the manifest ---------------------------------------------------

#: (manifest or None, when it was read on the monotonic clock). Nothing before the first read.
_cached: tuple[Manifest | None, float] | None = None
#: (version, tree hash) -> the snapshot tree hash of that published tree, which never changes, so it is kept;
#: and, for a read that failed, when (the monotonic clock), so a dead bucket is not asked again each refresh.
_snapshot_hashes: dict[tuple[str, str], str] = {}
_snapshot_hash_failed: dict[tuple[str, str], float] = {}


def reset() -> None:
    """Forget what was read (tests)."""
    global _cached
    _cached = None
    _snapshot_hashes.clear()
    _snapshot_hash_failed.clear()


def _now() -> float:
    return time.monotonic()


def manifest_url() -> str:
    base = settings.S3_PUBLIC_BASE_URL.rstrip("/")
    return f"{base}/{settings.S3_BUCKET}/wbm-code/manifest.json"


async def _fetch(url: str) -> Any:
    """The manifest's decoded JSON."""
    async with httpx.AsyncClient(timeout=_READ_TIMEOUT, follow_redirects=True) as client:
        response = await client.get(url)
        response.raise_for_status()
        return response.json()


def bucket_url(key: str) -> str:
    """The public HTTPS URL of a key of the bucket."""
    return f"{settings.S3_PUBLIC_BASE_URL.rstrip('/')}/{settings.S3_BUCKET}/{key}"


async def _fetch_text(url: str) -> str:
    """The body of `url` as text."""
    async with httpx.AsyncClient(timeout=_READ_TIMEOUT, follow_redirects=True) as client:
        response = await client.get(url)
        response.raise_for_status()
        return response.text


async def read_bucket_text(key: str) -> str:
    """The text of a key of the public bucket; raises on a network or HTTP failure."""
    return await _fetch_text(bucket_url(key))


#: The top-level folders of a code tree that are hashed (the toolkit's `openghm.code.CODE_DIRS`): `lib_dir/` only
#: where the release has it (WBM 26.10.0), so a tree without it hashes as it always did.
CODE_DIRS = ("model", "utilities", "lib_dir")


def snapshot_hash_of_sums(text: str) -> str:
    """The tree hash a snapshot pins (ADR 0008, ADR 0032) from the text of a code version's `SHA256SUMS`: the
    sha256 of the sorted `<sha256>  <path>` lines of every file under `model/`, `utilities/` and (when the tree has it, ADR 0051) `lib_dir/` but not
    `_Inline`. It leaves out `gdal_test_files/`, which the manifest's `treeHash` covers (ADR 0050), so for a
    version that has the folder the two differ. The same recipe as the toolkit's
    `openghm.code.tree_hash_of_sums`; raises `ValueError` for a line that is not `<64 hex>  <path>`."""
    entries: list[tuple[bytes, str]] = []
    for line in text.splitlines():
        if not line.strip():
            continue
        digest, sep, path = line.partition("  ")
        if not sep or not _HASH_RE.fullmatch(digest):
            raise ValueError(f"not a SHA256SUMS line: {line!r}")
        rel = path[2:] if path.startswith("./") else path
        parts = rel.split("/")
        if len(parts) > 1 and parts[0] in CODE_DIRS and "_Inline" not in parts[1:-1]:
            entries.append((rel.encode(), f"{digest}  {rel}\n"))
    entries.sort()
    return hashlib.sha256("".join(text for _key, text in entries).encode()).hexdigest()


async def snapshot_tree_hash(version: str, tree_hash: str) -> str | None:
    """The tree hash a snapshot made from code `version` pins, read from the version's `SHA256SUMS` in the bucket
    (immutable, so kept for the process); None when it cannot be read. `tree_hash` is the manifest's, which names
    the published tree the answer belongs to."""
    key = (version, tree_hash)
    if key in _snapshot_hashes:
        return _snapshot_hashes[key]
    failed = _snapshot_hash_failed.get(key)
    if failed is not None and _now() - failed < RETRY_SECONDS:
        return None
    try:
        text = await _fetch_text(bucket_url(f"wbm-code/wbm/{version}/SHA256SUMS"))
        _snapshot_hashes[key] = snapshot_hash_of_sums(text)
    except Exception as exc:  # network, HTTP status, a file that is not a SHA256SUMS
        logger.warning("Could not read the SHA256SUMS of WBM code %s: %s", version, exc)
        _snapshot_hash_failed[key] = _now()
        return None
    return _snapshot_hashes[key]


async def with_snapshot_hashes(manifest: Manifest) -> Manifest:
    """`manifest` with `snapshot_tree_hash` filled for each version that pins an image (the ones that carry
    `gdal_test_files/`, ADR 0050), so a snapshot made from one is not judged `mismatch` against the
    manifest's own hash. A hash that cannot be read stays None."""
    versions: dict[str, CodeVersion] = {}
    for name, entry in manifest.versions.items():
        found = await snapshot_tree_hash(name, entry.tree_hash) if entry.container is not None else None
        versions[name] = dataclasses.replace(entry, snapshot_tree_hash=found) if found else entry
    return Manifest(versions=versions, aliases=manifest.aliases)


async def container_block(pin: ContainerPin) -> dict[str, str] | None:
    """`uses.container` for a snapshot made from a code version that pins `pin`: `image`, `version`, `digest`
    and the `oras` and `https` addresses `containers/manifest.json` gives that image. None when the image
    index cannot be read or does not list the pin with that digest."""
    try:
        index = await _fetch(bucket_url("containers/manifest.json"))
        entry = index["images"][pin.image]["versions"][pin.version]
        if f"sha256:{entry['sha256']}" != pin.digest:
            return None
        return {
            "image": pin.image,
            "version": pin.version,
            "digest": pin.digest,
            "oras": str(entry["oras"]),
            "https": bucket_url(str(entry["key"])),
        }
    except Exception as exc:  # network, HTTP status, JSON, an image or version the index lacks
        logger.warning("Could not read the container %s:%s from containers/manifest.json: %s", pin.image, pin.version, exc)
        return None


async def get_manifest() -> Manifest | None:
    """The manifest, read at most every `CACHE_SECONDS`; None when it cannot be
    fetched or parsed (logged), which is cached for `RETRY_SECONDS`."""
    global _cached
    if _cached is not None:
        kept, read_at = _cached
        if _now() - read_at < (CACHE_SECONDS if kept is not None else RETRY_SECONDS):
            return kept
    url = manifest_url()
    manifest: Manifest | None
    try:
        manifest = await with_snapshot_hashes(parse_manifest(await _fetch(url)))
    except ManifestInvalid as exc:
        logger.warning("The WBM code manifest at %s is not valid: %s", url, exc)
        manifest = None
    except Exception as exc:  # network, HTTP status, JSON: all mean "could not read"
        logger.warning("Could not read the WBM code manifest at %s: %s", url, exc)
        manifest = None
    _cached = (manifest, _now())
    return manifest


async def state_of(document: Mapping[str, Any]) -> tuple[CodeState, Manifest | None]:
    """A snapshot document's code state and the manifest it was judged against."""
    manifest = await get_manifest()
    return state_of_document(document, manifest), manifest
