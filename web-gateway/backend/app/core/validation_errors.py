"""The 422 FastAPI answers a request that fails validation, made safe to send.

FastAPI echoes each error's `input`. A string holding a lone surrogate (`"\\ud800"`, which JSON
allows and UTF-8 does not), or a NaN or infinite number, cannot be encoded in the response, so the answer to the bad request
was itself a 500. Such an `input` is left out; every other answer is FastAPI's own.
"""

from __future__ import annotations

import json

from fastapi import Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse


def _sendable(error: dict) -> dict:
    try:
        json.dumps(error.get("input"), ensure_ascii=False, allow_nan=False).encode("utf-8")
    except (UnicodeEncodeError, ValueError, TypeError):
        return {k: v for k, v in error.items() if k != "input"}
    return error


async def request_validation_handler(request: Request, exc: RequestValidationError) -> JSONResponse:
    errors = [_sendable(e) for e in exc.errors()]
    return JSONResponse(status_code=422, content={"detail": jsonable_encoder(errors)})
