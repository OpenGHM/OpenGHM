"""The init of a draft "as it will run", for display: the init's text with the draft's changes applied,
line by line, and a line diff against the init it started from.

The changes are the ones the submit sends (`jobs.run_changes`, `jobs.settle_run_changes`, or
`compose.compose` for a code basis): a flat map of init key path to a string, an int or a float. This
module only shows them. It never computes a change and it does not judge one.

The display rules are the toolkit editor's (`openghm.wbm_init.apply_changes`, ADR 0038), which writes the
real file; the backend must not import it, so this is a second, smaller implementation, tested against
it on the fixture inits (tests/test_wbm_init_preview.py) by reading both results with `reader.read`:

* a key that is there gets its value replaced where it stands, the key, the comma and any comment on the
  line kept; a string is single-quoted with `\\` and `'` escaped (as the toolkit writes it, whatever quote
  the original used), a number is bare (`repr`, so `0.0167`), an empty string is `''`;
* a key that is not there is added as the last entry of its block, in the layout of the entry before it
  (a comma is added to that entry when it had none); a dotted path that is missing builds the blocks;
* a path whose value is `UNSET` is removed first (every entry of that name, with its line when it is alone on
  it); a path that is not there is left alone; every set follows;
* a scalar that is empty (`=> ,`, `''`) with a key path through it becomes the block.

A replaced or touched line is shown as a `del` line (the original, with its original number) followed by
the `add` line(s) that replace it; an added key is an `add` only; every other line is `same`, numbered as
in the original. `changed` counts the keys replaced or added. A line the gateway or the toolkit writes
when the run is staged is flagged `gateway`, whatever the draft says (see `GATEWAY_KEYS`).

What the display does not do, so the text it shows can differ from the toolkit's file: the toolkit turns
flat `Spinup_*` keys into a `Spinup` block before it edits (this shows them unchanged), and it rewrites
`Output_dir`, `spool_dir` and, for a post-processing run, `PostProcessing.Forks` when it stages the run
(this shows what the changes say and flags the lines). Line endings are shown as `\\n`. Pure: no network.
"""

from __future__ import annotations

import re
from bisect import bisect_right
from dataclasses import dataclass, field
from typing import Any, Collection, Iterable, Mapping

from app.wbm_init import reader
from app.wbm_init.changes import Unset

#: Init keys the staging of a run writes whatever the init or the draft says: the toolkit rewrites the
#: output and spool folders to the run's own (`sim._normalise_init`) and, for a run that asks for
#: post-processing, `PostProcessing.Forks` to the cores it holds (`openghm.sim`, with
#: `post_processing.set_block_value`). `PostProcessing.Run` is not listed: the requested value is the one
#: the run's init records (it is only staged as 0 while WBM runs).
GATEWAY_KEYS = (
    "MT_Code_Name.Output_dir",
    "Output_dir",
    "MT_Code_Name.spool_dir",
    "spool_dir",
    "PostProcessing.Forks",
)

#: Added for a code basis, whose run id the gateway gives when the draft is submitted (`compose`).
CODE_GATEWAY_KEYS = GATEWAY_KEYS + ("ID",)

#: The text of a line the changes remove, in an edit; the line is not shown as an `add`.
_DROPPED = "\x00"

_PATH_RE = re.compile(r"^[A-Za-z_]\w*(\.[A-Za-z_]\w*)*\Z", re.ASCII)


class PreviewError(ValueError):
    """The changes cannot be shown on this init (a malformed path, a value of a type the init cannot
    hold, a key path through a non-empty string): the toolkit refuses the same."""


@dataclass(frozen=True)
class Line:
    #: The 1-based line of the original init (`same` and `del`); None for an `add`.
    no: int | None
    kind: str  # "same" | "del" | "add"
    text: str
    gateway: bool = False


@dataclass(frozen=True)
class Preview:
    lines: list[Line] = field(default_factory=list)
    #: Keys replaced or added.
    changed: int = 0

    def text(self) -> str:
        """The init as it reads after the changes: the `same` and `add` lines."""
        return "\n".join(line.text for line in self.lines if line.kind != "del") + "\n"


# ---- the init with positions ---------------------------------------------------------------------


@dataclass
class _Scalar:
    start: int
    end: int
    text: str


@dataclass
class _Entry:
    key: str
    key_start: int
    value: "_Block | _Scalar"
    comma: int | None = None


