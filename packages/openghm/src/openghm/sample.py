"""``openghm sample SIM_DIR`` — a variable's series at chosen points of a finished run, snapped to the river
network (ADR 0060).

UNH's method is ``networkTools`` with a ``wbm_site_data`` init, run **after** the run on its output, in the
run's own image with the run's code version mounted. This module builds that init, runs it in the container,
and turns what it writes into files a caller can read without knowing networkTools' quirks (all measured on
Anvil on 2026-12-15, see the ADR):

* ``var_names`` is the variable and resolution **without** the run's name (``runoff_d``); with it
  networkTools stops with ``Error in get_datasetID``;
* the series is one tab-separated file per variable, ``Date`` then one column per point id;
* a point on a cell it has no network for is dropped from the series **without a word**, and when ``snap_distance``
  is above 0 the snap table's ``Lon``, ``Lat`` and ``Snap_Dist`` columns are then shifted one row against
  ``Site_ID``, ``Snap_Lon`` and ``Snap_Lat``. So only those three are read, and the distance is computed here,
  from the point asked for and where it snapped;
* with ``snap_distance`` 0 there is no snap table and the value is the nearest cell's.

Everything lands in ``<sim_dir>/tools/point_sampling/<id>/``::

    request.json  input_points.csv  networktools.init  networktools.log  raw/  series.csv  points.csv  result.json

``result.json`` is written **last**, atomically: a folder without one is a sampling that did not finish.
The run's writable ``_Inline`` copy is made in ``_inline`` there and removed again, success or not.

Exit codes of the command: 0 done; 1 it ran (or could not run) and failed, ``result.json`` says why; 2 the request
was refused before anything ran; 3 the run's output is not there.

Pure standard library: h5py and numpy (the ``output`` extra) are used only to read the run's grid and period, and
when they are missing those two checks are skipped and said so in ``problems``.
"""

from __future__ import annotations

import csv
import io
import json
import math
import os
import posixpath
import re
import shutil
import time
from datetime import date, timedelta
from typing import Callable, Dict, List, Optional, Tuple

from . import post_processing, sim
from .errors import OpenghmError, OutputMissing
from .runtime import RuntimeContext, display_command
from .types import Mount

#: What one sampling may ask for. networkTools reads the points into memory and walks the network from each
#: one; the gateway's job has 30 minutes, and ten points took 10 s (ADR 0060).
#: The points file networkTools is given (in the sampling folder, `/work` in the container). It names its snap
#: table after it: `<stem>_snap.csv`.
POINTS_STEM = "input_points"
SAMPLE_MAX_POINTS = 200
#: Where the samplings of a run are kept, under its work directory.
TOOLS_DIR = os.path.join("tools", "point_sampling")
TAIL_LINES = post_processing.TAIL_LINES
RESULT_NAME = "result.json"
_NAME_RE = re.compile(r"^[A-Za-z0-9._-]+$")
_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
#: Mean Earth radius, km (IUGG).
_EARTH_KM = 6371.0088
#: ``Time_Series`` of an MT record -> the resolution suffix a ``var_names`` entry carries.
_SUFFIX = {"daily": "d", "monthly": "m", "yearly": "y"}
_RESOLUTION = {v: k for k, v in _SUFFIX.items()}

#: ``runner(argv, log_path) -> exit code`` (see :mod:`openghm.post_processing`); tests replace it.
Runner = post_processing.Runner
_run_logged = post_processing._run_logged


class Refused(OpenghmError):
    """The request is wrong: nothing ran (exit 2)."""


# ── the request ────────────────────────────────────────────────────────────────


def _number(text: str, what: str, lo: float, hi: float, pid: str) -> float:
    try:
        v = float(text)
    except (TypeError, ValueError):
        raise Refused(f"point {pid!r}: {what} {text!r} is not a number")
    if not math.isfinite(v) or not lo <= v <= hi:
        raise Refused(f"point {pid!r}: {what} {text!r} is outside {lo:g}..{hi:g}")
    return v


