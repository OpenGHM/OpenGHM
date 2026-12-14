"""Annotated text types for request bodies: the one place that refuses control characters.

`SingleLine` is for a title, a name, a label: no control character at all (NUL, tab, newline, DEL and
the C1 range are all refused). `MultiLine` is for a field that is a paragraph or a code snippet by
design: the same, except tab, newline and carriage return. Neither strips or trims; a model that wants
that sets `str_strip_whitespace` itself. Both also refuse the text-direction overrides in `BIDI_CONTROLS` (LRM and RLM, and ordinary right-to-left letters, stay). A lone surrogate is refused too, since Mongo cannot store it.
"""

from __future__ import annotations

from typing import Annotated

from pydantic import AfterValidator
from pydantic_core import PydanticCustomError

_MULTILINE_OK = "\t\n\r"

# The explicit bidirectional overrides, embeddings and isolates (U+202A-202E, U+2066-2069). One in a
# name reorders the text around it in every list that shows it; nobody types one by accident. The
# zero-width joiners emoji and Persian need are not in it.
BIDI_CONTROLS = frozenset("\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069")


def _check(value: str, allowed: str) -> str:
    try:
        value.encode("utf-8")
    except UnicodeEncodeError:
        raise PydanticCustomError("invalid_text", "must be valid text") from None
    for c in value:
        if c not in allowed and (ord(c) < 0x20 or 0x7F <= ord(c) < 0xA0):
            raise PydanticCustomError("invalid_text", "must not contain control characters")
        if c in BIDI_CONTROLS:
            raise PydanticCustomError("invalid_text", "must not contain text-direction override characters")
    return value


def check_single_line(value: str) -> str:
    return _check(value, "")


def check_multi_line(value: str) -> str:
    return _check(value, _MULTILINE_OK)


SingleLine = Annotated[str, AfterValidator(check_single_line)]
MultiLine = Annotated[str, AfterValidator(check_multi_line)]