@dataclass
class _Block:
    start: int
    end: int  # after the closing brace
    entries: list[_Entry] = field(default_factory=list)

    def last(self, key: str) -> _Entry | None:
        return next((e for e in reversed(self.entries) if e.key == key), None)


class _Scan(reader._Reader):
    """`reader`'s grammar, keeping where each key and value stands."""

    def block(self) -> _Block:  # type: ignore[override]
        block = _Block(self.i, self.i)
        self.i += 1
        while True:
            c = self.skip()
            while c == ",":
                self.i += 1
                c = self.skip()
            if c == "}":
                self.i += 1
                block.end = self.i
                return block
            if c == "":
                raise self.fail("the '{' is never closed", block.start)
            key_start = self.i
            key = self.string(c) if c in "'\"" else self.bare("a key")
            if self.skip() != "=" or not self.t.startswith("=>", self.i):
                raise self.fail(f"expected '=>' after the key {key!r}")
            self.i += 2
            c = self.skip()
            value: _Block | _Scalar
            if c in (",", "}", ""):
                value = _Scalar(self.i, self.i, "")
            elif c == "{":
                value = self.block()
            elif c in "'\"":
                begin = self.i
                value = _Scalar(begin, 0, self.string(c))
                value.end = self.i
            elif c == "[":
                raise self.fail("an array value is not supported")
            else:
                begin = self.i
                value = _Scalar(begin, 0, self.bare("a value"))
                value.end = self.i
            entry = _Entry(key, key_start, value)
            if self.skip() == ",":
                entry.comma = self.i
                self.i += 1
            block.entries.append(entry)


# ---- writing ---------------------------------------------------------------------------------------


def _literal(value: Any, label: str) -> str:
    """A scalar as the toolkit writes it (`format_value`)."""
    if isinstance(value, bool) or not isinstance(value, (str, int, float)):
        raise PreviewError(f"{label}: a {type(value).__name__} cannot be written into an init")
    if isinstance(value, str):
        return "'" + value.replace("\\", "\\\\").replace("'", "\\'") + "'"
    if isinstance(value, float):
        if value != value or value in (float("inf"), float("-inf")):
            raise PreviewError(f"{label}: {value!r} is not a number WBM can read")
        return repr(value)
    return str(value)


def _unit(indent: str) -> str:
    return "\t" if "\t" in indent else "  "


def _entry_lines(path: str, key: str, value: Any, indent: str, unit: str, gateway: Collection[str]):
    """`key => value,` as `(text, gateway)` lines; a nested dict is a block of one entry per line."""
    if isinstance(value, dict):
        yield f"{indent}{key} => {{", False
        for k, v in value.items():
            yield from _entry_lines(f"{path}.{k}", k, v, indent + unit, unit, gateway)
        yield f"{indent}}},", False
    else:
        yield f"{indent}{key} => {_literal(value, path)},", path in gateway


def _nested(keys: list[str], value: Any) -> Any:
    for k in reversed(keys):
        value = {k: value}
    return value


def _merge(into: dict, keys: list[str], value: Any) -> None:
    for k in keys[:-1]:
        child = into.get(k)
        if not isinstance(child, dict):
            child = into[k] = {}
        into = child
    into[keys[-1]] = value