def make_point(pid: str, lon: str, lat: str) -> dict:
    """One requested point: ``{"id", "lon", "lat"}`` with the coordinates as numbers, after the checks that
    keep the id usable as a column name in a tab-separated file and in a comma-separated one."""
    pid = (pid or "").strip()
    if not pid:
        raise Refused("a point has an empty id")
    if any(c in pid for c in ",\t\r\n\"") or pid.lower() == "date":
        raise Refused(f"point id {pid!r} may not contain a comma, tab, quote or line break, nor be 'Date'")
    return {"id": pid, "lon": _number(lon, "longitude", -180, 180, pid),
            "lat": _number(lat, "latitude", -90, 90, pid)}


def parse_point_option(text: str) -> dict:
    """``--point ID,LON,LAT``."""
    parts = text.split(",")
    if len(parts) != 3:
        raise Refused(f"--point {text!r}: expected ID,LON,LAT")
    return make_point(parts[0], parts[1].strip(), parts[2].strip())


def read_points_file(path: str, id_col: str, x_col: str, y_col: str) -> List[dict]:
    """The points of a comma- or tab-separated file with a header row (the separator is the header's)."""
    try:
        with open(path, "r", encoding="utf-8-sig", newline="") as fh:
            text = fh.read()
    except OSError as e:
        raise Refused(f"cannot read the points file {path}: {e}")
    head = text.split("\n", 1)[0]
    reader = csv.DictReader(io.StringIO(text), delimiter="\t" if "\t" in head else ",")
    names = [(n or "").strip() for n in (reader.fieldnames or [])]
    reader.fieldnames = names
    for col in (id_col, x_col, y_col):
        if col not in names:
            raise Refused(f"the points file has no column {col!r} (it has: {', '.join(names) or 'none'})")
    out = []
    for row in reader:
        if not any((v or "").strip() for v in row.values() if isinstance(v, str)):
            continue
        out.append(make_point(row.get(id_col) or "", (row.get(x_col) or "").strip(), (row.get(y_col) or "").strip()))
    return out


def check_request(sample_id: str, var: str, start: str, end: str, snap_km: float, points: List[dict]) -> Tuple[date, date]:
    """Refuse what no run could answer; returns the two dates."""
    if not _NAME_RE.match(sample_id or "") or sample_id in (".", ".."):
        raise Refused("--id is required and must match [A-Za-z0-9._-]+ (and not be . or ..)")
    if not _NAME_RE.match(var or ""):
        raise Refused("--var is required: a variable and resolution such as runoff_d, from [A-Za-z0-9._-]")
    for what, text in (("--start", start), ("--end", end)):
        if not _DATE_RE.match(text or ""):
            raise Refused(f"{what} must be YYYY-MM-DD (got {text!r})")
    try:
        d0, d1 = date.fromisoformat(start), date.fromisoformat(end)
    except ValueError as e:
        raise Refused(f"--start/--end: {e}")
    if d1 < d0:
        raise Refused(f"--end {end} is before --start {start}")
    if not (isinstance(snap_km, (int, float)) and math.isfinite(snap_km) and snap_km >= 0):
        raise Refused("--snap-km must be a number of kilometres, 0 or more")
    if not points:
        raise Refused("no points: give --point ID,LON,LAT (repeatable) or --points-file")
    if len(points) > SAMPLE_MAX_POINTS:
        raise Refused(f"{len(points)} points is over the limit of {SAMPLE_MAX_POINTS} for one sampling")
    seen, twice = set(), []
    for p in points:
        if p["id"] in seen and p["id"] not in twice:
            twice.append(p["id"])
        seen.add(p["id"])
    if twice:
        raise Refused(f"point ids must be unique; repeated: {', '.join(twice[:10])}")
    return d0, d1


# ── what the run holds ─────────────────────────────────────────────────────────


