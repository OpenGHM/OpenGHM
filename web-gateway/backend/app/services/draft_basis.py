"""What a draft starts from: a published snapshot, or a WBM code version (ADR 0050).

A draft's `basis` is `{kind: "snapshot", id}` or `{kind: "code", name, version}`, set when the draft is
created and never changed. A document stored before it has none and is a snapshot basis on its
`dataset_id`; `basis_of` is the one reading of both, so no route tests for the field itself.

A code basis has no snapshot. Everything in the gateway that judges a draft reads "the snapshot" as a
catalogue document (`uses.modelCode`, `uses.modelInputs`, `simulation`) and its init; for a code basis
`snapshot_of` is a stand-in with only what those readers use: the code version, no linked model input
and no run, so a period, an output list or an input list is the draft's own and nothing is inherited. Its
init is the composed one (`app.wbm_init.compose`, `app.services.model_parameters.load_code`).
"""

from __future__ import annotations

from typing import Any, Mapping

from app.models.job import CodeBasis, JobBasis, SnapshotBasis
from app.services import wbm_code
from app.wbm_init import tree

#: The id every reader that takes a snapshot id is given for a code basis. It names no published
#: snapshot, so a path under the snapshot's own `wbm_init/` resolves to nothing
#: (`app.wbm_init.model_input.locate`).
NO_SNAPSHOT_ID = ""


def basis_of(doc: Mapping[str, Any]) -> SnapshotBasis | CodeBasis:
    """The basis of a stored job document: its `basis`, else a snapshot basis on its `dataset_id`."""
    raw = doc.get("basis")
    if isinstance(raw, Mapping):
        if raw.get("kind") == "code":
            return CodeBasis(name=raw["name"], version=raw["version"])
        if raw.get("kind") == "snapshot":
            return SnapshotBasis(id=raw["id"])
    return SnapshotBasis(id=doc.get("dataset_id") or "")


def is_code(basis: JobBasis | None) -> bool:
    return isinstance(basis, CodeBasis)


def snapshot_id_of(basis: JobBasis) -> str:
    """The snapshot id a reader that takes one is given: the snapshot's, or `NO_SNAPSHOT_ID`."""
    return basis.id if isinstance(basis, SnapshotBasis) else NO_SNAPSHOT_ID


def snapshot_of(basis: CodeBasis) -> dict:
    """The stand-in for a snapshot document of a code basis (module docstring)."""
    return {
        "uses": {"modelCode": {"name": basis.name, "version": tree.tree_version(basis.version)}, "modelInputs": []},
        "simulation": {"temporalCoverage": {}, "outputVariables": []},
    }


def title_of(basis: CodeBasis) -> str:
    return f"{basis.name.upper()} {basis.version}"


def stored(basis: JobBasis) -> dict:
    """The basis as a job document keeps it."""
    return basis.model_dump(mode="json")


class NotStartable(Exception):
    """A code version a draft cannot start from. `code` is the API's reason code (`wbm_code_not_current`,
    `wbm_code_unknown`, `wbm_code_no_container`, `wbm_code_manifest_unreadable`), `message` is for the person."""

    def __init__(self, code: str, message: str, **extra: Any):
        super().__init__(message)
        self.code = code
        self.message = message
        self.extra = extra


async def require_startable(name: str, version: str) -> wbm_code.CodeVersion:
    """The manifest entry of the code version a draft is to start from, or `NotStartable`: the version must
    be listed, `current` and pin a container image by digest (ADR 0050 section 2). Unlike the snapshot
    basis's check, this one does not fail open: with no manifest the version and its image cannot be known,
    and a draft that could not run would be created."""
    if name != wbm_code.CODE_NAME:
        raise NotStartable("wbm_code_unknown", f"There is no code named {name!r}; the only one is {wbm_code.CODE_NAME!r}.")
    manifest = await wbm_code.get_manifest()
    if manifest is None:
        raise NotStartable(
            "wbm_code_manifest_unreadable",
            "The list of published WBM code versions could not be read right now, so a new snapshot cannot "
            "be started. Try again in a few minutes.",
        )
    startable = manifest.startable
    entry = manifest.versions.get(version)
    if entry is None:
        raise NotStartable(
            "wbm_code_unknown",
            f"WBM {version} is not a published code version.",
            version=version,
            startable=startable,
        )
    if entry.status != "current":
        why = "was withdrawn" + (f": {entry.reason}" if entry.reason else "") if entry.status == "withdrawn" else "is legacy"
        raise NotStartable(
            "wbm_code_not_current",
            f"WBM {version} {why}, so a new snapshot cannot start from it."
            + (f" Start from {', '.join(startable)}." if startable else ""),
            version=version,
            state=entry.status,
            startable=startable,
        )
    if entry.container is None:
        raise NotStartable(
            "wbm_code_no_container",
            f"WBM {version} has no container image pinned yet, so a run on it cannot start. "
            "Ask an administrator to pin one.",
            version=version,
            startable=startable,
        )
    return entry
