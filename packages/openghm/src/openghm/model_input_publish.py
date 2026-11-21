"""``openghm model-input publish`` — publish a model input folder as ``model-inputs/<id>/`` (ADR 0045 section 7).

The new tree is two kinds of file:

- every regular file under ``<folder>`` (but a root ``metadata.json`` and ``SHA256SUMS``, which this
  command makes), **uploaded** public-read with its file mode and its sha256 as ``x-amz-meta-sha256``,
  exactly as ``snapshot publish`` uploads a file;
- the files of a ``--copy`` list, **copied server-side** from ``model-inputs/<from>/<path>`` to the same
  path under the new id: the same bytes with the same ``x-amz-meta-*``, nothing downloaded or
  re-uploaded. This is how the regrouping of ADR 0045 section 9 moves tens of thousands of published
  files without sending 49 GB again.

plus a ``SHA256SUMS`` by the recipe of ``docs/reference/s3-layout.md`` (every file, ``metadata.json``
included, no exclusions: a hash for an uploaded file, the copy list's for a copied one) and a
``metadata.json`` derived by :func:`openghm.model_input.derive_metadata`, written **last**, so a
``model-inputs/<id>/`` without one is an unfinished publish.

Three phases, built on :mod:`openghm.publish`'s machinery (its :class:`~openghm.publish.S3Client`,
:func:`~openghm.publish.decide`, :func:`~openghm.publish.apply_plan` and :func:`~openghm.publish.verify`).
**Plan** reads, anonymously over HTTPS, each copy source's ``SHA256SUMS`` and listing: a copy whose path
is missing there or has another sha256 is refused, and so is a source object too large for a plain
copy (see :data:`COPY_THRESHOLD_MB`). **Check** has no side effects: the tree to be published (the
folder, empty placeholders at the copy paths, and the real bytes of every ``.init``, downloaded and
hash-checked for a copied one) passes :func:`~openghm.model_input.derive_metadata`. **Apply** reads each
key first: absent, it writes it; present with the same bytes, it skips it; present with other bytes, it
stops, so a retry with the same ``--id`` continues where the last attempt stopped. Last, **verify**
re-reads ``SHA256SUMS`` and HEADs every key anonymously.

The id is minted before the first write and printed (``model input id: <id>``). A manifest without
``about.url`` gets ``https://openghm.org/model-inputs/<id>``; one whose URL names another id is refused.

**No multipart copy.** The Ceph endpoint answers ``UploadPartCopy`` with 403 ``SignatureDoesNotMatch``,
and ``s3cmd`` switches to it for a source over ``multipart_copy_chunk_size_mb`` (default 1024 MiB), a key
only its config file takes. A real run therefore gives ``s3cmd`` a private copy of the credentials file
with that key raised to :data:`COPY_THRESHOLD_MB` (below S3's 5 GiB single-copy cap), in a temporary
directory removed afterwards; the user's own file is never changed. A source object above the threshold
is refused before anything is written.

Exit codes (``openghm model-input publish``; the numbers of ``snapshot publish``, which has no use here for 3):

====  ===========================================================================
0     done (or, with ``--dry-run``, a plan that would go through)
2     bad input: an unreadable folder, manifest or copy list; a tree that fails the model-input
      checks or whose derived ``metadata.json`` is invalid; a copy path that is missing from, or has
      another sha256 in, its source's ``SHA256SUMS`` (or is over the copy threshold); a path in both
      the folder and the copy list; a bad ``--id``
4     a key already holds other bytes (nothing is replaced)
5     no credentials: ``--s3cfg`` missing or unreadable, or no ``s3cmd``
6     an ``s3cmd`` call failed (read, copy or upload)
7     verification failed: a key is missing, not public-read, or the wrong size
====  ===========================================================================

Stdlib only; Python 3.9 (Anvil).
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import tempfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Dict, List, Optional, Tuple

from . import assets, fetch
from . import model_input as mi
from . import publish as pub
from .errors import OpenghmError
from .publish import Action, Anon, Counts, PublishError, S3Client, S3CmdClient

METADATA_NAME = fetch.METADATA_NAME
SUMS_NAME = fetch.SUMS_NAME
PREFIX = "model-inputs/"

#: Files at the root of the folder that the command makes itself and so never uploads from the folder.
GENERATED = (METADATA_NAME, SUMS_NAME)

#: ``multipart_copy_chunk_size_mb`` for the real client: above every plain copy, below S3's 5 GiB cap.
COPY_THRESHOLD_MB = 4500

#: ``about.url`` is ``<GATEWAY_URL>/model-inputs/<id>`` when the manifest leaves it out (metadata-format.md).
GATEWAY_URL = "https://openghm.org"

_HEX64_RE = re.compile(r"^[0-9a-f]{64}$")


@dataclass
class ModelInputPlan:
    """What is written: copies, then uploads, then ``SHA256SUMS``, then ``metadata.json``.
    Carries the fields :func:`publish.apply_plan` and :func:`publish.verify` read."""

    model_input_id: str
    prefix: str
    actions: List[Action]
    sums_bytes: bytes
    metadata_bytes: bytes
    metadata: dict = field(default_factory=dict)


# ── reading the inputs ────────────────────────────────────────────────────────


def read_json(path: str, what: str):
    try:
        with open(path, "r", encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, ValueError) as e:
        raise PublishError(f"cannot read the {what} {path}: {e}")


def read_copies(path: str, new_id: str) -> List[dict]:
    """The ``--copy`` list, checked for shape: ``[{"path", "from", "sha256"}]`` with distinct, safe paths."""
    raw = read_json(path, "copy list")
    if not isinstance(raw, list):
        raise PublishError(f"the copy list {path} is not a JSON list")
    out: List[dict] = []
    seen = set()
    problems: List[str] = []
    for i, e in enumerate(raw):
        if not (isinstance(e, dict) and all(isinstance(e.get(k), str) and e.get(k) for k in ("path", "from", "sha256"))):
            problems.append(f"entry {i} is not {{path, from, sha256}}")
            continue
        rel, src, sha = e["path"], e["from"], e["sha256"]
        if not fetch._safe_rel(rel):
            problems.append(f"{rel}: not a safe relative path")
        elif rel in GENERATED:
            problems.append(f"{rel}: {METADATA_NAME} and {SUMS_NAME} are made by the command, not copied")
        elif rel in seen:
            problems.append(f"{rel}: listed twice")
        if not _HEX64_RE.match(src):
            problems.append(f"{rel}: from {src!r} is not a model input id")
        elif src == new_id:
            problems.append(f"{rel}: copied from the model input being published")
        if not _HEX64_RE.match(sha):
            problems.append(f"{rel}: sha256 {sha!r} is not 64 lowercase hex")
        seen.add(rel)
        out.append({"path": rel, "from": src, "sha256": sha})
    if problems:
        raise PublishError(f"the copy list {path} is not valid:\n{pub._problems(problems)}")
    return out


def folder_files(folder: str) -> List[str]:
    """The files to upload, ``/``-relative and sorted: every regular file but the root's generated ones.
    A symlink pointing outside the folder is refused."""
    root = os.path.realpath(folder)
    out = []
    for rel in pub._walk_files(folder):
        if rel in GENERATED:
            continue
        real = os.path.realpath(os.path.join(folder, *rel.split("/")))
        if real != root and not real.startswith(root + os.sep):
            raise PublishError(f"{rel} is a symlink to {real}, outside the folder; it cannot be published")
        out.append(rel)
    return out


def read_sources(anon: Anon, copies: List[dict]) -> Dict[str, Tuple[Dict[str, str], Dict[str, int]]]:
    """For each source input: ``({path: sha256}, {path: size})`` from its ``SHA256SUMS`` and listing."""
    out = {}
    for src in sorted({c["from"] for c in copies}):
        prefix = f"{PREFIX}{src}/"
        try:
            sums = fetch.parse_sums(anon.get(prefix + SUMS_NAME).decode("utf-8"))
            sizes = {key[len(prefix):]: size for key, size, _etag in fetch.list_objects(anon.base_url, prefix)}
        except OpenghmError as e:
            raise PublishError(f"cannot read the source model input {src}: {e}")
        out[src] = (sums, sizes)
    return out


def check_copies(copies: List[dict], sources, files: List[str]) -> None:
    """Every copy is in its source's ``SHA256SUMS`` with the stated sha256 and exists there, is not too large
    for a plain copy, and is not also in the folder. Else :class:`PublishError` (exit 2)."""
    limit = COPY_THRESHOLD_MB * 1024 * 1024
    have = set(files)
    problems: List[str] = []
    for c in copies:
        rel, src = c["path"], c["from"]
        sums, sizes = sources[src]
        if rel in have:
            problems.append(f"{rel}: both in the folder and in the copy list")
        if rel not in sums:
            problems.append(f"{rel}: not in model-inputs/{src}/{SUMS_NAME}")
        elif sums[rel] != c["sha256"]:
            problems.append(f"{rel}: sha256 in model-inputs/{src}/{SUMS_NAME} is {sums[rel]}, the copy list says {c['sha256']}")
        elif rel not in sizes:
            problems.append(f"{rel}: listed in model-inputs/{src}/{SUMS_NAME} but not in the bucket")
        elif sizes[rel] > limit:
            problems.append(f"{rel}: {sizes[rel]} bytes, over the {COPY_THRESHOLD_MB} MiB a plain copy takes "
                            "(multipart copy fails on this endpoint)")
    if problems:
        raise PublishError(f"the copy list does not agree with what is published:\n{pub._problems(problems)}")


# ── check ─────────────────────────────────────────────────────────────────────


def stage_tree(stage: str, folder: str, files: List[str], copies: List[dict], anon: Anon) -> None:
    """The tree to be published, as far as the checks need it: the real bytes of every ``.init`` (a copied
    one downloaded and hash-checked) and an empty file for every other path."""
    def put(rel: str, data: Optional[bytes] = None, src: Optional[str] = None) -> None:
        path = os.path.join(stage, *rel.split("/"))
        os.makedirs(os.path.dirname(path), exist_ok=True)
        if src is not None:
            shutil.copyfile(src, path)
        else:
            with open(path, "wb") as fh:
                fh.write(data or b"")

    for rel in files:
        full = os.path.join(folder, *rel.split("/"))
        if rel.endswith(".init"):
            put(rel, src=full)
        else:
            put(rel)
    for c in copies:
        rel = c["path"]
        if not rel.endswith(".init"):
            put(rel)
            continue
        try:
            data = anon.get(f"{PREFIX}{c['from']}/{rel}")
        except OpenghmError as e:
            raise PublishError(f"cannot read {rel} from model-inputs/{c['from']}/: {e}")
        if hashlib.sha256(data).hexdigest() != c["sha256"]:
            raise PublishError(f"{rel}: the published bytes in model-inputs/{c['from']}/ do not hash to the copy list's sha256")
        put(rel, data)


def derive(stage: str, manifest: dict, model_input_id: str) -> dict:
    """``derive_metadata`` of the staged tree with the id being published. Raises :class:`PublishError` (exit 2)."""
    if not isinstance(manifest, dict):
        raise PublishError("the manifest must be a JSON object")
    about = manifest.get("about")
    if isinstance(about, dict):
        url = about.get("url")
        if not url:
            # the id is minted here, after the manifest was written: the URL is built from it
            about = {**about, "url": f"{GATEWAY_URL}/model-inputs/{model_input_id}"}
        elif any(i != model_input_id for i in re.findall(r"[0-9a-f]{64}", str(url))):
            raise PublishError(f"about.url {url!r} names another id than {model_input_id}")
        manifest = {**manifest, "about": about}
    try:
        return mi.derive_metadata(Path(stage), {**manifest, "id": model_input_id})
    except OpenghmError as e:
        raise PublishError(str(e))


# ── plan ──────────────────────────────────────────────────────────────────────


def prepare(folder: str, manifest_path: str, copy_path: Optional[str], model_input_id: str, base_url: str,
            workdir: str) -> ModelInputPlan:
    """Read, check and plan. Raises :class:`PublishError` before anything is written anywhere."""
    folder = os.path.abspath(folder)
    if not os.path.isdir(folder):
        raise PublishError(f"folder not found: {folder}")
    manifest = read_json(manifest_path, "manifest")
    copies = read_copies(copy_path, model_input_id) if copy_path else []
    files = folder_files(folder)
    anon = Anon(base_url)
    sources = read_sources(anon, copies)
    check_copies(copies, sources, files)

    stage = os.path.join(workdir, "stage")
    try:
        stage_tree(stage, folder, files, copies, anon)
        meta = derive(stage, manifest, model_input_id)
    finally:
        shutil.rmtree(stage, ignore_errors=True)

    prefix = f"{PREFIX}{model_input_id}/"
    copy_actions = [
        Action(key=prefix + c["path"], rel=c["path"], kind="copy", source=f"{PREFIX}{c['from']}/{c['path']}",
               size=sources[c["from"]][1][c["path"]], sha256=c["sha256"], in_sums=True)
        for c in sorted(copies, key=lambda c: c["path"].encode())
    ]
    uploads = [
        Action(key=prefix + rel, rel=rel, kind="upload", source=os.path.join(folder, *rel.split("/")),
               size=os.path.getsize(os.path.join(folder, *rel.split("/"))),
               sha256=assets.sha256_file(os.path.join(folder, *rel.split("/"))), in_sums=True)
        for rel in files
    ]
    metadata_bytes = (json.dumps(meta, indent=2, ensure_ascii=False) + "\n").encode("utf-8")
    lines = {a.rel: a.sha256 for a in copy_actions + uploads}
    lines[METADATA_NAME] = hashlib.sha256(metadata_bytes).hexdigest()
    sums_bytes = "".join(f"{sha}  ./{rel}\n" for rel, sha in sorted(lines.items(), key=lambda kv: kv[0].encode())).encode("utf-8")
    generated = []
    for name, data in ((SUMS_NAME, sums_bytes), (METADATA_NAME, metadata_bytes)):
        generated.append(Action(key=prefix + name, rel=name, kind="upload", source=pub._write(os.path.join(workdir, name), data),
                                size=len(data), sha256=hashlib.sha256(data).hexdigest(), in_sums=False))
    return ModelInputPlan(model_input_id=model_input_id, prefix=prefix, actions=copy_actions + uploads + generated,
                          sums_bytes=sums_bytes, metadata_bytes=metadata_bytes, metadata=meta)


# ── the real client ───────────────────────────────────────────────────────────


def layer_config(s3cfg: str, dest: str, threshold_mb: int = COPY_THRESHOLD_MB) -> str:
    """Write ``dest``: the credentials file's bytes plus ``multipart_copy_chunk_size_mb`` (mode 0600), so
    ``s3cmd`` copies every object with a plain ``CopyObject``. The contents are neither parsed nor printed."""
    with open(s3cfg, "rb") as src:
        data = src.read()
    fd = os.open(dest, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "wb") as out:
        out.write(data)
        if data and not data.endswith(b"\n"):
            out.write(b"\n")
        out.write(f"multipart_copy_chunk_size_mb = {threshold_mb}\n".encode("ascii"))
    return dest


def make_client(s3cmd: str, s3cfg: str, bucket: str, workdir: str) -> S3Client:
    """The real client, on a layered private config in ``workdir``. A seam for tests."""
    try:
        layered = layer_config(s3cfg, os.path.join(workdir, "s3cfg"))
    except OSError as e:
        raise PublishError(f"cannot read {s3cfg}: {e}", pub.EXIT_NO_CREDENTIALS)
    return S3CmdClient(s3cmd, layered, bucket)


# ── the command ───────────────────────────────────────────────────────────────


@dataclass
class ModelInputPublishResult:
    model_input_id: str
    dry_run: bool
    counts: Counts
    metadata: dict
    verified: int = 0


def publish(
    folder: str,
    manifest_path: str,
    *,
    copy_path: Optional[str] = None,
    model_input_id: Optional[str] = None,
    base_url: Optional[str] = None,
    s3cfg: str = "~/.s3cfg",
    s3cmd: str = "s3cmd",
    dry_run: bool = False,
    jobs: int = 4,
    client: Optional[S3Client] = None,
    out: Callable[[str], None] = pub._echo,
) -> ModelInputPublishResult:
    """Publish ``folder`` (and the copies) as ``model-inputs/<id>/`` (see the module docstring).

    With ``dry_run`` nothing is written: the plan and the derived ``metadata.json`` are printed, with
    each key's action decided from anonymous reads, so no credentials are needed. ``client`` replaces
    the ``s3cmd`` one (tests). Raises :class:`PublishError`, whose ``code`` is the exit code.
    """
    base_url = (base_url or fetch.S3_BASE).rstrip("/")
    bucket = pub.bucket_of(base_url)
    if model_input_id is not None and not _HEX64_RE.match(model_input_id):
        raise PublishError(f"--id {model_input_id!r} is not a model input id (256 bits as 64 lowercase hex)")
    exe = cfg = None
    if not dry_run and client is None:
        exe, cfg = pub.check_credentials(s3cfg, s3cmd)
    model_input_id = model_input_id or pub.new_snapshot_id()

    with tempfile.TemporaryDirectory(prefix="openghm-mi-publish-") as workdir:
        plan = prepare(folder, manifest_path, copy_path, model_input_id, base_url, workdir)
        anon = Anon(base_url)
        counts = Counts()
        if dry_run:
            out(f"model input id: {model_input_id} (dry run: nothing is written)")
            out(f"checked: {len(plan.actions) - 2} files, metadata.json derived and valid")
            decided: List[str] = [""] * len(plan.actions)

            def one(i: int) -> None:
                decided[i] = pub.decide(plan.actions[i], anon.head)

            pub._run_phase(list(range(len(plan.actions))), one, jobs)  # type: ignore[arg-type]
            for what in decided:
                setattr(counts, what, getattr(counts, what) + 1)
            counts.bytes_uploaded = sum(a.size for a, w in zip(plan.actions, decided) if w == "upload")
            out(f"plan: {counts.copy} copy, {counts.upload} upload, {counts.skip} skip "
                f"({counts.bytes_uploaded} bytes to upload)")
            out(plan.metadata_bytes.decode("utf-8").rstrip("\n"))
            return ModelInputPublishResult(model_input_id, True, counts, plan.metadata)
        if client is None:
            client = make_client(exe, cfg, bucket, workdir)
        out(f"model input id: {model_input_id}")
        counts = pub.apply_plan(plan, client, jobs=jobs, out=out)   # type: ignore[arg-type]
        verified = pub.verify(plan, anon)                           # type: ignore[arg-type]
    return ModelInputPublishResult(model_input_id, False, counts, plan.metadata, verified=verified)