class _Writer:
    def __init__(self, text: str, gateway: Collection[str]):
        self.t = text
        self.root = _Scan(text).root()
        self.gateway = gateway
        self.edits: list[tuple[int, int, str]] = []
        #: after this original line (0-based), these lines are new: (text, gateway)
        self.after: dict[int, list[tuple[str, bool]]] = {}
        self.pending: dict[int, tuple[_Block, str, dict]] = {}
        #: empty values that become a block: the keys to put in it
        self.fills: dict[int, tuple[_Scalar, _Entry, str, dict]] = {}
        self.changed = 0
        #: the entries the changes remove: a later set does not find them
        self.removed: set[int] = set()
        #: texts of added lines that hold a gateway key
        self.gw_texts: set[str] = set()

    def entry_lines(self, path: str, key: str, value: Any, indent: str, unit: str):
        for text, flag in _entry_lines(path, key, value, indent, unit, self.gateway):
            if flag:
                self.gw_texts.add(text)
            yield text, flag

    def find(self, block: _Block, key: str) -> _Entry | None:
        return next((e for e in reversed(block.entries) if e.key == key and id(e) not in self.removed), None)

    def unset(self, path: str) -> None:
        if not _PATH_RE.match(path):
            raise PreviewError(f"{path!r} is not an init key path")
        keys = path.split(".")
        block = self.root
        for key in keys[:-1]:
            entry = self.find(block, key)
            if entry is None or not isinstance(entry.value, _Block):
                return
            block = entry.value
        for entry in [e for e in block.entries if e.key == keys[-1] and id(e) not in self.removed]:
            self.removed.add(id(entry))
            self.changed += 1
            t = self.t
            end = entry.value.end if entry.comma is None else entry.comma + 1
            line_start = t.rfind("\n", 0, entry.key_start) + 1
            eol = t.find("\n", end)
            eol = len(t) if eol == -1 else eol
            alone = t[line_start : entry.key_start].strip() == "" and (
                t[end:eol].strip() == "" or t[end:eol].lstrip().startswith("#")
            )
            if alone:
                self.edits.append((line_start, eol, _DROPPED))
            else:
                self.edits.append((entry.key_start, end, ""))

    def line_indent(self, index: int) -> str:
        start = self.t.rfind("\n", 0, index) + 1
        return re.match(r"[ \t]*", self.t[start:]).group(0)

    def set(self, path: str, value: Any) -> None:
        if not _PATH_RE.match(path):
            raise PreviewError(f"{path!r} is not an init key path")
        keys = path.split(".")
        literal = _literal(value, path)
        block, prefix = self.root, ""
        for depth, key in enumerate(keys[:-1]):
            entry = self.find(block, key)
            prefix = ".".join(keys[: depth + 1])
            if entry is None:
                self.add(block, ".".join(keys[:depth]), keys[depth:], value)
                return
            node = entry.value
            if isinstance(node, _Block):
                block = node
                continue
            if node.text == "":
                _, _, _, fill = self.fills.setdefault(id(node), (node, entry, prefix, {}))
                _merge(fill, keys[depth + 1 :], value)
                self.changed += 1
                return
            raise PreviewError(f"cannot set {path!r}: {prefix!r} is the string {node.text!r}, not a block")
        entry = self.find(block, keys[-1])
        if entry is None:
            self.add(block, ".".join(keys[:-1]), [keys[-1]], value)
        else:
            self.edits.append((entry.value.start, entry.value.end, literal))
            self.changed += 1

    def add(self, block: _Block, prefix: str, keys: list[str], value: Any) -> None:
        _, _, new = self.pending.setdefault(id(block), (block, prefix, {}))
        _merge(new, keys, value)
        self.changed += 1

    def flush(self) -> None:
        """Turn each block's added keys into edits and new lines, as the toolkit's `_insert` lays them out."""
        t = self.t
        for node, entry, prefix, fill in self.fills.values():
            indent = self.line_indent(entry.key_start)
            unit = _unit(indent)
            inner = [x for k, v in fill.items() for x, _ in self.entry_lines(f"{prefix}.{k}", k, v, indent + unit, unit)]
            self.edits.append((node.start, node.end, "{\n" + "\n".join(inner) + "\n" + indent + "}"))
        for block, prefix, new in self.pending.values():
            join = (lambda k: f"{prefix}.{k}" if prefix else k)
            live = [e for e in block.entries if id(e) not in self.removed]
            if not live:
                own = self.line_indent(block.start)
                child = own + _unit(own)
                body = [x for k, v in new.items() for x, _ in self.entry_lines(join(k), k, v, child, _unit(child))]
                text = "".join("\n" + x for x in body)
                inside = t[block.start + 1 : block.end - 1]
                if inside.strip() == "" or live != block.entries:
                    self.edits.append((block.start + 1, block.end - 1, text + "\n" + own))
                else:
                    self.edits.append((block.start + 1, block.start + 1, text))
                continue
            last = live[-1]
            entry_end = last.value.end
            after = entry_end if last.comma is None else last.comma + 1
            indent = self.line_indent(last.key_start)
            per_entry = [list(self.entry_lines(join(k), k, v, indent, _unit(indent))) for k, v in new.items()]
            lines = [x for group in per_entry for x in group]
            eol = t.find("\n", after)
            eol = len(t) if eol == -1 else eol
            tail = t[after:eol]
            own_line = block.end - 1 >= eol and (tail.strip() == "" or tail.lstrip().startswith("#"))
            if own_line:
                if last.comma is None:
                    self.edits.append((entry_end, entry_end, ","))
                self.after.setdefault(t.count("\n", 0, eol), []).extend(lines)
            else:
                # the closing brace is on this line: the entries follow the last one on it
                literals = ["\n".join(x for x, _ in group).lstrip() for group in per_entry]
                body = " ".join(literals)
                if last.comma is None:
                    self.edits.append((entry_end, entry_end, ", " + body.rstrip(",")))
                else:
                    self.edits.append((after, after, " " + body))