def read_mt_variables(text: str) -> Tuple[Dict[str, str], List[str]]:
    """``({var_names entry: Time_Series}, [Code_Name, ...])`` of the output records of a run's MT.

    A ``var_names`` entry is the record's ``Code_Name`` without the run's name (``Wyoming_tracking_Post_runoff_d``
    -> ``runoff_d``): found as ``<Var_Name>_<d|m|y>`` where the Code_Name ends so, which does not depend on what
    the run is called. Climatology records are left out: networkTools reads the daily, monthly and yearly files.
    """
    head, _, _ = text.replace("\r", "").partition("\n\n")
    rows = list(csv.reader(io.StringIO(head), delimiter="\t", quoting=csv.QUOTE_NONE))
    if not rows:
        return {}, []
    cols = {name: i for i, name in enumerate(rows[0])}

    def cell(row, name):
        i = cols.get(name)
        return row[i].strip() if i is not None and i < len(row) else ""

    variables: Dict[str, str] = {}
    code_names: List[str] = []
    for row in rows[1:]:
        code, var, series = cell(row, "Code_Name"), cell(row, "Var_Name"), cell(row, "Time_Series")
        if not code or series not in _SUFFIX:
            continue
        code_names.append(code)
        tail = f"{var}_{_SUFFIX[series]}"
        if var and (code == tail or code.endswith("_" + tail)):
            variables[tail] = series
    return variables, code_names


def check_variable(var: str, variables: Dict[str, str], code_names: List[str], run_name: str) -> None:
    """Refuse a ``--var`` the run's MT does not list; a name with the run's name in front gets the right one."""
    if var in variables:
        return
    for prefix in {run_name + "_", *(c[: len(c) - len(v)] for c in code_names for v in variables if c.endswith("_" + v))}:
        if prefix and var.startswith(prefix) and var[len(prefix):] in variables:
            raise Refused(f"--var {var!r} has the run's name in front: use --var {var[len(prefix):]} "
                          "(the variable and resolution only; networkTools does not take the run's name)")
    names = sorted(variables)
    raise Refused(f"--var {var!r} is not an output of this run. Its MT lists: "
                  f"{', '.join(names[:40])}{' ...' if len(names) > 40 else ''}")


def read_run_extent(sim_dir: str, sim_id: str) -> dict:
    """``{"bounds": (west, south, east, north), "periods": {"daily"|"monthly"|"yearly": (first, last)}}`` from the
    run's own files (:mod:`openghm.output.inventory`); needs the ``output`` extra. Raises when it cannot be read."""
    from .output import inventory, netcdf
    from .output.source import FolderSource

    netcdf.require()
    inv = inventory.inventory(FolderSource(sim_dir, run=sim_id))
    grid = inv.get("grid")
    periods = {}
    for res, info in inv["resolutions"].items():
        if res in _SUFFIX and info.get("first"):
            periods[res] = (info["first"], info["last"])
    if grid is None:
        raise OpenghmError("the run's files give no grid")
    b = grid["bounds"]
    return {"bounds": (b["west"], b["south"], b["east"], b["north"]), "periods": periods}


def check_period(resolution: str, periods: dict, d0: date, d1: date) -> None:
    """Refuse a period outside the run's. A monthly file stamps the middle of its month and a yearly one the middle
    of its year, so those compare by month and by year."""
    got = periods.get(resolution)
    if not got:
        return
    first, last = date.fromisoformat(got[0][:10]), date.fromisoformat(got[1][:10])
    key = {"daily": lambda d: d, "monthly": lambda d: (d.year, d.month), "yearly": lambda d: d.year}[resolution]
    if key(d0) < key(first) or key(d1) > key(last):
        raise Refused(f"{d0}..{d1} is not inside the run's {resolution} output, {first}..{last}")


def in_bounds(point: dict, bounds: Tuple[float, float, float, float]) -> bool:
    west, south, east, north = bounds
    return west <= point["lon"] <= east and south <= point["lat"] <= north


# ── the container ──────────────────────────────────────────────────────────────


def _read_sidecar(sim_dir: str) -> dict:
    path = os.path.join(sim_dir, sim.SIDECAR_NAME)
    if not os.path.isfile(path):
        raise OutputMissing(f"no {sim.SIDECAR_NAME} in {sim_dir}: it is not a simulation's work directory")
    try:
        with open(path, "r", encoding="utf-8") as fh:
            data = json.load(fh)
    except (OSError, ValueError) as e:
        raise OpenghmError(f"cannot read {path}: {e}")
    if not isinstance(data, dict):
        raise OpenghmError(f"{path} is not a JSON object")
    return data


