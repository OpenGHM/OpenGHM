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


#: What one error may echo of the request's own input, and how many errors an answer holds: a request that
#: is wrong in thousands of places is told about the first of them, not sent back whole.
MAX_ECHOED_INPUT = 1000
MAX_ERRORS = 50


def _sendable(error: dict) -> dict:
    try:
        sent = json.dumps(error.get("input"), ensure_ascii=False, allow_nan=False)
        sent.encode("utf-8")
    except (UnicodeEncodeError, ValueError, TypeError):
        return {k: v for k, v in error.items() if k != "input"}
    if len(sent) > MAX_ECHOED_INPUT:
        return {k: v for k, v in error.items() if k != "input"}
    return error


async def request_validation_handler(request: Request, exc: RequestValidationError) -> JSONResponse:
    errors = [_sendable(e) for e in exc.errors()[:MAX_ERRORS]]
    return JSONResponse(status_code=422, content={"detail": jsonable_encoder(errors)})
