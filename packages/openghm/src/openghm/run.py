"""Stage generated files and execute (or dry-run) a BuiltCommand."""

from __future__ import annotations

import os
import shutil
import subprocess

from .types import BuiltCommand, RunResult


def stage_files(cmd: BuiltCommand) -> None:
    """Stage everything the host needs before running, in dependency order.

    1. copy directories (e.g. a per-sim ``wbm_init``),
    2. build link trees (the run's view of its model inputs), from nothing,
    3. create output directories (per-sim ``spool``/``wbm_output``/...),
    4. write generated files *last*, so a generated init overwrites its copy.
    """
    for c in cmd.staged_copies:
        shutil.copytree(c.src, c.dst, dirs_exist_ok=True)
        if c.writable:
            _make_writable(c.dst)
    for tree in cmd.staged_trees:
        _build_tree(tree)
    for d in cmd.staged_dirs:
        os.makedirs(d, exist_ok=True)
    for f in cmd.generated_files:
        directory = os.path.dirname(f.host_path)
        if directory:
            os.makedirs(directory, exist_ok=True)
        with open(f.host_path, "w", encoding="utf-8") as fh:
            fh.write(f.content)


def _make_writable(root: str) -> None:
    """Add owner write (and, for directories, owner execute) to everything under ``root``."""
    for dirpath, dirnames, filenames in os.walk(root):
        for name in [*dirnames, *filenames]:
            path = os.path.join(dirpath, name)
            if not os.path.islink(path):
                os.chmod(path, os.stat(path).st_mode | (0o700 if os.path.isdir(path) else 0o200))
    os.chmod(root, os.stat(root).st_mode | 0o700)


def _build_tree(tree) -> None:
    if os.path.islink(tree.root) or os.path.isfile(tree.root):
        os.unlink(tree.root)
    elif os.path.isdir(tree.root):
        shutil.rmtree(tree.root)
    os.makedirs(tree.root)
    for rel, target in tree.links:
        link = os.path.join(tree.root, *rel.split("/"))
        os.makedirs(os.path.dirname(link), exist_ok=True)
        os.symlink(target, link)
    for rel in tree.empty_dirs:
        os.makedirs(os.path.join(tree.root, *rel.split("/")), exist_ok=True)


def run_command(
    cmd: BuiltCommand,
    *,
    dry_run: bool = False,
    capture: bool = False,
    stage: bool = True,
) -> RunResult:
    """Stage files and run ``cmd.argv``.

    ``dry_run`` returns the plan without staging or spawning. ``capture`` returns
    stdout/stderr as strings instead of streaming to the terminal. ``stage=False``
    runs a command the caller has already staged.
    """
    if dry_run:
        return RunResult(dry_run=True, argv=cmd.argv, display=cmd.display)

    if stage:
        stage_files(cmd)
    if capture:
        proc = subprocess.run(cmd.argv, capture_output=True, text=True)
        return RunResult(
            dry_run=False,
            argv=cmd.argv,
            display=cmd.display,
            exit_code=proc.returncode,
            stdout=proc.stdout,
            stderr=proc.stderr,
        )
    proc = subprocess.run(cmd.argv)  # inherit stdio (stream to terminal)
    return RunResult(
        dry_run=False,
        argv=cmd.argv,
        display=cmd.display,
        exit_code=proc.returncode,
    )
