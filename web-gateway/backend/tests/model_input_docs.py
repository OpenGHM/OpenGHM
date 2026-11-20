"""Model-input documents the gateway tests run on.

`schemas/model-input-spec/examples/` holds one example, a Climate input with a placeholder id
(ADR 0045). The catalogue, links and draft tests need two inputs that differ the way the two
published ones did (their ids, names, tags, keywords, coverage and networks), so those are kept
here: the old v1 and v2 documents, cut to their two MERRA-2 datasets and given the Climate
category the schema now requires.
"""

from __future__ import annotations

import copy
import json
from pathlib import Path

SCHEMAS = Path(__file__).resolve().parents[3] / "schemas"
FIXTURES = Path(__file__).parent / "fixtures" / "model_input_docs"

#: The spec's own example (a placeholder id).
EXAMPLE_PATH = SCHEMAS / "model-input-spec" / "examples" / "climate_merra2.json"


def example_doc() -> dict:
    return json.loads(EXAMPLE_PATH.read_text())


def ancillary_v1() -> dict:
    return copy.deepcopy(json.loads((FIXTURES / "ancillary_v1.json").read_text()))


def ancillary_v2() -> dict:
    return copy.deepcopy(json.loads((FIXTURES / "ancillary_v2.json").read_text()))