def find_sim_id(sim_dir: str, sidecar: dict) -> str:
    """The directory under ``wbm_output/`` that holds the run's files: the sidecar's ``simulation_id`` (what
    ``WBM_dir`` must name), else the only directory there."""
    out = os.path.join(sim_dir, "wbm_output")
    dirs = sorted(d for d in os.listdir(out) if os.path.isdir(os.path.join(out, d))) if os.path.isdir(out) else []
    if not dirs:
        raise OutputMissing(f"{out} holds no run: the simulation wrote no output, or its files were purged")
    wanted = str(sidecar.get("simulation_id") or "")
    if wanted in dirs:
        return wanted
    if len(dirs) == 1:
        return dirs[0]
    raise OutputMissing(f"{out} holds several runs ({', '.join(dirs)}) and none is named {wanted!r}")


def resolve_container(sidecar: dict, config, *, sif: Optional[str], check: bool) -> Tuple[str, str, List[str]]:
    """``(image, code root, model input cache root)`` the run used, from what ``simulation.json`` recorded
    (rule 2): the spool plan holds the image and the code mounts of a ``--spool cache`` run; a run without one
    is resolved as ``sim run`` would, from its snapshot or its code version."""
    plan = sidecar.get("spool_plan") if isinstance(sidecar.get("spool_plan"), dict) else None
    code_root = None
    if plan:
        for host, container in plan.get("eval_mounts") or []:
            if container == "/wbm/model":
                code_root = posixpath.dirname(host.rstrip("/"))
    image = sif or (plan or {}).get("image")
    if not code_root or not image:
        if sidecar.get("snapshot_path"):
            snap = str(sidecar["snapshot_path"])
            code_root = code_root or snap
            if not image:
                image = sim._pinned_image(config, sim.load_metadata(snap), snap, check=check)
        elif isinstance(sidecar.get("code"), dict):
            name, version = str(sidecar["code"].get("name")), str(sidecar["code"].get("version"))
            code_root = code_root or os.path.abspath(config.code_path(name, version))
            if not image:
                basis = sim.resolve_code_basis(f"{name}/{version}", config, check=False)
                image = sim._code_image(config, basis, check=check)[0]
        else:
            raise OpenghmError("simulation.json names neither a snapshot nor a code version: "
                               "the code the run used cannot be found")
    paths = [str(p) for p in sidecar.get("model_input_paths") or []]
    cache_root = posixpath.dirname(paths[0].rstrip("/")) if paths else config.model_input_root()
    return image, code_root, cache_root


def _code_version_of(sidecar: dict, code_root: str) -> str:
    """The code version the run used, for messages: the sidecar's ``code.version``, else the snapshot's
    ``uses.modelCode.version``, else the code root's own name."""
    code = sidecar.get("code")
    if isinstance(code, dict) and code.get("version"):
        return str(code["version"])
    try:
        version = ((sim.load_metadata(code_root).get("uses") or {}).get("modelCode") or {}).get("version")
    except Exception:  # noqa: BLE001 - only a name for a message
        version = None
    return str(version or posixpath.basename(code_root.rstrip("/")))


def check_code_has_site_data(sidecar: dict, code_root: str) -> None:
    """Point sampling needs ``<code root>/utilities/networkTools`` to know the ``wbm_site_data`` job. The
    file is the rule: older code versions have a networkTools without it, or none at all."""
    path = posixpath.join(code_root, "utilities", "networkTools")
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as fh:
            found = "wbm_site_data" in fh.read()
    except OSError:
        found = False
    if not found:
        raise Refused(f"point sampling needs a run made with WBM 26.10.0 or later; this run used code "
                      f"{_code_version_of(sidecar, code_root)}, whose utilities/networkTools has no wbm_site_data job")