def _gateway_lines(writer: _Writer, gateway: Iterable[str]) -> set[int]:
    """The 0-based lines of the original init that hold a gateway-written key."""
    t, out = writer.t, set()
    for path in gateway:
        block: _Block | _Scalar = writer.root
        entry = None
        for name in path.split("."):
            entry = block.last(name) if isinstance(block, _Block) else None
            if entry is None:
                break
            block = entry.value
        if entry is not None:
            out.update(range(t.count("\n", 0, entry.key_start), t.count("\n", 0, max(block.end - 1, entry.key_start)) + 1))
    return out


def render(text: str, changes: Mapping[str, Any], *, gateway: Collection[str] = GATEWAY_KEYS) -> Preview:
    """`text` (an init, as `reader.read` reads it) with `changes` (init key path -> string, int or float)
    applied, as lines. Raises `PreviewError` for a change that cannot be shown and
    `reader.InitSyntaxError` for a text that is not an init."""
    text = text.replace("\r\n", "\n")
    w = _Writer(text, gateway)
    for path, value in changes.items():
        if isinstance(value, Unset):
            w.unset(path)
    for path, value in changes.items():
        if not isinstance(value, Unset):
            w.set(path, value)
    w.flush()

    old = text.split("\n")
    if old and old[-1] == "":
        old.pop()
    starts = [0]
    for line in old[:-1]:
        starts.append(starts[-1] + len(line) + 1)

    def line_of(pos: int) -> int:
        return bisect_right(starts, pos) - 1

    # edits that share a line, or a span of lines (a multi-line value), are shown as one replacement
    spans: list[list[Any]] = []
    for edit in sorted(w.edits, key=lambda e: (e[0], e[1])):
        first, last = line_of(edit[0]), line_of(max(edit[1] - 1, edit[0]))
        if spans and first <= spans[-1][1]:
            spans[-1][1] = max(spans[-1][1], last)
            spans[-1][2].append(edit)
        else:
            spans.append([first, last, [edit]])

    marked = _gateway_lines(w, gateway)
    out: list[Line] = []

    def emit_after(index: int) -> None:
        for line_text, flag in w.after.get(index, ()):
            out.append(Line(None, "add", line_text, flag))

    span_at = {s[0]: s for s in spans}
    i = 0
    while i < len(old):
        span = span_at.get(i)
        if span is None:
            out.append(Line(i + 1, "same", old[i], i in marked))
            emit_after(i)
            i += 1
            continue
        first, last, edits = span
        seg_start = starts[first]
        seg_end = starts[last] + len(old[last])
        seg = text[seg_start:seg_end]
        for start, end, repl in sorted(edits, key=lambda e: (e[0], e[1]), reverse=True):
            seg = seg[: start - seg_start] + repl + seg[end - seg_start :]
        new = [x for x in seg.split("\n") if x != _DROPPED]
        flag = any(n in marked for n in range(first, last + 1))
        if new == old[first : last + 1]:
            out.extend(Line(n + 1, "same", old[n], n in marked) for n in range(first, last + 1))
        else:
            out.extend(Line(n + 1, "del", old[n], n in marked) for n in range(first, last + 1))
            out.extend(Line(None, "add", n_text, flag or n_text in w.gw_texts) for n_text in new)
        emit_after(last)
        i = last + 1
    return Preview(out, w.changed)


def render_empty(changes: Mapping[str, Any], *, gateway: Collection[str] = CODE_GATEWAY_KEYS) -> Preview:
    """The init a code-basis draft builds on an empty one (`compose`): every line is an `add`, none is
    numbered."""
    shown = render("{}\n", changes, gateway=gateway)
    return Preview([Line(None, "add", x.text, x.gateway) for x in shown.lines if x.kind != "del"], shown.changed)
