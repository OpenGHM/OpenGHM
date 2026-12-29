"""One tree from several model inputs (ADR 0045 section 5).

A snapshot links a list of model inputs (``uses.modelInputs``), each cached whole under
``<model_input_dir>/<id>/``. A run sees one ``/wbm/data``: :func:`plan_view` works out the tree of
absolute symbolic links into those caches whose union is every input's files, and
:class:`InputView` answers what a run init may name in it. ``sim`` stages the tree in the run's own
directory (:class:`openghm.types.LinkTree`) and binds it.

* A directory is linked whole when exactly one input has anything under it (a 15,000-file year of
  daily data costs one link); otherwise the tree recurses and links files.
* An input's root-level ``metadata.json``, ``SHA256SUMS`` and readme are left out: a run reads
  none of them and every input has its own.
* A path in two inputs is allowed only with the same bytes (the inputs' ``SHA256SUMS`` lines agree);
  the first input in list order is linked. Anything else is refused, naming the path and both ids.
"""

from __future__ import annotations

import os
import posixpath
import re
from dataclasses import dataclass, field
from typing import Dict, Iterator, List, Optional, Set, Tuple

from . import fetch, model_input, wbm_init
from .errors import OpenghmError
from .types import LinkTree

#: Root-level files of a model input that are not part of the view.
_ROOT_EXCLUDED = ("metadata.json", fetch.SUMS_NAME)

#: A path under ``/wbm/data/`` or ``/wbm/data_init/`` inside a value (a ``NETCDF:`` prefix or a
#: ``;`` list around it is not part of it).
_CONTAINER_PATH_RE = re.compile(r"/wbm/data(?:_init)?/[^;\s'\"]*")

#: Paths listed in an error before it says "and N more".
_LIST_LIMIT = 20


def _excluded(rel: str) -> bool:
    return "/" not in rel and (rel in _ROOT_EXCLUDED or "readme" in rel.lower())


def _walk_files(root: str) -> Iterator[str]:
    """Every file under ``root`` as a posix path relative to it (a symbolic link to a directory
    counts as a file: it is linked, not entered)."""
    for dirpath, dirnames, filenames in os.walk(root):
        here = os.path.relpath(dirpath, root)
        prefix = "" if here == "." else here.replace(os.sep, "/") + "/"
        for d in dirnames:
            if os.path.islink(os.path.join(dirpath, d)):
                yield prefix + d
        for f in filenames:
            if not f.endswith(".part"):       # another job's download on its way
                yield prefix + f


def container_to_rel(path: str) -> str:
    """The path under the view's root of ``path`` (``/wbm/data/...`` or ``/wbm/data_init/...``):
    ``/wbm/data_init/x`` and ``/wbm/data/data_init/x`` are one file."""
    if path.startswith("/wbm/data_init/"):
        rel = "data_init/" + path[len("/wbm/data_init/"):]
    elif path.startswith("/wbm/data/"):
        rel = path[len("/wbm/data/"):]
    else:
        raise OpenghmError(f"{path!r} is not under /wbm/data/ or /wbm/data_init/")
    return posixpath.normpath(rel)


def _paths_in(value: str) -> List[str]:
    """The container paths inside one value, without a trailing ``:<band>`` selector."""
    out = []
    for m in _CONTAINER_PATH_RE.finditer(value):
        p = m.group(0)
        if ":" in p.rsplit("/", 1)[-1]:
            p = p[: p.rindex(":")]
        out.append(p)
    return out


def referenced_paths(text: str) -> List[str]:
    """The container paths under ``/wbm/data/`` and ``/wbm/data_init/`` that the init ``text``
    names in its values, without a trailing ``:<band>`` selector (``....nc:layer``), in file order."""
    try:
        values = wbm_init.to_python(text)
    except wbm_init.InitSyntaxError:
        return []
    found: List[str] = []

    def visit(node) -> None:
        if isinstance(node, dict):
            for v in node.values():
                visit(v)
        elif isinstance(node, str):
            for p in _paths_in(node):
                if p not in found:
                    found.append(p)

    visit(values)
    return found