def build_init(sim_id: str, var: str, start: str, end: str, snap_km: float) -> str:
    """The ``wbm_site_data`` init: exactly the keys ADR 0060 lists. The container sees the run's output at
    ``/wbm/wbm_output`` and the sampling's own folder at ``/work``."""
    return (
        "{\n"
        "  wbm_site_data => {\n"
        f"\tWBM_dir\t\t=> '/wbm/wbm_output/{sim_id}',\n"
        f"\tvar_names\t=> '{var}',\n"
        "\tfile_base_out\t=> '/work/raw/series',\n"
        f"\tpoints_file\t=> '/work/{POINTS_STEM}.csv',\n"
        "\tpoints_ID\t=> 'ID',\n"
        "\tpoints_X\t=> 'Lon',\n"
        "\tpoints_Y\t=> 'Lat',\n"
        f"\tstart_date\t=> '{start}',\n"
        f"\tend_date\t=> '{end}',\n"
        f"\tsnap_distance\t=> {snap_km:g}\n"
        "  },\n"
        "}\n"
    )


def build_argv(ctx: RuntimeContext, sim_dir: str, sim_id: str, code_root: str, cache_root: str,
               folder: str, inline_src: Optional[str]) -> List[str]:
    """The container exec of networkTools: the mounts of the run itself (read-only), a writable copy of
    ``_Inline`` (:data:`openghm.sim.INLINE_BIND`) and the sampling's folder at ``/work``. Singularity and
    apptainer run contained and with a clean environment (``-c -e``), as measured."""
    view = posixpath.join(sim_dir, "data")
    mounts = [
        Mount(posixpath.join(sim_dir, "wbm_output"), "/wbm/wbm_output", True),
        Mount(view, "/wbm/data", True),
        Mount(posixpath.join(view, "data_init"), "/wbm/data_init", True),
        Mount(cache_root, cache_root, True),                 # the links of the data view are absolute
        Mount(posixpath.join(code_root, "utilities"), "/wbm/utilities", True),
        *[m for m in sim._optional_code_mounts(code_root) if m.container == "/wbm/lib_dir"],
        Mount(posixpath.join(code_root, "model"), "/wbm/model", True),   # RIMS.conf; without it RIMS.pm dies
        *([Mount(posixpath.join(folder, "_inline"), sim.INLINE_BIND, False)] if inline_src else []),
        Mount(folder, "/work", False),
    ]
    argv = sim._wbm_exec_argv(ctx, mounts, ["perl", "/wbm/utilities/networkTools", "/work/networktools.init"],
                              inline=inline_src is not None)
    if ctx.runtime != "docker":
        argv[2:2] = ["-c", "-e"]
    return argv


# ── reading what networkTools wrote ────────────────────────────────────────────


def read_series(path: str) -> Tuple[List[str], List[List[str]]]:
    """``(ids, rows)`` of the tab-separated series: ``rows`` hold the date and then one text per id, as written."""
    with open(path, "r", encoding="utf-8", newline="") as fh:
        lines = [ln.rstrip("\r\n") for ln in fh if ln.strip()]
    if not lines:
        return [], []
    head = lines[0].split("\t")
    ids = [h.strip() for h in head[1:]]
    return ids, [ln.split("\t") for ln in lines[1:]]


def read_snaps(path: str) -> Dict[str, Tuple[str, str]]:
    """``{Site_ID: (Snap_Lon, Snap_Lat)}`` of the snap table (tab-separated). Its ``Lon``, ``Lat`` and
    ``Snap_Dist`` columns are not read: they are shifted when a point was dropped."""
    out: Dict[str, Tuple[str, str]] = {}
    with open(path, "r", encoding="utf-8", newline="") as fh:
        reader = csv.DictReader(fh, delimiter="\t")
        for row in reader:
            sid = (row.get("Site_ID") or "").strip()
            lon, lat = (row.get("Snap_Lon") or "").strip(), (row.get("Snap_Lat") or "").strip()
            if sid and lon and lat:
                out[sid] = (lon, lat)
    return out


