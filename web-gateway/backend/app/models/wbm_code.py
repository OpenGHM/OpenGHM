"""``GET /api/v1/wbm-code``: the WBM code versions and their status
(``app.services.wbm_code``)."""

from __future__ import annotations

from typing import Literal

from typing import Any

from pydantic import BaseModel, ConfigDict, model_serializer


class WbmCodeContainer(BaseModel):
    model_config = ConfigDict(extra="forbid")

    image: str
    version: str
    #: ``sha256:<64 hex>``.
    digest: str


class WbmCodeVersion(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version: str
    #: sha256 tree hash (ADR 0032): the identity; ``version`` is a name.
    treeHash: str
    #: ``current``: a new snapshot draft may start from a snapshot on it;
    #: ``legacy``: existing snapshots keep working, no new draft starts from
    #: them; ``withdrawn``: known bad, nothing is submitted on it.
    status: Literal["current", "legacy", "withdrawn"]
    #: ISO date the version was published.
    published: str
    #: Why it was withdrawn; absent unless the manifest gives one.
    reason: str | None = None
    #: The image a run on this version uses, pinned by digest (ADR 0050); absent when the manifest
    #: pins none, and such a version cannot be the basis of a draft.
    container: WbmCodeContainer | None = None

    @model_serializer(mode="wrap")
    def _leave_out_what_is_missing(self, handler) -> dict[str, Any]:
        data = handler(self)
        for key in ("reason", "container"):
            if data.get(key) is None:
                data.pop(key, None)
        return data


class WbmCodeResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    #: In the manifest's order; empty when the manifest is unreadable.
    versions: list[WbmCodeVersion]
    #: The versions with status ``current``.
    current: list[str]
    #: The versions a draft can start from without a snapshot (ADR 0050): ``current`` and with a
    #: pinned image.
    startable: list[str] = []
    #: The manifest's ``latest`` alias; null when it has none or is unreadable.
    latest: str | None
    #: False when the manifest could not be fetched or parsed: nothing is
    #: refused because of it, and every snapshot's ``codeState`` is ``unknown``.
    readable: bool
