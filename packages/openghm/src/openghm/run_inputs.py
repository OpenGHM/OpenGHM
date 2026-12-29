"""``openghm sim fetch-inputs``: the model inputs of one run, without the days it does not read (ADR 0062).

``snapshot fetch`` and ``model-input fetch`` bring whole inputs. This takes what ``sim run`` takes (the snapshot
or code version, the changes file, the list of inputs), works out the run's init the way ``sim run`` does, and
fetches into the same cache what :mod:`openghm.needed` says that run needs. It goes in two passes, because the
``.init`` files of the inputs say which files are dated: those first, then the rest.
"""

from __future__ import annotations

from typing import Callable, Dict, List, Optional, Tuple

from . import fetch, needed, sim
from .errors import OpenghmError


def _merge(into: fetch.FetchResult, sub: fetch.FetchResult, model_input_id: str) -> None:
    into.downloaded += sub.downloaded
    into.skipped += sub.skipped
    into.bytes_downloaded += sub.bytes_downloaded
    into.left_out += sub.left_out
    into.failed.extend((f"model-inputs/{model_input_id}/{rel}", why) for rel, why in sub.failed)


def fetch_run_inputs(
    opts: sim.SubmitOptions,
    config,
    *,
    jobs: int = 8,
    base_url: Optional[str] = None,
    on_progress: Optional[Callable[[int, int], None]] = None,
    log: Optional[Callable[[str], None]] = None,
) -> fetch.FetchResult:
    """Fetch into the cache what the run of ``opts`` needs of its model inputs.

    A run whose needs cannot be worked out (dates that are not plain dates, a changes file ``sim run`` will
    refuse) gets its inputs whole, and ``log`` says why. Failures are reported as :func:`fetch.fetch_snapshot`'s;
    a list of inputs that cannot be read raises :class:`OpenghmError`.
    """
    base = (base_url or config.s3_base_url or fetch.S3_BASE).rstrip("/")
    meta: dict = {}
    if opts.code is None:
        meta = sim.load_metadata(opts.snapshot_dir)
    elif opts.model_inputs is None:
        raise OpenghmError(f"--code {opts.code} needs --model-input ID")
    inputs = sim._model_inputs(config, meta, opts.snapshot_dir, check=False, given=opts.model_inputs)

    result = fetch.FetchResult(dest=config.model_input_root())
    listings: Dict[str, List[Tuple[str, int, str]]] = {}
    verified = {mid: fetch.VerifiedFiles(path) for mid, path in inputs}

    def bring(keep: Callable[[str], bool], progress: Optional[Callable[[int, int], None]]) -> bool:
        for mid, path in inputs:
            sub = fetch.FetchResult(dest=path)
            try:
                if mid not in listings:
                    listings[mid] = fetch.list_objects(base, f"model-inputs/{mid}/")
                fetch._fetch_tree(base, f"model-inputs/{mid}/", path, sub, kind="model input", excluded=(),
                                  jobs=jobs, on_progress=progress, verified=verified[mid], keep=keep,
                                  listing=listings[mid])
            except OpenghmError as e:
                sub.failed.append(("", str(e)))
            _merge(result, sub, mid)
        return not result.failed

    if bring(lambda rel: rel.endswith(".init"), None):
        try:
            needs = sim.run_needs(sim._resolve_run(opts, config, check_assets=False, check_view=False,
                                                   slurm_script=False))
        except OpenghmError as e:
            needs = needed.Needed(spans=None, unclear=str(e))
        if needs.spans is None and log:
            log(f"every file of the model inputs is fetched: {needs.unclear}")
        first = result          # what the first pass downloaded counts; what it passed over is the second's to say
        result = fetch.FetchResult(dest=first.dest, downloaded=first.downloaded,
                                   bytes_downloaded=first.bytes_downloaded)
        if bring(needs.needs, on_progress):
            result.model_input_paths = [path for _mid, path in inputs]
    result.failed.sort()
    return result