def haversine_km(lon1: float, lat1: float, lon2: float, lat2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    a = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    return 2 * _EARTH_KM * math.asin(min(1.0, math.sqrt(a)))


def _daily_gaps(rows: List[List[str]], d0: date, d1: date) -> List[str]:
    have = {r[0].strip() for r in rows if r}
    gaps, d = [], d0
    while d <= d1:
        if d.isoformat() not in have:
            gaps.append(d.isoformat())
        d += timedelta(days=1)
    return gaps


# ── writing ────────────────────────────────────────────────────────────────────


def _write_text(path: str, text: str) -> None:
    with open(path, "w", encoding="utf-8", newline="") as fh:
        fh.write(text)


def _csv_text(rows: List[List[str]]) -> str:
    buf = io.StringIO()
    csv.writer(buf, lineterminator="\n").writerows(rows)
    return buf.getvalue()


def _write_json_atomic(path: str, data: dict) -> str:
    text = json.dumps(data, indent=2) + "\n"
    tmp = path + ".tmp"
    _write_text(tmp, text)
    os.replace(tmp, path)
    return text


def _tail(path: str) -> List[str]:
    return post_processing._tail(path, TAIL_LINES)


def _num(text: Optional[str]) -> Optional[float]:
    try:
        return float(text) if text not in (None, "") else None
    except ValueError:
        return None


# ── the command ────────────────────────────────────────────────────────────────


def run_sample(
    sim_dir: str, *, sample_id: str, var: str, start: str, end: str, snap_km: float, points: List[dict],
    config, runtime: Optional[str] = None, sif: Optional[str] = None, dry_run: bool = False, force: bool = False,
    runner: Optional[Runner] = None,
) -> Tuple[dict, int]:
    """Sample ``var`` at ``points`` in the run at ``sim_dir``. Returns ``(record, exit code)``: the record is
    ``result.json``'s content (or the plan, with ``dry_run``). Raises :class:`Refused` (exit 2) before anything
    is written, :class:`OutputMissing` (exit 3) when the run's output is not there."""
    sim_dir = os.path.abspath(os.path.expanduser(sim_dir))
    d0, d1 = check_request(sample_id, var, start, end, snap_km, points)
    sidecar = _read_sidecar(sim_dir)
    sim_id = find_sim_id(sim_dir, sidecar)
    problems: List[str] = []

    # what the run holds: the MT says which variables, the files say the grid and the period
    run_out = os.path.join(sim_dir, "wbm_output", sim_id)
    mt_names = sorted(n for n in os.listdir(run_out) if n.endswith(".MT.csv"))
    mt_name = f"{sim_id}.MT.csv" if f"{sim_id}.MT.csv" in mt_names else (mt_names[0] if len(mt_names) == 1 else None)
    resolution = _RESOLUTION.get(var.rsplit("_", 1)[-1])
    if mt_name is None:
        problems.append("the run has no single .MT.csv, so the variable was not checked against it")
    else:
        with open(os.path.join(run_out, mt_name), "r", encoding="utf-8", errors="replace") as fh:
            variables, code_names = read_mt_variables(fh.read())
        check_variable(var, variables, code_names, mt_name[: -len(".MT.csv")])
        resolution = _RESOLUTION[_SUFFIX[variables[var]]]
    bounds = None
    try:
        extent = read_run_extent(sim_dir, sim_id)
        bounds = extent["bounds"]
        if resolution:
            check_period(resolution, extent["periods"], d0, d1)
    except Refused:
        raise
    except Exception as e:  # noqa: BLE001 - the extra is missing, or a file cannot be read: skip the two checks
        problems.append(f"the run's grid and period could not be read ({e}); points outside the grid and a "
                        "period outside the run's are not checked before running")

    inside = [p for p in points if bounds is None or in_bounds(p, bounds)]
    folder = os.path.join(sim_dir, TOOLS_DIR, sample_id)
    result_path = os.path.join(folder, RESULT_NAME)
    if os.path.exists(result_path) and not force and not dry_run:
        raise Refused(f"{result_path} exists: this sampling id is taken (--force replaces it)")

    cfg_runtime = runtime or config.runtime
    image, code_root, cache_root = resolve_container(
        sidecar, config, sif=sif, check=not dry_run)
    check_code_has_site_data(sidecar, code_root)
    inline_src = next((p for p in (os.path.join(sim_dir, sim.INLINE_DIR_NAME),
                                   posixpath.join(code_root, "model", sim.INLINE_DIR_NAME)) if os.path.isdir(p)), None)
    ctx = RuntimeContext(runtime=cfg_runtime, image=image)
    argv = build_argv(ctx, sim_dir, sim_id, code_root, cache_root, folder, inline_src)
    init = build_init(sim_id, var, start, end, snap_km)

    request = {"id": sample_id, "var": var, "start": start, "end": end, "snap_km": snap_km, "points": points}
    if dry_run:
        return {"dry_run": True, "id": sample_id, "folder": folder, "request": request, "init": init,
                "input_points": [p["id"] for p in inside], "outside_grid": [p["id"] for p in points if p not in inside],
                "argv": argv, "command": display_command(argv), "problems": problems}, 0
    if not os.path.isfile(image):
        raise Refused(f"image not found: {image}")
    for sub in ("utilities", "model"):
        if not os.path.isdir(posixpath.join(code_root, sub)):
            raise Refused(f"code not found: {posixpath.join(code_root, sub)}")

    if os.path.isdir(folder):
        shutil.rmtree(folder)            # an earlier attempt that never wrote result.json, or --force
    os.makedirs(os.path.join(folder, "raw"))
    started = time.monotonic()
    try:
        record, code = _sample_in_folder(
            folder, request, inside, init, argv, inline_src, var, d0, d1, resolution, snap_km, problems,
            runner or _run_logged)
    except Exception as e:  # noqa: BLE001 - whatever it was, the folder must say so, not stop half-way
        record = _record(request, points, {}, False, None, round(time.monotonic() - started, 1),
                         problems + [f"openghm could not finish the sampling: {type(e).__name__}: {e}"],
                         _tail(os.path.join(folder, "networktools.log")), None)
        code = 1
    finally:
        shutil.rmtree(os.path.join(folder, "_inline"), ignore_errors=True)
    _write_json_atomic(result_path, record)
    return record, code


def _sample_in_folder(folder, request, inside, init, argv, inline_src, var, d0, d1, resolution, snap_km,
                      problems, runner) -> Tuple[dict, int]:
    points = request["points"]
    _write_text(os.path.join(folder, "request.json"), json.dumps(request, indent=2) + "\n")
    _write_text(os.path.join(folder, "networktools.init"), init)
    log_path = os.path.join(folder, "networktools.log")
    status: Dict[str, dict] = {p["id"]: {"status": "outside"} for p in points if p not in inside}
    if not inside:
        _write_text(log_path, "")
        problems = problems + ["none of the points is inside the run's grid"]
        record = _record(request, points, status, False, None, 0.0, problems, [], None)
        _write_text(os.path.join(folder, "points.csv"), _points_csv(record["points"]))
        return record, 1
    _write_text(os.path.join(folder, f"{POINTS_STEM}.csv"),
                _csv_text([["ID", "Lon", "Lat"], *[[p["id"], repr(p["lon"]), repr(p["lat"])] for p in inside]]))
    if inline_src:
        shutil.copytree(inline_src, os.path.join(folder, "_inline"), symlinks=True)

    started = time.monotonic()
    exit_code = runner(argv, log_path)
    seconds = round(time.monotonic() - started, 1)
    tail = _tail(log_path)

    series_path = os.path.join(folder, "raw", f"series_{var}.csv")
    ids: List[str] = []
    rows: List[List[str]] = []
    read = False                     # the series was read: a point missing from it was dropped by networkTools
    ok = exit_code == 0
    if exit_code != 0:
        problems = problems + [f"networkTools exited with code {exit_code}" + (f": {tail[0]}" if tail else "")]
    elif not os.path.isfile(series_path):
        ok = False
        problems = problems + [f"networkTools wrote no {os.path.basename(series_path)}"]
    else:
        ids, rows = read_series(series_path)
        read = True
        if not ids:
            ok = False
            problems = problems + ["the series has no point column: none of the points is on the model's river network"]
        elif resolution == "daily":
            gaps = _daily_gaps(rows, d0, d1)
            if gaps:
                ok = False
                problems = problems + [f"the series lacks {len(gaps)} of the requested days (first: {gaps[0]})"]
        elif not rows:
            ok = False
            problems = problems + ["the series has no rows"]
    snaps: Dict[str, Tuple[str, str]] = {}
    # networkTools names the table after the points file it was given: `<points file stem>_snap.csv`
    # (measured on Anvil: `input_points_snap.csv` for `input_points.csv`)
    snap_path = os.path.join(folder, "raw", f"{POINTS_STEM}_snap.csv")
    if snap_km > 0 and ok:
        if os.path.isfile(snap_path):
            snaps = read_snaps(snap_path)
        else:
            problems = problems + ["snap distance was asked for but networkTools wrote no snap table (" + f"{POINTS_STEM}_snap.csv" + ")"]
    cols = {pid: i + 1 for i, pid in enumerate(ids)}
    for p in inside:
        if p["id"] not in cols:
            # no series to look in (networkTools failed): the point was not answered, not outside
            status[p["id"]] = {"status": "outside" if read else "no_data"}
            continue
        values = [r[cols[p["id"]]].strip() if cols[p["id"]] < len(r) else "" for r in rows]
        entry = {"status": "ok" if any(values) else "no_data"}
        if p["id"] in snaps:
            lon, lat = snaps[p["id"]]
            if _num(lon) is not None and _num(lat) is not None:
                entry.update(snap_lon=lon, snap_lat=lat,
                             snap_km=round(haversine_km(p["lon"], p["lat"], float(lon), float(lat)), 3))
        elif snap_km > 0:
            problems = problems + [f"networkTools gave no snap position for point {p['id']}"]
        status[p["id"]] = entry
    lost = [p["id"] for p in inside if status[p["id"]]["status"] == "outside"]
    if lost and read:
        problems = problems + [f"not on the model's river network or domain, so left out by networkTools: {', '.join(lost[:20])}"
                               f"{' ...' if len(lost) > 20 else ''}"]
    if not any(s["status"] != "outside" for s in status.values()):
        ok = False
        if ids:
            problems = problems + ["every point is outside the model's grid or river network: nothing to sample"]

    series_file = None
    if ok:
        _write_text(os.path.join(folder, "series.csv"),
                    _csv_text([["date", *ids], *rows]))
        series_file = "series.csv"
    record = _record(request, points, status, ok, series_file, seconds, problems, tail, exit_code)
    _write_text(os.path.join(folder, "points.csv"), _points_csv(record["points"]))
    return record, 0 if ok else 1


def _points_csv(points: List[dict]) -> str:
    def text(v):
        return "" if v is None else str(v)

    return _csv_text([["id", "lon", "lat", "status", "snap_lon", "snap_lat", "snap_km"],
                      *[[p["id"], p["lon"], p["lat"], p["status"], text(p["snap_lon"]), text(p["snap_lat"]),
                         text(p["snap_km"])] for p in points]])


def _record(request, points, status, ok, series_file, seconds, problems, tail, exit_code) -> dict:
    out = []
    for p in points:
        s = status.get(p["id"], {"status": "outside"})
        out.append({"id": p["id"], "lon": p["lon"], "lat": p["lat"], "status": s["status"],
                    "snap_lon": _num(s.get("snap_lon")), "snap_lat": _num(s.get("snap_lat")),
                    "snap_km": s.get("snap_km")})
    counts = {"asked": len(out)}
    for name in ("ok", "outside", "no_data"):
        counts[name] = sum(1 for p in out if p["status"] == name)
    return {
        "ok": bool(ok),
        "request": {"id": request["id"], "var": request["var"], "start": request["start"], "end": request["end"],
                    "snap_km": request["snap_km"], "points": len(points)},
        "points": out, "counts": counts, "series_file": series_file, "seconds": seconds,
        "problems": problems, "tail": tail[-TAIL_LINES:], "exit_code": exit_code,
    }


def describe(record: dict) -> List[str]:
    """The record as lines for a terminal."""
    if record.get("dry_run"):
        return [f"folder: {record['folder']}", "", record["init"].rstrip(), "", record["command"]]
    c = record["counts"]
    lines = [f"point sampling {record['request']['id']}: {'done' if record['ok'] else 'FAILED'} in {record['seconds']} s; "
             f"{c['ok']} of {c['asked']} points sampled, {c['outside']} outside"
             + (f", {c['no_data']} without data" if c["no_data"] else "")]
    for p in record["problems"]:
        lines.append(f"  problem: {p}")
    if not record["ok"]:
        lines += [f"  | {ln}" for ln in record["tail"][-10:]]
    return lines