@dataclass
class InputView:
    """The planned view: what links to make and which files it holds."""

    #: ``(id, cached path)`` of each linked input, in the snapshot's order.
    inputs: List[Tuple[str, str]]
    #: ``(path relative to the view's root, absolute target)``, sorted.
    links: List[Tuple[str, str]] = field(default_factory=list)
    #: Directories the view needs and no input has (``data_init``: the mount exists regardless).
    empty_dirs: List[str] = field(default_factory=list)
    #: Every file of the view, as a path relative to its root, to the index (into ``inputs``) of
    #: the first input that has it.
    files: Dict[str, int] = field(default_factory=dict)

    def tree(self, root: str) -> LinkTree:
        return LinkTree(root=root, links=list(self.links), empty_dirs=list(self.empty_dirs))

    def source(self, rel: str) -> Optional[str]:
        """The cached file behind the view's ``rel``, or ``None`` when the view has no such file."""
        idx = self.files.get(rel)
        return None if idx is None else os.path.join(self.inputs[idx][1], *rel.split("/"))

    def owner(self, rel: str) -> Optional[str]:
        idx = self.files.get(rel)
        return None if idx is None else self.inputs[idx][0]

    def matches(self, rel: str) -> bool:
        """Whether the view holds ``rel`` as a file or a directory, or, where ``rel`` has
        ``_YEAR_``, ``_MONTH_`` or ``_DAY_``, at least one file those stand for."""
        if model_input._PLACEHOLDERS.search(rel):
            rx = model_input._pattern(rel)
            literal = model_input._PLACEHOLDERS.split(rel)[0]
            return any(f.startswith(literal) and rx.fullmatch(f) for f in self.files)
        if rel in self.files:
            return True
        prefix = rel.rstrip("/") + "/"
        return any(f.startswith(prefix) for f in self.files)

    def missing(self, init_texts: List[str]) -> List[str]:
        """What the inits (the run's, and the copies its forks make) name that the view lacks, as
        ``<container path>`` lines: a path no input has, and, for a ``.init`` the view has, each of
        its ``File_Path`` entries that matches no file."""
        problems: List[str] = []
        seen: Set[str] = set()
        for text in init_texts:
            for path in referenced_paths(text):
                if path in seen:
                    continue
                seen.add(path)
                rel = container_to_rel(path)
                if not self.matches(rel):
                    problems.append(f"{path}: in none of the linked model inputs")
                    continue
                if path.endswith(".init") and rel in self.files:
                    problems.extend(self._dataset_problems(path, rel))
        return problems

    def _dataset_problems(self, path: str, rel: str) -> List[str]:
        source = self.source(rel)
        try:
            with open(source, "rb") as fh:
                values = wbm_init.to_python(fh.read().decode("utf-8", errors="replace"))
        except (OSError, wbm_init.InitSyntaxError):
            return []        # a block file, or not readable here: nothing to match
        value = values.get("File_Path")
        if not isinstance(value, str):
            return []
        out: List[str] = []
        for entry in model_input._split_file_paths(value):
            for p in _paths_in(entry):
                if not self.matches(container_to_rel(p)):
                    out.append(f"{path}: File_Path {p} matches no file of the linked model inputs")
        return out

    def check(self, init_texts: List[str]) -> None:
        """Raises :class:`OpenghmError` listing what :meth:`missing` finds."""
        problems = self.missing(init_texts)
        if problems:
            shown = problems[:_LIST_LIMIT]
            more = len(problems) - len(shown)
            ids = ", ".join(i for i, _ in self.inputs)
            raise OpenghmError(
                f"the run init names data that the linked model inputs ({ids}) do not have:\n  "
                + "\n  ".join(shown) + (f"\n  ... and {more} more" if more else "")
            )


def _sums(path: str) -> Dict[str, str]:
    try:
        with open(os.path.join(path, fetch.SUMS_NAME), "r", encoding="utf-8") as fh:
            return fetch.parse_sums(fh.read())
    except OSError:
        return {}


def plan_view(inputs: List[Tuple[str, str]]) -> InputView:
    """The view of ``inputs`` (``(id, cached path)`` in the snapshot's order). Raises
    :class:`OpenghmError` for a path two inputs hold with different (or unknown) bytes, or that is
    a file in one and a directory in another."""
    owners: Dict[str, List[int]] = {}
    for idx, (_mid, path) in enumerate(inputs):
        for rel in _walk_files(path):
            if not _excluded(rel):
                owners.setdefault(rel, []).append(idx)

    sums_cache: Dict[int, Dict[str, str]] = {}

    def sha(idx: int, rel: str) -> Optional[str]:
        if idx not in sums_cache:
            sums_cache[idx] = _sums(inputs[idx][1])
        return sums_cache[idx].get(rel)

    for rel, idxs in owners.items():
        first = idxs[0]
        for other in idxs[1:]:
            a, b = sha(first, rel), sha(other, rel)
            if a is None or b is None or a != b:
                why = (f"their {fetch.SUMS_NAME} lines differ" if a and b
                       else f"{fetch.SUMS_NAME} has no line for it in one of them")
                raise OpenghmError(
                    f"{rel} is in both model input {inputs[first][0]} and {inputs[other][0]} "
                    f"and they are not known to be the same bytes ({why}): "
                    "link only one of them, or give them different paths"
                )

    children: Dict[str, Set[str]] = {"": set()}
    dir_owners: Dict[str, Set[int]] = {}
    for rel, idxs in owners.items():
        parts = rel.split("/")
        for depth in range(len(parts)):
            parent = "/".join(parts[:depth])
            name = parts[depth]
            children.setdefault(parent, set()).add(name)
            if depth:
                dir_owners.setdefault(parent, set()).update(idxs)
            if depth < len(parts) - 1:
                path = "/".join(parts[: depth + 1])
                children.setdefault(path, set())
                if path in owners:
                    clash = owners[path][0]
                    raise OpenghmError(
                        f"{path} is a file in model input {inputs[clash][0]} and a directory in "
                        f"model input {inputs[idxs[0]][0]}")

    links: List[Tuple[str, str]] = []

    def target(idx: int, rel: str) -> str:
        return os.path.join(inputs[idx][1], *rel.split("/"))

    def walk(directory: str) -> None:
        for name in sorted(children.get(directory, ())):
            rel = f"{directory}/{name}" if directory else name
            if rel in owners:
                links.append((rel, target(owners[rel][0], rel)))
            elif len(dir_owners[rel]) == 1:
                links.append((rel, target(next(iter(dir_owners[rel])), rel)))
            else:
                walk(rel)

    walk("")
    empty = [] if "data_init" in children[""] else ["data_init"]
    return InputView(inputs=list(inputs), links=links, empty_dirs=empty,
                     files={rel: idxs[0] for rel, idxs in owners.items()})
