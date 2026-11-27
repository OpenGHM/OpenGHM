#!/bin/bash
#SBATCH -J wbm_v3_readonly
#SBATCH -A ees260008
#SBATCH -p shared
#SBATCH -N 1 -n 4
#SBATCH -t 01:30:00
#SBATCH -o %x_%j.out -e %x_%j.out
# -----------------------------------------------------------------------------
# Does the published code tree run with /wbm/model bound READ-ONLY?
# CODE must hold model/_Inline (ADR 0032), built by a run of the lite image on a
# writable copy of model/ (reproduce_v3.slurm leaves it at $W/lite/model/_Inline). The run reuses the spool and the
# init of a finished reproduce_v3.slurm run (W), so it takes minutes, and its
# output is compared with that run's lite output through nc_datacmp.pl.
#   CODE=<tree with model/_Inline> W=<reproduce_v3 work dir> \
#   DATACMP=<nc_datacmp.pl> sbatch images/wbm-v3-lite/test/readonly_inline_v3.slurm
# PASS = no Inline compile (the cache copy is untouched), exit 0, every .nc
# identical to the writable-model run.
# -----------------------------------------------------------------------------
set -uo pipefail
LITE=${LITE:-/home/x-openghm/apps/wbm/v3-lite/wbm_v3_lite.sif}
SNAP=${SNAP:-/anvil/projects/x-ees260008/data/dataRepo/snapshots/wbm_storage_v3.0.0}
SUB=wbm_ancillary_data_v3.0.0
CODE=${CODE:?set CODE}
W=${W:?set W}
DATACMP=${DATACMP:-${SLURM_SUBMIT_DIR:-$PWD}/images/verification/nc_datacmp.pl}
[ -d "$CODE/model/_Inline" ] || { echo "ERROR: $CODE/model/_Inline missing"; exit 2; }
R=${R:-$SCRATCH/wbm_v3_readonly}
rm -rf "$R"; mkdir -p "$R"/{spool,wbm_output,WBM_run_state}
cp -r "$W/lite/spool/." "$R/spool/"
# Any write under model/ fails loudly: -B ...:ro. Inline needs a writable
# directory even to load its cache, so it gets a copy of model/_Inline (as
# run/wbm-run does) and must not change it (no recompile).
cp -r "$CODE/model/_Inline" "$R/_Inline"; chmod -R u+w "$R/_Inline"
inl_before=$(find "$R/_Inline" -type f -printf '%p %s %T@\n' | sort | sha256sum)
before=$(cd "$CODE/model" && find . -type f | sort | sha256sum)
singularity exec -c -e --pwd / --env PERL_INLINE_DIRECTORY=/wbm/_Inline \
  -B "$R/_Inline:/wbm/_Inline" -B "$CODE/model:/wbm/model:ro" -B "$CODE/utilities:/wbm/utilities:ro" -B "$CODE/lib_dir:/wbm/lib_dir:ro" \
  -B "$SNAP/data/$SUB:/wbm/data:ro" -B "$SNAP/data_init:/wbm/data_init:ro" -B "$W/init:/wbm/wbm_init:ro" \
  -B "$R/spool:/wbm/spool" -B "$R/wbm_output:/wbm/wbm_output" -B "$R/WBM_run_state:/wbm/WBM_run_state" \
  "$LITE" /wbm/model/wbm.pl -v -noGdalTest -spoolDir /wbm/spool/ /wbm/wbm_init/Wyoming_tracking.init > "$R/run.log" 2>&1
rc=$?
tail -5 "$R/run.log"
after=$(cd "$CODE/model" && find . -type f | sort | sha256sum)
inl_after=$(find "$R/_Inline" -type f -printf '%p %s %T@\n' | sort | sha256sum)
echo "wbm.pl exit=$rc  model file list unchanged: $([ "$before" = "$after" ] && echo yes || echo NO)  Inline cache untouched (no recompile): $([ "$inl_before" = "$inl_after" ] && echo yes || echo NO)"
RESULT=PASS; [ $rc -eq 0 ] && [ "$before" = "$after" ] && [ "$inl_before" = "$inl_after" ] || RESULT=FAIL
n=0; ok=0
while IFS= read -r f; do
  n=$((n+1))
  out=$(singularity exec -e "$LITE" perl "$DATACMP" "$W/lite/wbm_output/$f" "$R/wbm_output/$f" </dev/null 2>&1)
  [[ $out =~ vars=[1-9][0-9]*\ bit-identical=[0-9]+\ differing=0\ bad=0\ only_prod=\[\]\ only_lite=\[\] ]] && ok=$((ok+1)) || { echo "$out"; echo "FAIL $f"; }
done < <(cd "$W/lite/wbm_output" && find . -name '*.nc' | sort)
echo "netCDF: $ok/$n identical"
[ "$n" -gt 0 ] && [ "$ok" -eq "$n" ] || RESULT=FAIL
echo "RESULT: $RESULT"
[ "$RESULT" = PASS ]
