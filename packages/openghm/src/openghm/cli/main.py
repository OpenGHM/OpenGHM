"""openghm CLI — thin Click frontend over the UI-agnostic core.

Parse flags → call a core builder → run/dry-run → present. Click owns the flag
contract; the core owns command construction; ``render`` presents the result.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable, List, Optional, Tuple

import click

from .. import continuation, post_processing
from ..config import load_config
from ..errors import OpenghmError, OutputMissing
from ..mounts import DataMountSpec
from ..network import build_network
from ..run import run_command, stage_files
from ..runtime import RuntimeContext
from ..sim import (
    SIDECAR_NAME, SubmitOptions, build_submit, build_run, post_processing_requested, record_exit_code, sidecar_path,
    parse_slurm_job_id, record_slurm_job_id,
    list_simulations, find_simulation, resolve_job_id,
    build_sacct_argv, parse_sacct, sacct_primary,
    build_scancel_argv, slurm_log_path, tail_lines,
)
from ..spatial import SpatialOptions, build_spatial
from ..spool import (
    describe_prune, describe_status, harvest, has, plan_from_sim_dir, prepare, prune, run_cached, status, variant,
)
from ..temporal import TemporalOptions, build_temporal
from ..network import NetworkOptions
from ..types import BuiltCommand
from ..wbm_init import Changes, load_changes
from .render import (
    present, present_sim_list, present_sim_status, present_sim_logs, present_sim_cancel,
)

VERSION = "0.2.0"


# ---- option parsers ---------------------------------------------------------


def _parse_mount(ctx, param, value) -> List[DataMountSpec]:
    out: List[DataMountSpec] = []
    for v in value:
        i = v.find("=")
        if i <= 0:
            raise click.BadParameter("--mount expects NAME=DIR")
        out.append(DataMountSpec(v[:i], v[i + 1 :]))
    return out


def _parse_ids(ctx, param, value) -> List[int]:
    out: List[int] = []
    for chunk in value:
        for s in chunk.split(","):
            s = s.strip()
            if not s:
                continue
            try:
                out.append(int(s))
            except ValueError:
                raise click.BadParameter(f"bad id: {s}")
    return out


# ---- shared option groups ---------------------------------------------------


def common_options(f):
    """Options common to every command (runtime, mounts, output mode)."""
    options = [
        click.option("--config", "config_path", default=None, metavar="PATH",
                     help="config file (default: ~/.openghm/config.toml)"),
        click.option("--runtime", type=click.Choice(["singularity", "apptainer", "docker"]),
                     default=None, help="container runtime"),
        click.option("--sif", default=None, metavar="PATH",
                     help="SIF path (or docker image) override"),
        click.option("--mount", "mounts", multiple=True, metavar="NAME=DIR",
                     callback=_parse_mount, help="bind DIR as /data/NAME (repeatable)"),
        click.option("--work", default=None, metavar="DIR",
                     help="bind DIR as /work (outputs + generated files)"),
        click.option("--dry-run", "dry_run", is_flag=True,
                     help="print the generated command without running it"),
        click.option("-v", "--verbose", is_flag=True,
                     help="verbose (passes -v into the wrapped script)"),
        click.option("--json", "as_json", is_flag=True, help="machine-readable JSON output"),
    ]
    for opt in reversed(options):
        f = opt(f)
    return f


def output_options(f):
    """Runtime/output options shared by ``sim submit`` (no data mounts / --work)."""
    options = [
        click.option("--config", "config_path", default=None, metavar="PATH",
                     help="config file (default: ~/.openghm/config.toml)"),
        click.option("--runtime", type=click.Choice(["singularity", "apptainer", "docker"]),
                     default=None, help="container runtime"),
        click.option("--sif", default=None, metavar="PATH",
                     help="WBM SIF path override (default: the image the snapshot pins, from sif_dir)"),
        click.option("--spool", type=click.Choice(["cache", "fresh"]), default="cache",
                     show_default=True,
                     help="cache: a per-simulation spool linked to the shared spool cache and "
                          "harvested into it; fresh: an empty per-simulation spool, nothing shared"),
        click.option("--dry-run", "dry_run", is_flag=True,
                     help="print the generated init/sbatch script without submitting"),
        click.option("-v", "--verbose", is_flag=True,
                     help="verbose (passes -v into wbm.pl)"),
        click.option("--json", "as_json", is_flag=True, help="machine-readable JSON output"),
    ]
    for opt in reversed(options):
        f = opt(f)
    return f


def changes_option(f):
    """``--changes PATH``, shared by ``sim submit``, ``sim run`` and ``spool variant``: the init edits."""
    return click.option(
        "--changes", "changes_path", default=None, metavar="PATH",
        help="JSON file of edits to the snapshot's init: {\"code_version\": \"<the snapshot's WBM version>\", "
             "\"set\": {\"Key.Path\": value}, \"unset\": [\"Key.Path\"], \"forks\": [{\"from\": \"/wbm/data_init/x.init\", "
             "\"to\": \"/wbm/wbm_init/datasets/x__1.init\", \"set\": {\"Var_Scale\": 1.1}}]}; a key path is names "
             "joined by dots, one per nested block (MT_Code_Name.Run_End); a fork is a copy of a data .init",
    )(f)


def _model_input_option(f):
    """``--model-input ID`` (repeatable), for ``sim run``: the model inputs this run reads."""
    return click.option(
        "--model-input", "model_input_ids", multiple=True, metavar="ID",
        help="a model input (64 hexadecimal digits) to run with, instead of the snapshot's "
             "uses.modelInputs; repeat it for several, in order (the first holds a file two share). "
             "Each is looked up in model_input_dir, and the same checks apply: every path the init names "
             "is in one of them and overlaps agree",
    )(f)


def _load_changes(path: Optional[str]) -> Optional[Changes]:
    """The ``--changes`` file, or ``None`` when the option was not given."""
    return load_changes(path) if path else None


def manage_options(f):
    """Options shared by the ``sim`` management commands (list/status/logs/cancel)."""
    options = [
        click.option("--config", "config_path", default=None, metavar="PATH",
                     help="config file (default: ~/.openghm/config.toml)"),
        click.option("--output-base", "output_base", default=None, metavar="DIR",
                     help="per-sim work/output root to search (default: config)"),
        click.option("--json", "as_json", is_flag=True, help="machine-readable JSON output"),
    ]
    for opt in reversed(options):
        f = opt(f)
    return f


def _output_base(p: dict) -> str:
    """Resolve the per-sim root: ``--output-base`` overrides the config default."""
    return p["output_base"] or load_config(path=p["config_path"]).config.output_base


def network_init_options(f):
    options = [
        click.option("--net", default=None, metavar="FILE", help="input network file (Net_file)"),
        click.option("--basin-id", "basin_id", default=None, metavar="FILE",
                     help="basin ID file (basinID_file)"),
        click.option("--output", default=None, metavar="FILE", help="output file"),
        click.option("--lon-min", "lon_min", type=float, default=None, help="rectangle lonMin"),
        click.option("--lon-max", "lon_max", type=float, default=None, help="rectangle lonMax"),
        click.option("--lat-min", "lat_min", type=float, default=None, help="rectangle latMin"),
        click.option("--lat-max", "lat_max", type=float, default=None, help="rectangle latMax"),
        click.option("--trim-nodata", "trim_nodata", is_flag=True, help="trim nodata margins"),
        click.option("--init", default=None, metavar="FILE",
                     help="use an existing init file verbatim"),
    ]
    for opt in reversed(options):
        f = opt(f)
    return f


# ---- dispatch ---------------------------------------------------------------


def _dispatch(label: str, build_fn: Callable[[RuntimeContext], BuiltCommand], p: dict) -> None:
    try:
        ctx = RuntimeContext.from_config(
            load_config(path=p["config_path"]).config,
            runtime=p.get("runtime"),
            sif=p.get("sif"),
        )
        built = build_fn(ctx)
        result = run_command(built, dry_run=p["dry_run"], capture=p["as_json"])
    except OpenghmError as e:
        click.echo(f"openghm: {e}", err=True)
        raise SystemExit(2)
    present(label, ctx, built, result, as_json=p["as_json"])
    if not result.dry_run and result.exit_code:
        raise SystemExit(result.exit_code)


# ---- program ----------------------------------------------------------------


@click.group(context_settings={"help_option_names": ["-h", "--help"]})
@click.version_option(VERSION, "--version", message="%(version)s")
def cli() -> None:
    """WBM toolkit for Anvil HPC (wraps the WBM tools-lite container)."""


@cli.group("network")
def network_group() -> None:
    """clip / subset a flow-direction network (networkTools)."""


@network_group.command("preclip")
@network_init_options
@click.option("--no-truncation-check", "no_truncation_check", is_flag=True,
              help="skip the preclip truncation check")
@common_options
def preclip_cmd(**p) -> None:
    """rectangular clip (networkTools job #1)"""
    opts = NetworkOptions(
        net=p["net"], basin_id=p["basin_id"], output=p["output"],
        lon_min=p["lon_min"], lon_max=p["lon_max"], lat_min=p["lat_min"], lat_max=p["lat_max"],
        trim_nodata=p["trim_nodata"], init=p["init"],
        truncation_check=False if p["no_truncation_check"] else None,
        verbose=p["verbose"], work=p["work"], mounts=p["mounts"],
    )
    _dispatch("network preclip", lambda c: build_network("preclip", opts, c), p)


@network_group.command("subset")
@network_init_options
@click.option("--shapefile", default=None, metavar="FILE", help="shapefile for subsetting (polygon.file)")
@click.option("--id-field", "id_field", default=None, metavar="NAME",
              help="shapefile attribute for polygon IDs (polygon.shp_var)")
@click.option("--ids", "ids", multiple=True, metavar="ID,...", callback=_parse_ids,
              help="one or more polygon IDs")
@click.option("--proj", default=None, help="projection (default epsg:4326)")
@click.option("--inscribe", is_flag=True, help="inscribe polygon")
@click.option("--continuous", is_flag=True, help="continuous polygon")
@common_options
def subset_cmd(**p) -> None:
    """basin/polygon subset (networkTools job #2)"""
    opts = NetworkOptions(
        net=p["net"], basin_id=p["basin_id"], output=p["output"],
        lon_min=p["lon_min"], lon_max=p["lon_max"], lat_min=p["lat_min"], lat_max=p["lat_max"],
        shapefile=p["shapefile"], id_field=p["id_field"], ids=list(p["ids"]),
        proj=p["proj"], trim_nodata=p["trim_nodata"], inscribe=p["inscribe"],
        continuous=p["continuous"], init=p["init"],
        verbose=p["verbose"], work=p["work"], mounts=p["mounts"],
    )
    _dispatch("network subset", lambda c: build_network("subset", opts, c), p)


@cli.command("spatial")
@click.option("--mt", required=True, metavar="FILE", help="Magic Table CSV (required)")
@click.option("--data", "data_code", required=True, metavar="CODE", help="dataset code (DATA_CODE)")
@click.option("--mask", "mask_code", required=True, metavar="CODE", help="mask code(s) MASK[+MASK2+...]")
@click.option("--output", default=None, metavar="FILE", help="output NetCDF file")
@click.option("--key-file", "key_file", default=None, metavar="FILE",
              help="mask cache .msk (auto-defaults under /work)")
@click.option("--start", default=None, help="start date YYYY-MM-DD")
@click.option("--end", default=None, help="end date YYYY-MM-DD")
@click.option("--method", type=click.Choice(["mean", "sum"]), default="mean", help="aggregation")
@click.option("--weight", type=float, default=None, help="constant weight, no area weighting (-na)")
@click.option("--mask-res", "mask_res", type=float, default=None,
              help="pixel resolution for vector masks (-tr)")
@click.option("--out-type", "out_type", default=None, help="output data type (byte|short|long|float|double)")
@click.option("--scale", type=float, default=None, help="scale for unit conversion (-scl)")
@click.option("--offset", type=float, default=None, help="offset for unit conversion (-off)")
@click.option("--metadata", default=None, help="override MT metadata NAME:UNITS:FORMAT")
@click.option("--remove", is_flag=True, help="remove existing output before run (-rm)")
@click.option("--remove-mask", "remove_mask", is_flag=True, help="remove mask mapping file (-rmsk)")
@click.option("--remove-records", "remove_records", type=int, default=None,
              help="remove N trailing records (-rr)")
@click.option("--zero-id", "zero_id", is_flag=True, help="allow polygon ID = 0 (-z)")
@common_options
def spatial_cmd(**p) -> None:
    """area-weighted spatial aggregation over a mask"""
    opts = SpatialOptions(
        mt=p["mt"], data_code=p["data_code"], mask_code=p["mask_code"],
        output=p["output"], key_file=p["key_file"], start=p["start"], end=p["end"],
        method=p["method"], weight=p["weight"], mask_res=p["mask_res"],
        out_type=p["out_type"], scale=p["scale"], offset=p["offset"], metadata=p["metadata"],
        remove=p["remove"], remove_mask=p["remove_mask"], remove_records=p["remove_records"],
        zero_id=p["zero_id"], verbose=p["verbose"], work=p["work"], mounts=p["mounts"],
    )
    _dispatch("spatial", lambda c: build_spatial(opts, c), p)


@cli.command("temporal")
@click.option("--mt", required=True, metavar="FILE", help="Magic Table CSV (required)")
@click.option("--src", "src_code", required=True, metavar="CODE", help="source dataset code (SRC_DATA_CODE)")
@click.option("--dst", "dst_code", required=True, metavar="CODE", help="destination dataset code (DST_DATA_CODE)")
@click.option("--start", default=None, help="start date YYYY-MM-DD")
@click.option("--end", default=None, help="end date YYYY-MM-DD")
@click.option("--method", type=click.Choice(["mean", "sum", "category"]), default=None, help="aggregation")
@click.option("--scale", type=float, default=None, help="scale output data (-so SCALE _)")
@click.option("--offset", type=float, default=None, help="offset output data (-so _ OFFSET)")
@click.option("--out-type", "out_type", default=None, help="output data type (byte|short|long|float|double)")
@click.option("--patch", type=float, default=None, help="patch nodata with VALUE (-p)")
@click.option("--metadata", default=None, help="override MT metadata NAME:UNITS:FORMAT")
@click.option("--remove", is_flag=True, help="remove existing output before run (-rm)")
@click.option("--remove-records", "remove_records", type=int, default=None,
              help="remove N trailing records (-rr)")
@click.option("--trim", is_flag=True, help="discard incomplete start/end records (-trim)")
@click.option("--push-dates", "push_dates", is_flag=True, help="overwrite destination dates (-pd)")
@click.option("--no-datacube-check", "no_datacube_check", is_flag=True,
              help="skip DataCube field check in MT (-ndc)")
@click.option("--nc3", is_flag=True, help="output classic NetCDF v3 format")
@common_options
def temporal_cmd(**p) -> None:
    """temporal aggregation, monthly → yearly"""
    opts = TemporalOptions(
        mt=p["mt"], src_code=p["src_code"], dst_code=p["dst_code"],
        start=p["start"], end=p["end"], method=p["method"],
        scale=p["scale"], offset=p["offset"], out_type=p["out_type"], patch=p["patch"],
        metadata=p["metadata"], remove=p["remove"], remove_records=p["remove_records"],
        trim=p["trim"], push_dates=p["push_dates"], no_datacube_check=p["no_datacube_check"],
        nc3=p["nc3"], verbose=p["verbose"], work=p["work"], mounts=p["mounts"],
    )
    _dispatch("temporal", lambda c: build_temporal(opts, c), p)


@cli.group("sim")
def sim_group() -> None:
    """run WBM model simulations — locally (run) or on SLURM (submit)."""


@sim_group.command("submit")
@click.argument("path", default=".", metavar="[PATH]")
@click.option("--id", "sim_id", required=True, metavar="SIM_ID",
              help="unique simulation ID (per-sim work/output paths)")
@click.option("--cores", type=int, default=None, help="SLURM cpus-per-task (default: metadata)")
@click.option("--walltime", default=None, metavar="HH:MM:SS", help="SLURM --time (default: metadata, plus its post-processing time "
                   "when the run post-processes)")
@click.option("--account", default=None, help="SLURM account (default: config)")
@click.option("--partition", default=None, help="SLURM partition (default: config)")
@click.option("--output-base", "output_base", default=None, metavar="DIR",
              help="per-sim work/output root (default: config)")
@changes_option
@click.option("--user-info", "user_info", default=None,
              help="submitter info recorded in simulation.json (provenance only)")
@output_options
def sim_submit_cmd(**p) -> None:
    """submit a snapshot folder (default: current directory) as a WBM SLURM job"""
    opts = SubmitOptions(
        snapshot_dir=p["path"], simulation_id=p["sim_id"],
        cores=p["cores"], walltime=p["walltime"], account=p["account"],
        partition=p["partition"], output_base=p["output_base"], spool=p["spool"],
        user_info=p["user_info"], verbose=p["verbose"],
    )
    now = None if p["dry_run"] else datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    try:
        opts.changes = _load_changes(p["changes_path"])
        cfg = load_config(path=p["config_path"]).config
        ctx, built = build_submit(opts, cfg, runtime=p.get("runtime"), sif=p.get("sif"), now=now,
                                  check_assets=not p["dry_run"])
        # Capture sbatch stdout on a real submit so we can record the SLURM job ID.
        result = run_command(built, dry_run=p["dry_run"], capture=p["as_json"] or not p["dry_run"])
    except OpenghmError as e:
        click.echo(f"openghm: {e}", err=True)
        raise SystemExit(2)
    if not result.dry_run and result.exit_code == 0:
        job_id = parse_slurm_job_id(result.stdout)
        if job_id:
            record_slurm_job_id(built, job_id)
    present("sim submit", ctx, built, result, as_json=p["as_json"])
    if not result.dry_run and result.exit_code:
        raise SystemExit(result.exit_code)


@sim_group.command("run")
@click.argument("path", default=None, required=False, metavar="[PATH]")
@click.option("--code", "code", default=None, metavar="wbm/VERSION",
              help="run a published WBM code version with no snapshot (ADR 0050), instead of PATH: needs "
                   "--model-input, --cores, --walltime and --changes with \"base\": \"empty\"; the code is the "
                   "one `openghm code fetch` put in the code cache, the image the one the version pins "
                   "(`openghm code set-container`)")
@click.option("--id", "sim_id", required=True, metavar="SIM_ID",
              help="unique simulation ID (per-sim work/output paths)")
@click.option("--cores", type=int, default=None,
              help="cores the run holds, recorded in simulation.json (default: the metadata's "
                   "recommendedCompute.cores; required with --code)")
@click.option("--output-base", "output_base", default=None, metavar="DIR",
              help="per-sim work/output root (default: config)")
@click.option("--walltime", default=None, metavar="TIME",
              help="how long this run may last, as SLURM writes it (MM:SS, HH:MM:SS, D-HH, D-HH:MM:SS); "
                   "recorded in simulation.json, where the spool lease takes its length "
                   "(default: the metadata's recommendedCompute.walltime, plus its postProcessingWalltime "
                   "when the run post-processes; required with --code)")
@changes_option
@_model_input_option
@click.option("--test", "test", is_flag=True,
              help="WBM's -test: one time step and no output, a check that the init starts. Uses a fresh "
                   "spool, shares nothing with the cache and runs no post-processing")
@click.option("--user-info", "user_info", default=None,
              help="submitter info recorded in simulation.json (provenance only)")
@output_options
def sim_run_cmd(**p) -> None:
    """run a snapshot folder locally in the foreground (no SLURM)

    Same snapshot/metadata mechanism as `sim submit`, but the WBM model runs
    synchronously on this machine (best for small domains / testing).

    With --code wbm/VERSION the run has no snapshot folder (ADR 0050): the code
    is the fetched code version (`openghm code fetch`), the image is the one the
    version pins in wbm-code/manifest.json, and the init is built whole by
    --changes with "base": "empty". `simulation.json` then records `code`
    (name, version, treeHash) in place of `snapshot`.
    """
    if p["code"] and p["path"] is not None:
        click.echo("openghm: give a snapshot folder or --code, not both", err=True)
        raise SystemExit(2)
    opts = SubmitOptions(
        snapshot_dir=p["path"] if p["path"] is not None else ".", code=p["code"],
        simulation_id=p["sim_id"], output_base=p["output_base"], cores=p["cores"],
        walltime=p["walltime"], spool=p["spool"], user_info=p["user_info"], verbose=p["verbose"],
        model_inputs=list(p["model_input_ids"]) or None, test=p["test"],
    )
    now = None if p["dry_run"] else datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    layout = None
    try:
        opts.changes = _load_changes(p["changes_path"])
        cfg = load_config(path=p["config_path"]).config
        ctx, built = build_run(opts, cfg, runtime=p.get("runtime"), sif=p.get("sif"), now=now,
                              check_assets=not p["dry_run"])
        if not p["dry_run"]:
            stage_files(built)
            layout = continuation.layout_for_run(built)
            _prepare_rerun(layout)
        if built.spool and not p["dry_run"]:
            # fill + link before WBM, harvest after it exits 0
            result = run_cached(built, capture=p["as_json"], log=lambda m: click.echo(m, err=True), stage=False)
        else:
            result = run_command(built, dry_run=p["dry_run"], capture=p["as_json"], stage=False)
    except continuation.RunStateInconsistent:
        click.echo(
            f"openghm: the run state in {layout.run_state_dir} was not all written by one save "
            "(a job was stopped while WBM was saving it); this simulation cannot be continued", err=True)
        _record_exit_code(built, continuation.EXIT_STATE_INCONSISTENT)
        raise SystemExit(continuation.EXIT_STATE_INCONSISTENT)
    except OpenghmError as e:
        click.echo(f"openghm: {e}", err=True)
        raise SystemExit(2)
    post = None
    exit_code = result.exit_code or 0
    if not result.dry_run:
        if exit_code == 0 and layout is not None and not opts.test:
            # WBM exits 0 on a resume with nothing to do, and on a run it ended early
            short = continuation.stopped_short(layout)
            if short:
                click.echo(f"openghm: {short}", err=True)
                exit_code = result.exit_code = continuation.EXIT_STOPPED_SHORT
        _record_exit_code(built, exit_code)
        post = _post_process(built, exit_code)
    present("sim run", ctx, built, result, as_json=p["as_json"])
    if not result.dry_run and exit_code:
        raise SystemExit(exit_code)
    if post is not None and post.get("ok") is False:
        raise SystemExit(1)


@sim_group.command("fetch-inputs")
@click.argument("path", required=False, metavar="[PATH]")
@click.option("--code", default=None, metavar="wbm/VERSION",
              help="a run on a code version (`sim run --code`) instead of a snapshot folder")
@changes_option
@_model_input_option
@click.option("--jobs", type=click.IntRange(min=1), default=8, show_default=True,
              help="parallel downloads")
@click.option("--config", "config_path", default=None, metavar="PATH",
              help="config file (default: ~/.openghm/config.toml)")
def sim_fetch_inputs_cmd(path: Optional[str], code: Optional[str], changes_path: Optional[str],
                         model_input_ids: Tuple[str, ...], jobs: int, config_path: Optional[str]) -> None:
    """fetch what one run needs of its model inputs into the cache

    Give it the snapshot folder (or --code), --changes and --model-input of the `sim run` to come.
    Of a dataset with a file for each day it fetches the days of the run and its spin-up, with a month
    to spare on each side, the dataset's first day and the year 2001 (WBM reads those whatever the run's
    dates); every other file is fetched. When the run's dates cannot be worked out, everything is.

    \b
    Exit codes:
      0  done
      1  a file failed its check
      2  cannot start: no snapshot folder, no list of model inputs
    """
    from ..fetch import format_failures, summary_line
    from ..run_inputs import fetch_run_inputs

    if (path is None) == (code is None):
        click.echo("openghm: give a snapshot folder or --code", err=True)
        raise SystemExit(2)
    # cores and walltime do not change what is read; a run on a code version cannot be resolved without them
    opts = SubmitOptions(snapshot_dir=path or ".", code=code, simulation_id="fetch-inputs", cores=1,
                         walltime="1:00:00", spool="fresh", model_inputs=list(model_input_ids) or None)
    tty = sys.stderr.isatty()

    def progress(done: int, total: int) -> None:
        click.echo(f"\r  {done}/{total} files", nl=False, err=True)

    try:
        opts.changes = _load_changes(changes_path)
        cfg = load_config(path=config_path).config
        result = fetch_run_inputs(opts, cfg, jobs=jobs, on_progress=progress if tty else None,
                                  log=lambda m: click.echo(f"openghm: {m}", err=True))
    except OpenghmError as e:
        click.echo(f"openghm: {e}", err=True)
        raise SystemExit(2)
    if tty:
        click.echo("", err=True)
    for p in result.model_input_paths:
        click.echo(f"model input: {p}")
    click.echo(summary_line(result))
    if result.failed:
        click.echo("failed:", err=True)
        for line in format_failures(result):
            click.echo(line, err=True)
        raise SystemExit(1)


def _prepare_rerun(layout: Optional["continuation.RunLayout"]) -> None:
    """Before WBM in `sim run`, on a work directory that may already hold a run: refuse a state no
    one save wrote, and delete the output WBM will write again. Raises
    :class:`continuation.RunStateInconsistent`; says what it did on stderr."""
    if layout is None:
        return
    state = continuation.state_status(layout.run_state_dir, layout.wbm_id)
    if state.status == continuation.INCONSISTENT:
        raise continuation.RunStateInconsistent(layout.run_state_dir)
    if not os.path.isdir(layout.output_dir):
        return
    deleted = continuation.prepare_rerun(layout.output_dir, state)
    since = f"written after the state saved at {state.saved_at}" if state.saved_at else "there is no saved state"
    click.echo(f"openghm: rerun: deleted {len(deleted)} output file(s), {since}", err=True)


def _record_exit_code(built: BuiltCommand, exit_code: int) -> None:
    """Put the run's exit code in simulation.json. The run is over, so a bookkeeping failure must
    not make it look refused: it is only a warning."""
    try:
        record_exit_code(built, exit_code)
    except Exception as e:  # noqa: BLE001
        click.echo(f"openghm: warning: could not record the exit code in simulation.json: {e}", err=True)


def _say_post_processing(record: dict) -> None:
    """One report of a post-processing record on stderr: what it wrote, or what is wrong."""
    if record.get("ok"):
        click.echo(
            f"openghm: post-processing finished in {record['seconds']} s, "
            f"{record['found']['climatology']} climatology file(s), log {record['log']}", err=True)
    elif record.get("ok") is False:
        for problem in record.get("problems") or []:
            click.echo(f"openghm: post-processing failed: {problem}", err=True)
        click.echo(f"openghm: post-processing log: {record['log']}", err=True)


def _post_process(built: BuiltCommand, wbm_exit_code: int) -> Optional[dict]:
    """After WBM in `sim run`: run and check post-processing and put the init's Run value back
    (`post_processing.finish`). ``None`` when the run does not ask for it; otherwise its record.

    A step that could not be recorded is a failed one when WBM exited 0, since nobody knows what it
    wrote; after a failed WBM the run is failed already, and this only warns.
    """
    if not post_processing_requested(built):
        return None
    try:
        record = post_processing.finish(sidecar_path(built), wbm_exit_code, log=lambda m: click.echo(m, err=True))
    except Exception as e:  # noqa: BLE001
        click.echo(f"openghm: post-processing could not be completed: {e}", err=True)
        return {"ok": False if wbm_exit_code == 0 else None}
    if record is not None:
        _say_post_processing(record)
    return record


@sim_group.command("post-process")
@click.argument("sim_dir", metavar="SIM_DIR")
@click.option("--wbm-exit-code", "wbm_exit_code", type=int, default=0, show_default=True,
              help="the exit code WBM ended with: the step runs only when it is 0")
def sim_post_process_cmd(sim_dir: str, wbm_exit_code: int) -> None:
    """run a simulation's PostProcessing.pl after WBM, check it, and put the init's Run and Forks values back

    SIM_DIR is the simulation's work directory (<output_base>/<id>). `sim submit` puts this in
    its job script for an init that asks for post-processing (`PostProcessing => { Run => 1 }`),
    where `sim run` does it itself. It exits with --wbm-exit-code when that is not 0, with 1 when
    post-processing failed, and with 2 when it could not be done.
    """
    try:
        record = post_processing.finish(
            os.path.join(sim_dir, SIDECAR_NAME), wbm_exit_code, log=lambda m: click.echo(m, err=True))
    except Exception as e:  # noqa: BLE001
        click.echo(f"openghm: post-processing could not be completed: {e}", err=True)
        raise SystemExit(wbm_exit_code or 2)
    if record is not None:
        _say_post_processing(record)
    if wbm_exit_code:
        raise SystemExit(wbm_exit_code)
    if record is not None and record.get("ok") is False:
        raise SystemExit(1)


@sim_group.command("state")
@click.argument("work_dir", metavar="WORK_DIR")
@click.option("--json", "as_json", is_flag=True, help="machine-readable JSON output")
def sim_state_cmd(work_dir: str, as_json: bool) -> None:
    """whether a simulation's work directory holds a resumable WBM run state, and when it was saved

    WORK_DIR is the simulation's work directory (<output_base>/<id>); its simulation.json names
    the init, whose ID names the state files in WORK_DIR/WBM_run_state. The state is `none` (no
    saved state), `resumable` (complete: a rerun of `sim run` continues from it) or `inconsistent`
    (a job was stopped while WBM was saving it). With --json, one object: state, saved_at (ISO-8601
    UTC, only when resumable, else null) and wbm_id (null when the init has none). Exits 0 whenever
    it could look and 2 when the work directory, its simulation.json or its init cannot be read.
    """
    try:
        layout = continuation.layout_from_work_dir(work_dir)
    except OpenghmError as e:
        click.echo(f"openghm: {e}", err=True)
        raise SystemExit(2)
    state = (continuation.state_status(layout.run_state_dir, layout.wbm_id) if layout.wbm_id
             else continuation.RunState(continuation.NONE))
    if as_json:
        click.echo(json.dumps({"state": state.status, "saved_at": state.saved_at, "wbm_id": layout.wbm_id or None}))
    elif state.status == continuation.RESUMABLE:
        click.echo(f"resumable: saved at {state.saved_at} (WBM run {layout.wbm_id})")
    else:
        click.echo(state.status)


@sim_group.command("list")
@manage_options
def sim_list_cmd(**p) -> None:
    """list simulations under output_base (reads simulation.json sidecars)"""
    try:
        base = _output_base(p)
    except OpenghmError as e:
        click.echo(f"openghm: {e}", err=True)
        raise SystemExit(2)
    present_sim_list(base, list_simulations(base), as_json=p["as_json"])


@sim_group.command("status")
@click.argument("key", metavar="<id|jobid>")
@manage_options
def sim_status_cmd(**p) -> None:
    """show SLURM state (sacct) for a simulation ID or job ID"""
    try:
        base = _output_base(p)
        job_id, sidecar = resolve_job_id(base, p["key"])
    except OpenghmError as e:
        click.echo(f"openghm: {e}", err=True)
        raise SystemExit(2)
    try:
        proc = subprocess.run(build_sacct_argv(job_id), capture_output=True, text=True)
    except FileNotFoundError:
        click.echo("openghm: sacct not found — run sim status on the Anvil login node", err=True)
        raise SystemExit(2)
    rows = parse_sacct(proc.stdout)
    present_sim_status(job_id, sidecar, rows, sacct_primary(rows, job_id),
                       exit_code=proc.returncode, stderr=proc.stderr, as_json=p["as_json"])
    if proc.returncode:
        raise SystemExit(proc.returncode)


@sim_group.command("logs")
@click.argument("key", metavar="<id|jobid>")
@click.option("--follow", "-f", is_flag=True, help="stream new output (tail -f)")
@click.option("--err", "as_err", is_flag=True, help="show the .err log instead of .out")
@click.option("-n", "--lines", "n_lines", type=int, default=200, metavar="N",
              help="show the last N lines (0 = all; default 200)")
@manage_options
def sim_logs_cmd(**p) -> None:
    """print or tail a simulation's SLURM log"""
    try:
        base = _output_base(p)
        rec = find_simulation(base, p["key"])
        if rec is None:
            raise OpenghmError(f"no simulation {p['key']!r} under {base}")
        job_id = rec.get("slurm_job_id")
        if not job_id:
            raise OpenghmError(
                f"simulation {rec.get('simulation_id', p['key'])!r} has no recorded "
                "SLURM job id (not submitted yet?)"
            )
        path = slurm_log_path(rec["_dir"], str(job_id), err=p["as_err"])
    except OpenghmError as e:
        click.echo(f"openghm: {e}", err=True)
        raise SystemExit(2)
    if not os.path.isfile(path):
        click.echo(f"openghm: log not found: {path} (job may not have started, or wrong stream)", err=True)
        raise SystemExit(2)
    if p["follow"]:
        try:
            raise SystemExit(subprocess.run(["tail", "-f", path]).returncode)
        except FileNotFoundError:
            click.echo(f"openghm: tail not found (cannot --follow); log at {path}", err=True)
            raise SystemExit(2)
    present_sim_logs(path, tail_lines(path, p["n_lines"]), as_json=p["as_json"])


@sim_group.command("cancel")
@click.argument("key", metavar="<id|jobid>")
@click.option("--yes", "-y", is_flag=True, help="skip the confirmation prompt")
@click.option("--dry-run", "dry_run", is_flag=True, help="print the scancel command without running it")
@manage_options
def sim_cancel_cmd(**p) -> None:
    """cancel a simulation's SLURM job (scancel)"""
    try:
        base = _output_base(p)
        job_id, sidecar = resolve_job_id(base, p["key"])
    except OpenghmError as e:
        click.echo(f"openghm: {e}", err=True)
        raise SystemExit(2)
    argv = build_scancel_argv(job_id)
    sim_id = sidecar.get("simulation_id") if sidecar else None
    if p["dry_run"]:
        present_sim_cancel(job_id, sim_id, dry_run=True, argv=argv, as_json=p["as_json"])
        return
    label = job_id if not sim_id else f"{job_id} (sim {sim_id})"
    if not p["yes"] and not click.confirm(f"Cancel SLURM job {label}?"):
        click.echo("aborted.")
        return
    try:
        proc = subprocess.run(argv, capture_output=True, text=True)
    except FileNotFoundError:
        click.echo("openghm: scancel not found — run sim cancel on the Anvil login node", err=True)
        raise SystemExit(2)
    present_sim_cancel(job_id, sim_id, dry_run=False, argv=argv,
                       exit_code=proc.returncode, stderr=proc.stderr, as_json=p["as_json"])
    if proc.returncode:
        raise SystemExit(proc.returncode)


@cli.group("spool")
def spool_group() -> None:
    """the spool cache that `sim --spool cache` runs share."""


def _spool_run_options(f):
    """The options `spool variant` and `spool has` share: the run whose spool they describe."""
    options = [
        click.argument("path", default=".", metavar="[PATH]"),
        click.option("--init", "init", default=None, metavar="NAME",
                     help="init file in the snapshot's wbm_init/ (default: the metadata's)"),
        changes_option,
        _model_input_option,
        click.option("--config", "config_path", default=None, metavar="PATH",
                     help="config file (default: ~/.openghm/config.toml)"),
        click.option("--runtime", type=click.Choice(["singularity", "apptainer", "docker"]),
                     default=None, help="container runtime"),
        click.option("--sif", default=None, metavar="PATH",
                     help="WBM SIF path override (default: the image the snapshot pins, from sif_dir)"),
        click.option("--json", "as_json", is_flag=True,
                     help="accepted for the gateway, which gives it to every toolkit command; the output is always JSON"),
    ]
    for opt in reversed(options):
        f = opt(f)
    return f


def _spool_run_result(p: dict, compute: Callable) -> dict:
    """Build the run `sim run --spool cache` would from ``p`` (the options above), stage it in a
    scratch directory and return ``compute(built.spool)``."""
    import tempfile

    from ..run import stage_files

    opts = SubmitOptions(
        snapshot_dir=p["path"], simulation_id="variant", spool="cache", init=p["init"],
        model_inputs=list(p["model_input_ids"]) or None,
    )
    try:
        opts.changes = _load_changes(p["changes_path"])
        cfg = load_config(path=p["config_path"]).config
        with tempfile.TemporaryDirectory(prefix="openghm-variant-") as scratch:
            opts.output_base = scratch      # the staged init and an empty spool, thrown away
            _ctx, built = build_run(opts, cfg, runtime=p["runtime"], sif=p["sif"], check_files=False)
            stage_files(built)
            return compute(built.spool)
    except OpenghmError as e:
        click.echo(f"openghm: {e}", err=True)
        raise SystemExit(2)


@spool_group.command("variant")
@_spool_run_options
def spool_variant_cmd(**p) -> None:
    """print a snapshot's spool variant and what it is made of, as JSON

    Builds the run `sim run --spool cache` would (the same init, image and model
    inputs) and evaluates its init in the image, without running WBM; stripped of
    what only names or times the run, with the image digest, the model code and
    the network file, that is the variant. Needs the pinned image and the linked
    model inputs in their caches.
    """
    result = _spool_run_result(p, lambda plan: variant(plan).to_dict())
    click.echo(json.dumps(result, indent=2, sort_keys=True))


@spool_group.command("has")
@_spool_run_options
def spool_has_cmd(**p) -> None:
    """print whether the spool cache holds what a run would read, as JSON

    Builds the run as `spool variant` does, lists the variant's S3 prefix and tests
    the days `spool prepare` would take against the cache: `variant`, `years`, `needed`
    and `missing` (files) and `state` (cached, partial, none, unlisted when nothing is
    published and an earlier run left some days, or unknown when the listing fails).
    Writes nothing and runs no WBM.
    """
    result = _spool_run_result(p, lambda plan: has(plan))
    click.echo(json.dumps(result, indent=2, sort_keys=True))


def _spool_step(step: Callable, sim_dir: str) -> None:
    try:
        step(plan_from_sim_dir(sim_dir), log=click.echo)
    except OpenghmError as e:
        click.echo(f"openghm: {e}", err=True)
        raise SystemExit(2)


@spool_group.command("prepare")
@click.argument("sim_dir", metavar="SIM_DIR")
def spool_prepare_cmd(sim_dir: str) -> None:
    """prune the cache if scratch is nearly full, fill it from S3 and link it into a simulation's spool (before WBM)

    SIM_DIR is the simulation's work directory (<output_base>/<id>). `sim submit`
    puts this in its job script, so it runs on the compute node.
    """
    _spool_step(prepare, sim_dir)


@spool_group.command("harvest")
@click.argument("sim_dir", metavar="SIM_DIR")
def spool_harvest_cmd(sim_dir: str) -> None:
    """move the spool files a simulation built into the cache (after WBM exited 0)"""
    _spool_step(harvest, sim_dir)


@spool_group.command("prune")
@click.option("--dry-run", is_flag=True, help="print what would be deleted; delete nothing")
@click.option("--high", type=float, default=None, metavar="FRACTION",
              help="prune at this fraction of the scratch file quota used (default: spool_prune_high)")
@click.option("--low", type=float, default=None, metavar="FRACTION",
              help="prune down to this fraction (default: spool_prune_low)")
@click.option("--all", "everything", is_flag=True,
              help="delete every unit no running simulation holds, whatever the quota says")
@click.option("--config", "config_path", default=None, metavar="PATH",
              help="config file (default: ~/.openghm/config.toml)")
@click.option("--json", "as_json", is_flag=True, help="machine-readable JSON output")
def spool_prune_cmd(dry_run: bool, high: Optional[float], low: Optional[float], everything: bool,
                    config_path: Optional[str], as_json: bool) -> None:
    """delete the least recently used years of the spool cache when scratch is nearly full

    Reads the scratch file quota from `myquota`. At HIGH of the limit or more it deletes whole
    units (one variant's year, or its climatology) oldest last use first, until the projected
    use is at or below LOW, never a unit a running simulation holds. Below HIGH, or without
    `myquota`, it deletes nothing. `spool prepare` does the same before it fills the cache.
    With --all it deletes every unit no running simulation holds (a lease), whatever the quota
    says and even without `myquota`; HIGH and LOW are not used.
    """
    try:
        cfg = load_config(path=config_path).config
        result = prune(
            cfg.resolve_spool_cache(), dry_run=dry_run,
            high=cfg.spool_prune_high if high is None else high,
            low=cfg.spool_prune_low if low is None else low, everything=everything,
        )
    except OpenghmError as e:
        click.echo(f"openghm: {e}", err=True)
        raise SystemExit(2)
    if as_json:
        click.echo(json.dumps(result, indent=2, sort_keys=True))
    else:
        for line in describe_prune(result):
            click.echo(line)


@spool_group.command("status")
@click.option("--config", "config_path", default=None, metavar="PATH",
              help="config file (default: ~/.openghm/config.toml)")
@click.option("--json", "as_json", is_flag=True, help="machine-readable JSON output")
def spool_status_cmd(config_path: Optional[str], as_json: bool) -> None:
    """print the scratch quota and what the spool cache holds; deletes nothing

    Reads the scratch row of `myquota` (without it, `quota` is null and `quota_error` says why),
    the index of every variant's units and the unexpired leases. With --json: quota, high, low,
    cache_root, variants (newest last use first), leases and totals.
    """
    try:
        cfg = load_config(path=config_path).config
        result = status(cfg.resolve_spool_cache(), high=cfg.spool_prune_high, low=cfg.spool_prune_low)
    except OpenghmError as e:
        click.echo(f"openghm: {e}", err=True)
        raise SystemExit(2)
    if as_json:
        click.echo(json.dumps(result, indent=2, sort_keys=True))
    else:
        for line in describe_status(result):
            click.echo(line)


@cli.command("sample")
@click.argument("sim_dir", metavar="SIM_DIR")
@click.option("--id", "sample_id", required=True, metavar="ID",
              help="this sampling's name, [A-Za-z0-9._-]+: its folder is SIM_DIR/tools/point_sampling/ID")
@click.option("--var", "var", required=True, metavar="VAR",
              help="the variable and resolution as the run's MT has them without the run's name (runoff_d)")
@click.option("--start", required=True, metavar="YYYY-MM-DD", help="first day")
@click.option("--end", required=True, metavar="YYYY-MM-DD", help="last day")
@click.option("--snap-km", "snap_km", type=float, default=0.0, show_default=True, metavar="KM",
              help="snap each point to the river network within this distance; 0 takes the nearest cell")
@click.option("--point", "point_args", multiple=True, metavar="ID,LON,LAT", help="a point (repeatable)")
@click.option("--points-file", "points_file", default=None, metavar="FILE",
              help="points from a comma- or tab-separated file with a header row (with --id-col, --x-col, --y-col)")
@click.option("--id-col", "id_col", default=None, metavar="COL", help="the points file's id column")
@click.option("--x-col", "x_col", default=None, metavar="COL", help="the points file's longitude column")
@click.option("--y-col", "y_col", default=None, metavar="COL", help="the points file's latitude column")
@click.option("--force", is_flag=True, help="replace an earlier sampling with this id")
@click.option("--config", "config_path", default=None, metavar="PATH",
              help="config file (default: ~/.openghm/config.toml)")
@click.option("--runtime", type=click.Choice(["singularity", "apptainer", "docker"]),
              default=None, help="container runtime")
@click.option("--sif", default=None, metavar="PATH",
              help="tools-lite SIF path override (default: config sif, as `openghm network`)")
@click.option("--dry-run", "dry_run", is_flag=True,
              help="print the networkTools init and the container command; run and write nothing")
@click.option("--json", "as_json", is_flag=True, help="machine-readable JSON output (result.json)")
def sample_cmd(sim_dir, sample_id, var, start, end, snap_km, point_args, points_file, id_col, x_col, y_col,
               force, config_path, runtime, sif, dry_run, as_json) -> None:
    """sample a variable's series at points of a finished run, snapped to the river network (ADR 0060)

    SIM_DIR is the run's work directory (<output_base>/<id>). networkTools runs in the tools-lite image
    (the latest WBM utilities; `openghm sif pull wbm-tools-lite`), on the run's output, which is bound read-only; the result is in SIM_DIR/tools/point_sampling/ID/: series.csv
    (date,<point id>,...), points.csv (what was asked, where it snapped, how far, `outside` named as such),
    result.json (written last) and the networkTools init and log. VAR is the variable and resolution without
    the run's name, as `output inventory` lists them with the resolution's letter (runoff_d: daily, _m, _y).
    Give the points with --point ID,LON,LAT (repeatable) or --points-file.

    \b
    Exit codes:
      0  done
      1  failed: networkTools did not run or did not answer (result.json says why), or every point is outside
      2  refused: the request is wrong (the message says how); nothing ran
      3  the run's output (or simulation.json) or the tools-lite image is not there
    """
    from .. import sample as smp

    try:
        if point_args and points_file:
            raise smp.Refused("give --point or --points-file, not both")
        if points_file:
            if not (id_col and x_col and y_col):
                raise smp.Refused("--points-file needs --id-col, --x-col and --y-col")
            points = smp.read_points_file(points_file, id_col, x_col, y_col)
        else:
            points = [smp.parse_point_option(a) for a in point_args]
        record, code = smp.run_sample(
            sim_dir, sample_id=sample_id, var=var, start=start, end=end, snap_km=snap_km, points=points,
            config=load_config(path=config_path).config, runtime=runtime, sif=sif, dry_run=dry_run, force=force)
    except OutputMissing as e:
        click.echo(f"openghm: {e}", err=True)
        raise SystemExit(3)
    except OpenghmError as e:
        click.echo(f"openghm: {e}", err=True)
        raise SystemExit(2)
    except Exception as e:  # noqa: BLE001
        click.echo(f"openghm: point sampling failed: {type(e).__name__}: {e}", err=True)
        raise SystemExit(1)
    if as_json:
        click.echo(json.dumps(record, indent=2))
    else:
        for line in smp.describe(record):
            click.echo(line)
    if code:
        raise SystemExit(code)


@cli.group("output")
def output_group() -> None:
    """read a run's WBM output where it is: describe it, cut subsets of it (ADR 0033).

    SOURCE is a simulation's work directory (<output_base>/<sim id>; the output is at wbm_output/<run>/
    under it) or --snapshot <id>, a published snapshot's output read from the bucket. Needs the
    optional extra: pip install 'openghm[output]'. Each call is short and refuses what would read
    or write more than its limits.

    \b
    Exit codes:
      0  done
      1  failed: the extra is not installed, a file cannot be read, the network failed
      2  refused: the request is wrong or over a limit (the message says how)
      3  there is no output at the source (not written yet, purged, or never published)
    """


def _comma_floats(n: int, what: str):
    def parse(ctx, param, value):
        if value is None:
            return None
        try:
            parts = tuple(float(p) for p in value.split(","))
        except ValueError:
            parts = ()
        if len(parts) != n:
            raise click.BadParameter(f"expected {what}")
        return parts

    return parse


def _output_options(f):
    for opt in reversed([
        click.argument("source", required=False, metavar="[SOURCE]"),
        click.option("--snapshot", "snapshot", default=None, metavar="ID",
                     help="read a published snapshot's output instead (anonymous HTTPS from the bucket)"),
        click.option("--run", "run", default=None, metavar="NAME",
                     help="the run's directory under wbm_output/ (default: the only one)"),
        click.option("--config", "config_path", default=None, metavar="PATH",
                     help="config file (default: ~/.openghm/config.toml)"),
        click.option("--json", "as_json", is_flag=True, help="machine-readable JSON output"),
    ]):
        f = opt(f)
    return f


def _run_output(config_path: Optional[str], source: Optional[str], snapshot: Optional[str], run: Optional[str],
                work: Callable, as_json: bool, describe: Callable) -> None:
    """Open the source, run ``work(source)``, print its answer; map failures to the exit codes."""
    from ..errors import OutputMissing
    from ..output import netcdf
    from ..output.source import open_source

    src = None
    try:
        netcdf.require()
        cfg = load_config(path=config_path).config
        src = open_source(source, snapshot, run, base_url=cfg.s3_base_url or None)
        result = work(src)
    except OutputMissing as e:
        click.echo(f"openghm: {e}", err=True)
        raise SystemExit(3)
    except OpenghmError as e:
        click.echo(f"openghm: {e}", err=True)
        raise SystemExit(2)
    except RuntimeError as e:
        click.echo(f"openghm: {e}", err=True)
        raise SystemExit(1)
    except Exception as e:  # noqa: BLE001 - an unreadable file, a dropped connection: the caller's 502
        click.echo(f"openghm: cannot read the output: {type(e).__name__}: {e}", err=True)
        raise SystemExit(1)
    finally:
        if src is not None:
            src.close()
    if as_json:
        click.echo(json.dumps(result, indent=2))
    else:
        for line in describe(result):
            click.echo(line)


@output_group.command("inventory")
@_output_options
def output_inventory_cmd(source, snapshot, run, config_path, as_json) -> None:
    """list what a run's output holds: the files and years that exist, each variable with its units and display settings, the grid

    Built from the files that exist, not from the run's MT csv (which lists climatology records
    that were never written); the MT adds each variable's display units, scale, legend and rounding.
    Opens only a few files' headers. With --json: source, mt, grid, resolutions, ramps, variables, files, warnings.
    """
    from ..output import inventory as inv

    _run_output(config_path, source, snapshot, run, inv.inventory, as_json, inv.describe)


@output_group.command("subset")
@_output_options
@click.option("--var", "variable", required=True, metavar="NAME", help="the variable (a name `output inventory` lists)")
@click.option("--resolution", type=click.Choice(["daily", "monthly", "yearly"]), required=True)
@click.option("--format", "fmt", type=click.Choice(["nc", "png", "webp", "json"]), required=True,
              help="nc: a NetCDF-4 file (--out); png: a north-up map of one time step; webp: the same map, lossless WebP; json: a pixel's series (--point)")
@click.option("--start", default=None, metavar="DATE", help="YYYY, YYYY-MM or YYYY-MM-DD: the period's first day")
@click.option("--end", default=None, metavar="DATE",
              help="the period's last day (default: the end of --start's own period; with neither, everything)")
@click.option("--bbox", default=None, metavar="W,S,E,N", callback=_comma_floats(4, "W,S,E,N in degrees"),
              help="the area, in degrees (nc, png, webp; default: the whole grid)")
@click.option("--point", default=None, metavar="LON,LAT", callback=_comma_floats(2, "LON,LAT in degrees"),
              help="the pixel, in degrees (json): its nearest cell")
@click.option("--width", type=int, default=None, metavar="N", help="png/webp: pixels across (default: one per cell)")
@click.option("--height", type=int, default=None, metavar="N", help="png/webp: pixels down")
@click.option("--out", "out", default=None, metavar="PATH",
              help="nc: where to write (required); png/webp: write here instead of returning base64")
@click.option("--display", is_flag=True, help="json: values as the MT shows them (stored * scale + offset)")
@click.option("--ramp", default=None, metavar="NAME",
              help="png/webp: colour ramp, replacing the MT's (a name `output inventory --json` lists under ramps)")
@click.option("--min", "vmin", type=float, default=None, metavar="X", help="png/webp: the legend's low end, replacing the MT's")
@click.option("--max", "vmax", type=float, default=None, metavar="X", help="png/webp: the legend's high end, replacing the MT's")
@click.option("--log/--no-log", "log", default=None, help="png/webp: a log scale on or off, replacing the MT's (needs min above zero)")
@click.option("--projection", type=click.Choice(["lonlat", "mercator"]), default="lonlat", show_default=True,
              help="png/webp: rows in equal steps of latitude, or of web Mercator y (EPSG:3857) to lie on a web map's tiles")
def output_subset_cmd(source, snapshot, run, config_path, as_json, variable, resolution, fmt, start, end,
                      bbox, point, width, height, out, display, ramp, vmin, vmax, log, projection) -> None:
    """cut one variable by period and area: a NetCDF file, a map, or a pixel's time series

    \b
    Dates are YYYY, YYYY-MM or YYYY-MM-DD; a start rounds down and an end up; a start alone means its own
    day, month or year. Every year in the period must have a file. The cells a call may read
    (whole chunks, however small the area) and an nc file's size are limited; a call over a
    limit is refused with a message before it reads anything.
    A png or webp takes its colours from the MT's legend; --ramp, --min, --max and --log each replace one part of
    it (an unknown --ramp is refused, exit 2), and the answer's legend says what was drawn.
    With --json: format, variable, resolution, source, period, read, and the format's own fields
    (nc: path, bytes, rows, cols, bbox; png, webp: mediaType, projection, width, height, bbox, legend, valueRange, path or base64;
    json: point, units, times, values).
    """
    from ..output import subset as sub

    req = sub.Request(variable=variable, resolution=resolution, format=fmt, start=start, end=end, bbox=bbox,
                      point=point, width=width, height=height, out=out, display=display,
                      ramp=ramp, vmin=vmin, vmax=vmax, log=log, projection=projection)
    _run_output(config_path, source, snapshot, run, lambda s: sub.subset(s, req), as_json, sub.describe)


@cli.command("wizard")
def wizard_cmd() -> None:
    """interactive, prompt-driven mode (asks for options step by step)"""
    from .wizard import run_wizard

    run_wizard()


# ---- spec validation ---------------------------------------------------------


def _snapshot_id(folder: Path) -> str:
    try:
        return str(json.loads((folder / "metadata.json").read_text(encoding="utf-8")).get("id")
                   or folder.resolve().name)
    except (OSError, ValueError, AttributeError):
        return folder.resolve().name


def _validate_cmd(spec: str):
    """One implementation shared by ``snapshot validate`` and ``model-input
    validate`` — the two specs are checked identically, only the spec name and
    the folder's vocabulary (a snapshot vs. a model input) differ."""

    @click.argument("path", default=".", metavar="[PATH]")
    @click.option("--version", default=None, metavar="VERSION",
                  help=f"{spec} version to check against (default: current)")
    @click.option("--json", "as_json", is_flag=True, help="machine-readable JSON output")
    def cmd(path: str, version: Optional[str], as_json: bool, config_path: Optional[str] = None) -> None:
        from .. import spec as specmod

        folder = Path(path)
        try:
            result = specmod.validate_folder(folder, spec=spec, version=version)
            tree = None
            if spec == "model-input-spec" and folder.is_dir():
                from ..model_input import check_tree

                tree = check_tree(folder)
            inputs = None
            if spec == "snapshot-spec" and folder.is_dir():
                from ..sim import check_model_inputs

                inputs = check_model_inputs(load_config(path=config_path).config, str(folder))
        except OpenghmError as e:
            click.echo(f"openghm: {e}", err=True)
            raise SystemExit(2)
        ok = result.ok and not tree and not (inputs and inputs["ok"] is False)
        if as_json:
            click.echo(json.dumps({
                "spec": result.spec,
                "version": result.version,
                "ok": ok,
                "document": {"ok": result.document.ok, "errors": result.document.errors},
                "layout": None if result.layout is None else
                    {"ok": result.layout.ok, "missing_required": result.layout.missing_required},
                "code": None if result.code is None else
                    {"ok": result.code.ok, "tree_hash": result.code.tree_hash, "pinned": result.code.pinned},
                **({} if tree is None else {"tree": {"ok": not tree, "problems": tree}}),
                **({} if spec != "snapshot-spec" else {"modelInputs": inputs}),
            }, indent=2))
        else:
            click.echo(f"{spec} {result.version} — {folder}")
            if result.document.ok:
                click.echo("  metadata.json: ok")
            else:
                click.echo("  metadata.json: FAILED")
                for e in result.document.errors:
                    click.echo(f"    {e}")
            if result.layout is not None:
                if result.layout.ok:
                    click.echo("  layout: ok")
                else:
                    click.echo("  layout: FAILED")
                    for p in result.layout.missing_required:
                        click.echo(f"    missing required path: {p}")
            if result.code is not None:
                if result.code.ok:
                    click.echo(f"  code: ok (tree hash {result.code.tree_hash[:16]}…)")
                else:
                    click.echo("  code: FAILED")
                    click.echo(f"    {result.code.message}")
            if inputs is not None:
                if not inputs["checked"]:
                    ids = ", ".join(inputs["notCached"])
                    click.echo(f"  model inputs: not checked (not cached: {ids}; get them with "
                               f"`openghm snapshot fetch {_snapshot_id(folder)}` or "
                               f"`openghm model-input fetch {inputs['notCached'][0]}`)")
                elif inputs["ok"]:
                    click.echo("  model inputs: ok")
                else:
                    click.echo("  model inputs: FAILED")
                    for e in inputs["errors"]:
                        click.echo(f"    {e.strip()}")
            if tree is not None:
                if not tree:
                    click.echo("  tree: ok")
                else:
                    click.echo("  tree: FAILED")
                    for p in tree:
                        click.echo(f"    {p}")
        if not ok:
            raise SystemExit(1)

    if spec == "snapshot-spec":
        cmd = click.option("--config", "config_path", default=None, metavar="PATH",
                           help="config file, for the model input cache (default: ~/.openghm/config.toml)")(cmd)
    return cmd


@cli.group("code")
def code_group() -> None:
    """the WBM code a snapshot pins (ADR 0032): print the tree hash of a folder, publish a code version, and
    keep the index of published versions (wbm-code/manifest.json) and their status."""


@code_group.command("hash")
@click.argument("path", default=".", metavar="[DIR]")
@click.option("--with-gdal-test-files", "with_gdal", is_flag=True,
              help="also hash gdal_test_files/ when DIR has one: the hash of a code version under wbm-code/ "
                   "(ADR 0050), not the one a snapshot pins")
def code_hash_cmd(path: str, with_gdal: bool) -> None:
    """print the tree hash of the WBM code in DIR (the folder holding model/ and utilities/, and lib_dir/ if any)

    The value `uses.modelCode.treeHash` pins: the sha256 of the sorted
    `<sha256>  <path>` lines of every file under model/, utilities/ and lib_dir/ (when
    DIR has one; WBM 26.10.0 does, earlier releases do not), skipping
    any _Inline directory (ADR 0032). Prints only the 64 hex digits.
    """
    from ..code import tree_hash

    try:
        click.echo(tree_hash(path, with_gdal))
    except OpenghmError as e:
        click.echo(f"openghm: {e}", err=True)
        raise SystemExit(2)


@code_group.command("publish")
@click.argument("source", metavar="SOURCE")
@click.option("--revision", "revision", type=click.IntRange(min=1), default=None, metavar="N",
              help="publish under wbm-code/wbm/<version>-r<N>/ instead of <version>/ (never chosen automatically)")
@click.option("--gdal-test-files", "gdal_test_files", default=None, metavar="DIR",
              help="the gdal_test_files/ directory (WBM's start-up self-test fixtures, ADR 0050) when SOURCE has "
                   "none beside model/ and utilities/; published as given. A SOURCE that has one needs no option")
@click.option("--dry-run", "dry_run", is_flag=True,
              help="print the version, the tree hash, every key with its action (upload, skip) and the mode "
                   "fixes, and write nothing")
@click.option("--s3cfg", default="~/.s3cfg", show_default=True, metavar="FILE",
              help="s3cmd credentials file (only checked to exist; never read or printed)")
@click.option("--s3cmd", default="s3cmd", show_default=True, metavar="EXE", help="the s3cmd executable")
@click.option("--base-url", default=None, metavar="URL",
              help="the bucket's public URL (default: Anvil S3); its last path segment is the bucket name")
@click.option("--jobs", type=click.IntRange(min=1), default=4, show_default=True, help="parallel uploads")
def code_publish_cmd(source: str, revision: Optional[int], gdal_test_files: Optional[str], dry_run: bool,
                     s3cfg: str, s3cmd: str, base_url: Optional[str], jobs: int) -> None:
    """publish WBM code as wbm-code/wbm/<version>/ (ADR 0032)

    SOURCE is a directory or a .tar / .tar.gz / .tgz / .zip. The code root is the
    folder holding model/ and utilities/ (and lib_dir/, from WBM 26.10.0): SOURCE
    itself or its single top-level folder. An archive is extracted safely (absolute paths, '..', links and
    devices are refused). <version> is WBM_VERSION in model/wbm.pl. The tree is
    model/, utilities/ and lib_dir/ when there is one (_Inline included) and gdal_test_files/ when there is
    one (in SOURCE beside them, or --gdal-test-files DIR; published as given, and
    the tree hash covers it), each file public-read with its mode,
    then SHA256SUMS, then TREEHASH last: a prefix without TREEHASH is an unfinished
    publish, and a retry continues where it stopped. Modes are the source's own,
    except that every executable file is published 0755 and model/wbm.pl and
    utilities/build_spool.pl, which WBM runs directly, always are (the command says
    so). A tree with a symlink is refused: remove the links into lib_dir/ that a
    WBM 26.10.0 release has under model/ (ADR 0051). The same tree hash already
    published is reported and changes nothing; other bytes under the same version
    are refused and the next free -r<N> is named. It re-reads the result anonymously.

    \b
    Exit codes:
      0  done, or already published
      2  bad input: unreadable or unsafe source, no code root, no WBM_VERSION, a
         link or special file in the tree, a bad --revision, an empty or doubly
         given gdal_test_files/
      4  the version (or a key under it) already holds other bytes
      5  no credentials: --s3cfg missing or unreadable, or no s3cmd
      6  an s3cmd call failed
      7  verification failed: a key is missing, not public-read, or the wrong
         size, mode or hash
      8  the code is published and verified, but wbm-code/manifest.json could not
         be updated (repair: openghm code manifest sync)

    Last it lists the version in wbm-code/manifest.json as `current` (today's UTC
    date), unless it is already listed with this tree hash; an entry is never
    overwritten, and one with another tree hash stops the publish before anything
    is written (exit 4).
    """
    from ..code_publish import EXIT_MANIFEST_FAILED, publish_code
    from ..publish import PublishError

    try:
        result = publish_code(source, revision=revision, gdal_test_files=gdal_test_files, base_url=base_url,
                              s3cfg=s3cfg, s3cmd=s3cmd, dry_run=dry_run, jobs=jobs, out=click.echo)
    except PublishError as e:
        click.echo(f"openghm: {e}", err=True)
        raise SystemExit(e.code)
    except OpenghmError as e:
        click.echo(f"openghm: {e}", err=True)
        raise SystemExit(2)
    c = result.counts
    if result.already_published:
        pass
    elif result.dry_run:
        click.echo(f"plan: {c.upload} upload, {c.skip} skip ({c.bytes_uploaded} bytes to upload)")
    else:
        click.echo(f"done: {c.upload} uploaded, {c.skip} skipped; {result.verified} keys verified anonymously")
        click.echo(f"published: {result.prefix}")
    if result.manifest_error:
        click.echo(f"openghm: the code is published at {result.prefix}"
                   f"{'' if result.already_published else ' and verified'}, but wbm-code/manifest.json was not "
                   f"updated: {result.manifest_error}\n"
                   "Repair it with `openghm code manifest sync` (or run this publish again).", err=True)
        raise SystemExit(EXIT_MANIFEST_FAILED)


def _manifest_run(fn):
    """Run ``fn``; a :class:`PublishError` or other toolkit error is printed and exits with its code."""
    from ..publish import PublishError

    try:
        return fn()
    except PublishError as e:
        click.echo(f"openghm: {e}", err=True)
        raise SystemExit(e.code)
    except OpenghmError as e:
        click.echo(f"openghm: {e}", err=True)
        raise SystemExit(2)


_base_url_option = click.option("--base-url", default=None, metavar="URL",
                                help="the bucket's public URL (default: Anvil S3); its last path segment is the "
                                     "bucket name")
_s3_options = [
    click.option("--s3cfg", default="~/.s3cfg", show_default=True, metavar="FILE",
                 help="s3cmd credentials file (only checked to exist; never read or printed)"),
    click.option("--s3cmd", default="s3cmd", show_default=True, metavar="EXE", help="the s3cmd executable"),
]


def _s3_options_apply(fn):
    for opt in reversed(_s3_options):
        fn = opt(fn)
    return fn


@code_group.group("manifest", invoke_without_command=True)
@_base_url_option
@click.pass_context
def code_manifest_group(ctx: click.Context, base_url: Optional[str]) -> None:
    """print wbm-code/manifest.json, the index of published WBM code versions (anonymous, read only)

    \b
    {"manifestVersion": 1,
     "code": {"wbm": {"aliases": {"latest": "<highest version>"},
                      "versions": {"<WBM_VERSION>[-r<N>]": {"treeHash": "<64 hex>",
                                                            "status": "current|legacy|withdrawn",
                                                            "published": "YYYY-MM-DD",
                                                            "container": {"image": "...", "version": "...",
                                                                          "digest": "sha256:<64 hex>"},
                                                            "reason": "only when withdrawn"}}}}}

    current: new snapshot drafts may start from a snapshot on this code (several
    versions may be current). legacy: existing snapshots keep working and stay
    visible, no new draft starts from them. withdrawn: known bad, with a reason.
    container (optional) is the image a run on that version uses, pinned by digest.
    `sync` builds or refreshes it from the bucket; `openghm code set-status`
    changes a status; `openghm code set-container` pins the image; `openghm code
    publish` adds a version.

    \b
    Exit codes:
      0  printed
      2  no manifest in the bucket (create it with `sync`)
      4  the manifest is not valid
      6  it could not be read
    """
    if ctx.invoked_subcommand is not None:
        return
    from .. import fetch, wbm_code_manifest as wm
    from ..publish import Anon

    def run() -> None:
        m = wm.read_manifest(Anon((base_url or fetch.S3_BASE).rstrip("/")))
        if m is None:
            raise OpenghmError(f"{wm.MANIFEST_KEY} does not exist in the bucket; create it with "
                               "`openghm code manifest sync`")
        click.echo(wm.serialise(m).decode("utf-8"), nl=False)

    _manifest_run(run)


@code_manifest_group.command("sync")
@click.option("--dry-run", "dry_run", is_flag=True, help="print what would be added and write nothing")
@_s3_options_apply
@_base_url_option
def code_manifest_sync_cmd(dry_run: bool, s3cfg: str, s3cmd: str, base_url: Optional[str]) -> None:
    """build or refresh wbm-code/manifest.json from the bucket

    Lists wbm-code/wbm/ anonymously and reads each <version>/TREEHASH. A version
    the manifest lacks is added as `current`, published = the TREEHASH object's
    Last-Modified date (UTC). Existing entries are kept untouched. A manifest
    entry whose tree hash differs from the bucket's TREEHASH is an error and
    nothing is written. A prefix without TREEHASH (an unfinished publish) is
    skipped. Writes with s3cmd, then reads the result back anonymously.

    \b
    Exit codes:
      0  done, or nothing to change
      2  bad input
      4  the manifest is not valid, or disagrees with a TREEHASH
      5  no credentials: --s3cfg missing or unreadable, or no s3cmd
      6  an s3cmd call or a read failed
      7  what the bucket serves after the write is not what was written
    """
    from .. import fetch, wbm_code_manifest as wm
    from ..publish import Anon

    def run() -> None:
        url = (base_url or fetch.S3_BASE).rstrip("/")
        client = None if dry_run else wm.client_for(url, s3cfg, s3cmd)
        wm.sync(url, Anon(url), client, dry_run=dry_run, out=click.echo)

    _manifest_run(run)


@code_group.command("set-status")
@click.argument("version", metavar="VERSION")
@click.argument("status", type=click.Choice(["current", "legacy", "withdrawn"]))
@click.option("--reason", default=None, metavar="TEXT", help="why the version is withdrawn (required for, and only "
                                                             "allowed with, withdrawn)")
@click.option("--dry-run", "dry_run", is_flag=True, help="print the before and after and write nothing")
@_s3_options_apply
@_base_url_option
def code_set_status_cmd(version: str, status: str, reason: Optional[str], dry_run: bool, s3cfg: str, s3cmd: str,
                        base_url: Optional[str]) -> None:
    """set the policy status of a published WBM code version in wbm-code/manifest.json

    current: new snapshot drafts may start from a snapshot on this code. legacy:
    existing snapshots on it keep working and stay visible, no new draft starts
    from them. withdrawn: known bad; --reason is required. Moving to another
    status drops the reason. The version must already be in the manifest. The code
    itself is never touched. Prints the before and after; a no-op says so.

    \b
    Exit codes:
      0  done, or no change
      2  bad input: the version is not in the manifest, withdrawn without
         --reason, --reason with another status, no manifest
      4  the manifest is not valid
      5  no credentials: --s3cfg missing or unreadable, or no s3cmd
      6  an s3cmd call or a read failed
      7  what the bucket serves after the write is not what was written
    """
    from .. import fetch, wbm_code_manifest as wm
    from ..publish import Anon

    def run() -> None:
        url = (base_url or fetch.S3_BASE).rstrip("/")
        wm.check_status_args(status, reason)          # bad arguments (2) before credentials (5)
        client = None if dry_run else wm.client_for(url, s3cfg, s3cmd)
        wm.set_status_command(Anon(url), client, version, status, reason, dry_run=dry_run, out=click.echo)

    _manifest_run(run)


@code_group.command("set-container")
@click.argument("version", metavar="VERSION")
@click.argument("image", metavar="IMAGE:VERSION", required=False)
@click.option("--clear", "clear", is_flag=True, help="remove the version's pin instead (no IMAGE:VERSION)")
@click.option("--dry-run", "dry_run", is_flag=True, help="print the before and after and write nothing")
@_s3_options_apply
@_base_url_option
def code_set_container_cmd(version: str, image: Optional[str], clear: bool, dry_run: bool, s3cfg: str,
                           s3cmd: str, base_url: Optional[str]) -> None:
    """pin the container image a run on a WBM code version uses, in wbm-code/manifest.json (ADR 0050)

    IMAGE:VERSION names an entry of containers/manifest.json (for example
    wbm-v2-lite:2.0.0; an alias such as latest is not an image version). Its
    sha256 is copied as the pin's digest, so the pin is the file's identity. The
    code version must already be in the manifest. The code itself is never
    touched. Prints the before and after; a no-op says so. `--clear` removes the
    version's pin (a version without one cannot be a draft's basis).

    \b
    Exit codes:
      0  done, or no change
      2  bad input: the version is not in the manifest, the image is not in
         containers/manifest.json, no manifest, IMAGE:VERSION malformed
      4  a manifest is not valid
      5  no credentials: --s3cfg missing or unreadable, or no s3cmd
      6  an s3cmd call or a read failed
      7  what the bucket serves after the write is not what was written
    """
    from .. import fetch, wbm_code_manifest as wm
    from ..publish import Anon

    def run() -> None:
        url = (base_url or fetch.S3_BASE).rstrip("/")
        if clear == (image is not None):
            raise click.UsageError("give IMAGE:VERSION, or --clear, not both and not neither")
        if image is not None:
            wm.parse_image_ref(image)                 # bad arguments (2) before credentials (5)
        client = None if dry_run else wm.client_for(url, s3cfg, s3cmd)
        if clear:
            wm.clear_container_command(Anon(url), client, version, dry_run=dry_run, out=click.echo)
            return
        wm.set_container_command(Anon(url), client, version, image, dry_run=dry_run, out=click.echo)

    _manifest_run(run)


@code_group.command("fetch")
@click.argument("code", metavar="wbm/VERSION")
@click.option("--dest", default=None, metavar="DIR",
              help="where to put the tree (default: <code_dir>/wbm/<version>, where `sim run --code` looks)")
@click.option("--jobs", type=click.IntRange(min=1), default=8, show_default=True, help="parallel downloads")
@click.option("--config", "config_path", default=None, metavar="PATH",
              help="config file (default: ~/.openghm/config.toml)")
def code_fetch_cmd(code: str, dest: Optional[str], jobs: int, config_path: Optional[str]) -> None:
    """download wbm-code/wbm/<version>/ from the public bucket, ready for `sim run --code`

    model/, utilities/, lib_dir/ and gdal_test_files/ (when the version has them; _Inline
    included). Each file is checked against SHA256SUMS and gets its mode from the
    object's metadata, then the tree must hash to the treeHash wbm-code/manifest.json
    lists (`openghm code hash --with-gdal-test-files DIR` prints it). A version
    that is not listed, or is withdrawn, is not fetched. Re-running resumes: files
    already valid are skipped.

    \b
    Exit codes:
      0  done
      1  a file failed its check, or the tree is not the listed code
      2  cannot start or go on: a malformed reference, no manifest, a version that
         is not listed or is withdrawn, nothing under its prefix
    """
    from ..fetch import CodeOptions, fetch_code, format_failures, summary_line

    tty = sys.stderr.isatty()

    def progress(done: int, total: int) -> None:
        click.echo(f"\r  {done}/{total} files", nl=False, err=True)

    try:
        cfg = load_config(path=config_path).config
        result = fetch_code(CodeOptions(code=code, dest=dest, jobs=jobs, base_url=cfg.s3_base_url or None),
                            cfg, on_progress=progress if tty else None)
    except OpenghmError as e:
        click.echo(f"openghm: {e}", err=True)
        raise SystemExit(2)
    if tty:
        click.echo("", err=True)
    click.echo(f"code: {result.dest}")
    click.echo(summary_line(result))
    if result.failed:
        click.echo("failed:", err=True)
        for line in format_failures(result):
            click.echo(line, err=True)
        raise SystemExit(1)


@cli.group("snapshot")
def snapshot_group() -> None:
    """fetch a published snapshot, publish a run as one, and validate a snapshot folder against the snapshot spec."""


snapshot_group.command("validate")(_validate_cmd("snapshot-spec"))


@snapshot_group.command("fetch")
@click.argument("snapshot_id", metavar="<id>")
@click.option("--dest", default=None, metavar="DIR", help="where to put the tree (default: ./<id>)")
@click.option("--no-image", "no_image", is_flag=True,
              help="do not download the container image the snapshot pins")
@click.option("--no-model-input", "no_model_input", is_flag=True,
              help="do not download the model inputs the snapshot links")
@click.option("--jobs", type=click.IntRange(min=1), default=8, show_default=True,
              help="parallel downloads")
@click.option("--config", "config_path", default=None, metavar="PATH",
              help="config file (default: ~/.openghm/config.toml)")
def snapshot_fetch_cmd(snapshot_id: str, dest: Optional[str], no_image: bool,
                       no_model_input: bool, jobs: int, config_path: Optional[str]) -> None:
    """download snapshots/<id>/ from the public bucket, ready for `sim`

    Everything except wbm_output/ (output is carried, not consumed),
    WBM_run_state/, data/ and data_init/ (the input is in the model inputs), and
    spool/ (a spool belongs to the set of model inputs; runs share it through the
    spool cache). Each file is checked against SHA256SUMS and gets its mode from
    the object's metadata. Every model input it links
    (uses.modelInputs) goes into model_input_dir, one folder each, and the
    pinned container image into sif_dir, each checked like the snapshot.
    Re-running resumes: files already valid are skipped, so a model input
    shared by several snapshots downloads once.

    The WBM code (model/, utilities/ and lib_dir/ if any) must hash to uses.modelCode.treeHash
    (ADR 0032; `openghm code hash` prints it). If it does not, that is a failure
    and the model inputs and the image are not downloaded.

    \b
    Exit codes:
      0  done
      1  a file failed its check, or the code is not the pinned code
      2  cannot start or go on: unknown id, unreadable metadata.json, or one that
         pins no code (uses.modelCode)
    """
    from rich.console import Console

    from ..fetch import FetchOptions, fetch_snapshot, format_failures, summary_line

    err = Console(stderr=True)
    tty = sys.stderr.isatty()

    def progress(done: int, total: int) -> None:
        click.echo(f"\r  {done}/{total} files", nl=False, err=True)

    try:
        cfg = load_config(path=config_path).config
        result = fetch_snapshot(
            FetchOptions(snapshot_id=snapshot_id, dest=dest, image=not no_image,
                         model_input=not no_model_input, jobs=jobs),
            cfg, console=err if tty else None,
            on_progress=progress if tty else None,  # no counter in a log file
        )
    except OpenghmError as e:
        click.echo(f"openghm: {e}", err=True)
        raise SystemExit(2)
    if tty:
        click.echo("", err=True)
    click.echo(f"snapshot: {result.dest}")
    for path in result.model_input_paths:
        click.echo(f"model input: {path}")
    if result.image_path:
        click.echo(f"image: {result.image_path}")
    click.echo(summary_line(result))
    if result.failed:
        click.echo("failed:", err=True)
        for line in format_failures(result):
            click.echo(line, err=True)
        raise SystemExit(1)


@snapshot_group.command("publish")
@click.argument("run_dir", metavar="<run dir>")
@click.option("--metadata", "metadata_path", required=True, metavar="FILE",
              help="the new snapshot's metadata.json (its id is set to the snapshot's own)")
@click.option("--id", "snapshot_id", default=None, metavar="ID",
              help="publish under this id (64 lowercase hex); default: mint one. Pass it again to retry")
@click.option("--dry-run", "dry_run", is_flag=True,
              help="print every key with its action (copy, upload, skip) and write nothing")
@click.option("--s3cfg", default="~/.s3cfg", show_default=True, metavar="FILE",
              help="s3cmd credentials file (only checked to exist; never read or printed)")
@click.option("--s3cmd", default="s3cmd", show_default=True, metavar="EXE", help="the s3cmd executable")
@click.option("--base-url", default=None, metavar="URL",
              help="the bucket's public URL (default: Anvil S3); its last path segment is the bucket name")
@click.option("--jobs", type=click.IntRange(min=1), default=4, show_default=True,
              help="parallel copies and uploads")
def snapshot_publish_cmd(run_dir: str, metadata_path: str, snapshot_id: Optional[str], dry_run: bool,
                         s3cfg: str, s3cmd: str, base_url: Optional[str], jobs: int) -> None:
    """publish a finished run's work directory as snapshots/<id>/

    <run dir> is a simulation's work directory (simulation.json names the base
    snapshot). The new tree is the base's code and fixtures copied server-side,
    the run's wbm_init/, wbm_output/<sim id>/ and WBM_run_state/ uploaded, a new
    SHA256SUMS, and your metadata.json last. A run made with `sim run --code`
    has no base snapshot: its code and fixtures are copied from wbm-code/wbm/<version>/
    instead, and the snapshot has no about.isBasedOn (ADR 0050); uses.modelCode must be
    that version (with the tree hash a snapshot pins) and uses.container the image the
    version pins. Everything is checked before the first
    write; a key that already holds other bytes stops it, and a retry with the same
    --id continues where it stopped. It prints `snapshot id: <id>` before writing,
    then re-reads the result anonymously.

    \b
    Exit codes:
      0  done
      2  bad input: unreadable run, base or metadata.json; metadata.json fails the
         spec or disagrees with the run (uses.modelCode.treeHash included: it must be
         the tree hash of the code that is copied); a bad --id
      3  output incomplete: the run failed, or lacks a year or variable the init
         asked for, or holds an empty file; the tree fails the layout
      4  a key already holds other bytes
      5  no credentials: --s3cfg missing or unreadable, or no s3cmd
      6  an s3cmd call failed
      7  verification failed: a key is missing, not public-read, or the wrong size
      8  a cached file of a model input the run read is not the published one
    """
    from ..publish import PublishError, publish

    try:
        result = publish(run_dir, metadata_path, snapshot_id=snapshot_id, base_url=base_url, s3cfg=s3cfg,
                         s3cmd=s3cmd, dry_run=dry_run, jobs=jobs, out=click.echo)
    except PublishError as e:
        click.echo(f"openghm: {e}", err=True)
        raise SystemExit(e.code)
    except OpenghmError as e:
        click.echo(f"openghm: {e}", err=True)
        raise SystemExit(2)
    c = result.counts
    if result.dry_run:
        click.echo(f"plan: {c.copy} copy, {c.upload} upload, {c.skip} skip ({c.bytes_uploaded} bytes to upload)")
    else:
        click.echo(f"done: {c.copy} copied, {c.upload} uploaded, {c.skip} skipped; "
                   f"{result.verified} keys verified anonymously")
        click.echo(f"published: snapshots/{result.snapshot_id}/")


@cli.group("model-input")
def model_input_group() -> None:
    """fetch a published model input, validate a model input folder against the model-input spec (ADR 0015, 0045), derive its metadata.json and publish it."""


model_input_group.command("validate")(_validate_cmd("model-input-spec"))


@model_input_group.command("derive")
@click.argument("folder", metavar="<folder>")
@click.option("--manifest", "manifest_path", required=True, metavar="FILE",
              help="JSON with what the tree cannot say: id (64 hex), slug, about, "
                   "coverage.spatialCoverage and, optionally, networks "
                   "(overrides of the entries derived from network/*.asc and *.tif)")
@click.option("-o", "--output", "out_path", default=None, metavar="FILE",
              help="write metadata.json here (default: standard output)")
def model_input_derive_cmd(folder: str, manifest_path: str, out_path: Optional[str]) -> None:
    """derive a model input's metadata.json from its tree and a manifest (ADR 0045)

    Reads every .init of the tree: category, datasets (sorted by path) and the
    temporal coverage they span come from them. Every .asc and .tif under
    network/ becomes a networks[] entry: its coverage, resolution and cells
    (the cells that are not nodata) are read from the file; a manifest entry for
    the same file overrides a field ("cells": null drops it). Refuses a tree `validate`
    refuses, and a result that is not a valid model-input document.
    """
    from ..model_input import derive_metadata

    try:
        manifest = json.loads(Path(manifest_path).read_text())
        doc = derive_metadata(Path(folder), manifest)
    except (OSError, json.JSONDecodeError) as e:
        click.echo(f"openghm: cannot read the manifest {manifest_path}: {e}", err=True)
        raise SystemExit(2)
    except OpenghmError as e:
        click.echo(f"openghm: {e}", err=True)
        raise SystemExit(2)
    text = json.dumps(doc, indent=2) + "\n"
    if out_path:
        Path(out_path).write_text(text)
    else:
        click.echo(text, nl=False)


@model_input_group.command("publish")
@click.argument("folder", metavar="<folder>")
@click.option("--manifest", "manifest_path", required=True, metavar="FILE",
              help="JSON with what the tree cannot say: slug, about, coverage.spatialCoverage and, "
                   "optionally, networks (overrides, see `model-input derive`); its id is replaced by the one published")
@click.option("--copy", "copy_path", default=None, metavar="FILE",
              help='JSON list [{"path", "from", "sha256"}]: files copied server-side from '
                   "model-inputs/<from>/<path> (checked against that input's SHA256SUMS)")
@click.option("--id", "model_input_id", default=None, metavar="ID",
              help="publish under this id (64 lowercase hex); default: mint one. Pass it again to retry")
@click.option("--dry-run", "dry_run", is_flag=True,
              help="check everything, print the plan and the derived metadata.json, write nothing (no credentials needed)")
@click.option("--s3cfg", default="~/.s3cfg", show_default=True, metavar="FILE",
              help="s3cmd credentials file (never printed; a private copy with the copy threshold raised is what s3cmd reads)")
@click.option("--s3cmd", default="s3cmd", show_default=True, metavar="EXE", help="the s3cmd executable")
@click.option("--base-url", default=None, metavar="URL",
              help="the bucket's public URL (default: Anvil S3); its last path segment is the bucket name")
@click.option("--jobs", type=click.IntRange(min=1), default=4, show_default=True,
              help="parallel copies and uploads")
def model_input_publish_cmd(folder: str, manifest_path: str, copy_path: Optional[str], model_input_id: Optional[str],
                            dry_run: bool, s3cfg: str, s3cmd: str, base_url: Optional[str], jobs: int) -> None:
    """publish a model input folder as model-inputs/<id>/ (ADR 0045)

    Uploads every file of <folder> (not its metadata.json or SHA256SUMS) and
    copies the --copy files inside the bucket, then writes SHA256SUMS and the
    metadata.json derived from the tree and the manifest, last. Refuses what
    `validate` refuses, before the first write. It prints `model input id: <id>`
    before writing; a key that already holds other bytes stops it, and a retry
    with the same --id continues where it stopped. The result is re-read anonymously.

    \b
    Exit codes:
      0  done
      2  bad input: unreadable folder, manifest or copy list; the tree fails the
         model-input checks; a copy path missing from its source's SHA256SUMS, with
         another sha256, or in the folder too; a bad --id
      4  a key already holds other bytes
      5  no credentials: --s3cfg missing or unreadable, or no s3cmd
      6  an s3cmd call failed
      7  verification failed: a key is missing, not public-read, or the wrong size
    """
    from ..model_input_publish import publish
    from ..publish import PublishError

    try:
        result = publish(folder, manifest_path, copy_path=copy_path, model_input_id=model_input_id,
                         base_url=base_url, s3cfg=s3cfg, s3cmd=s3cmd, dry_run=dry_run, jobs=jobs,
                         out=click.echo)
    except PublishError as e:
        click.echo(f"openghm: {e}", err=True)
        raise SystemExit(e.code)
    except OpenghmError as e:
        click.echo(f"openghm: {e}", err=True)
        raise SystemExit(2)
    if not result.dry_run:
        c = result.counts
        click.echo(f"done: {c.copy} copied, {c.upload} uploaded, {c.skip} skipped; "
                   f"{result.verified} keys verified anonymously")
        click.echo(f"published: model-inputs/{result.model_input_id}/")


@model_input_group.command("fetch")
@click.argument("model_input_id", metavar="<id>")
@click.option("--dest", default=None, metavar="DIR",
              help="where to put the tree (default: <model_input_dir>/<id>, where `sim` looks)")
@click.option("--jobs", type=click.IntRange(min=1), default=8, show_default=True,
              help="parallel downloads")
@click.option("--config", "config_path", default=None, metavar="PATH",
              help="config file (default: ~/.openghm/config.toml)")
def model_input_fetch_cmd(model_input_id: str, dest: Optional[str], jobs: int,
                          config_path: Optional[str]) -> None:
    """download model-inputs/<id>/ from the public bucket into the model-input cache

    Every file is checked against SHA256SUMS and gets its mode from the
    object's metadata. Re-running resumes: files already valid are skipped.
    `openghm snapshot fetch` does this for every model input a snapshot links.
    """
    from ..fetch import ModelInputOptions, fetch_model_input, format_failures, summary_line

    tty = sys.stderr.isatty()

    def progress(done: int, total: int) -> None:
        click.echo(f"\r  {done}/{total} files", nl=False, err=True)

    try:
        cfg = load_config(path=config_path).config
        result = fetch_model_input(
            ModelInputOptions(model_input_id=model_input_id, dest=dest, jobs=jobs),
            cfg, on_progress=progress if tty else None,  # no counter in a log file
        )
    except OpenghmError as e:
        click.echo(f"openghm: {e}", err=True)
        raise SystemExit(2)
    if tty:
        click.echo("", err=True)
    click.echo(f"model input: {result.dest}")
    click.echo(summary_line(result))
    if result.failed:
        click.echo("failed:", err=True)
        for line in format_failures(result):
            click.echo(line, err=True)
        raise SystemExit(1)


# ---- setup: init + image download -------------------------------------------


@cli.command("init")
@click.option("--non-interactive", "non_interactive", is_flag=True,
              help="write config from --preset without prompting (CI/provisioning)")
@click.option("--preset", type=click.Choice(["anvil", "local"]), default=None,
              help="preset config values (required with --non-interactive)")
@click.option("--config", "config_path", default=None, metavar="PATH",
              help="config file to write (default: ~/.openghm/config.toml)")
def init_cmd(non_interactive: bool, preset: str, config_path: str) -> None:
    """set up openghm on this machine (download image(s), configure SLURM)"""
    from .init import run_init

    run_init(non_interactive=non_interactive, preset=preset, config_path=config_path)


@cli.group("sif")
def sif_group() -> None:
    """download and inspect container images."""


@sif_group.command("list")
@click.option("--config", "config_path", default=None, metavar="PATH",
              help="config file (default: ~/.openghm/config.toml)")
def sif_list_cmd(config_path: str) -> None:
    """list available images and whether each is present locally"""
    from ..assets import cache_path, load_manifest

    cfg = load_config(path=config_path).config
    manifest = load_manifest()
    for key in sorted(manifest):
        spec = manifest[key]
        dest = cache_path(cfg, spec)
        mark = "✓" if os.path.exists(dest) else " "
        aliases = f"  ({', '.join(spec.aliases)})" if spec.aliases else ""
        click.echo(f" [{mark}] {key:<26} {spec.human_size():>10}{aliases}")


@sif_group.command("pull")
@click.argument("name", metavar="<IMAGE[:VERSION]>")
@click.option("--config", "config_path", default=None, metavar="PATH",
              help="config file (default: ~/.openghm/config.toml)")
@click.option("--force", is_flag=True, help="re-download even if already present")
def sif_pull_cmd(name: str, config_path: str, force: bool) -> None:
    """download a container image into the local cache (sif_dir)

    NAME is <image>:<version> (see `openghm sif list`), or <image> for its latest.
    The older names `lite`, `1.0.0` and `2.0.0` still work.
    """
    from rich.console import Console

    from ..assets import cache_path, download, resolve_spec

    console = Console()
    try:
        cfg = load_config(path=config_path).config
        spec = resolve_spec(name)
        dest = cache_path(cfg, spec)
        if os.path.exists(dest) and not force:
            click.echo(f"already present: {dest} (use --force to re-download)")
            return
        console.print(f"downloading {spec.key} (~{spec.human_size()})…")
        download(spec, dest, console=console)
        click.echo(f"saved {dest}")
    except OpenghmError as e:
        click.echo(f"openghm: {e}", err=True)
        raise SystemExit(2)


def main() -> None:
    cli(prog_name="openghm")


if __name__ == "__main__":   # `python -m openghm.cli.main`: what a `sim submit` job script runs
    main()
