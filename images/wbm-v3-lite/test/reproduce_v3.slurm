#!/bin/bash
#SBATCH -J wbm_v3_reproduce
#SBATCH -A ees260008
#SBATCH -p shared
#SBATCH -N 1 -n 4 --mem=32G
#SBATCH -t 03:00:00
#SBATCH -o %x_%j.out -e %x_%j.out
# -----------------------------------------------------------------------------
# "Reproduce production" golden test for the lightweight v3 container.
# Runs the SAME init (Wyoming_tracking.init, shortened to a few months) through
# the PRODUCTION v3 SIF and the LITE v3 SIF on the SAME code tree, then compares
# the outputs; a second lite run is the control (lite against lite).
#
# (--mem=32G: nc_datacmp.pl on the daily file was OOM-killed, exit 137, under the
# default 4 x 1.9 GiB.)
# Comparison = file list of the trees + spool sha256 byte-identity + every .nc
# under wbm_output through images/verification/nc_datacmp.pl (PDL, run in the
# lite SIF; fill -9999 masked; attribute order is not compared). PASS = file
# lists identical + spool identical + every .nc identical, for prod-vs-lite and
# for lite-vs-lite; the script exits non-zero on FAIL.
#
# Inputs (override with env):
#   CODE   a copy of the v3 code tree: CODE/{model,utilities,lib_dir}. model/
#          must NOT hold the absolute RIMS*.pm symlinks, .r or WBM_orig.pm.
#          Each run gets its own writable copy of model/ (Inline compiles into
#          model/_Inline at the first run).
#   SNAP   the staged tree holding data/<SUB>, data_init, wbm_init
# Submit from the root of the checkout, so that the comparator resolves:
#   cd <OpenGHM checkout> && sbatch images/wbm-v3-lite/test/reproduce_v3.slurm
# (sbatch runs a copy of this script, so its own location is not usable; the
# comparator defaults to $SLURM_SUBMIT_DIR/images/verification/nc_datacmp.pl.
# Override: DATACMP=/path/to/nc_datacmp.pl sbatch ...)
# -----------------------------------------------------------------------------
set -uo pipefail

LITE=${LITE:-/home/x-openghm/apps/wbm/v3-lite/wbm_v3_lite.sif}
PROD=${PROD:-/home/x-openghm/apps/wbm/3.0.0/bin/wbm_opensource_v3.0.0.sif}
SNAP=${SNAP:-/anvil/projects/x-ees260008/data/dataRepo/snapshots/wbm_storage_v3.0.0}
SUB=wbm_ancillary_data_v3.0.0
CODE=${CODE:-$SCRATCH/wbm_v3/code}
INIT=Wyoming_tracking
DATACMP=${DATACMP:-${SLURM_SUBMIT_DIR:-$PWD}/images/verification/nc_datacmp.pl}
[ -f "$DATACMP" ] || { echo "ERROR: comparator not found: $DATACMP (set DATACMP=)"; exit 2; }
for d in model utilities lib_dir; do [ -d "$CODE/$d" ] || { echo "ERROR: $CODE/$d missing"; exit 2; }; done
W=${W:-$SCRATCH/wbm_v3_reproduce}
rm -rf "$W"; mkdir -p "$W/init"

# Short window: 3 months spin-up (1 loop) + 3 months run.
perl -pe "s/(Run_End\s*=>\s*)'[^']*'/\$1'2000-06-30'/; s/(End\s*=>\s*)'2004-12-31'/\$1'2000-03-31'/; s/(Loops\s*=>\s*)\d+/\${1}1/" \
  "$SNAP/wbm_init/$INIT.init" > "$W/init/$INIT.init"
grep -nE 'Run_End|Run_Start|Loops|End\s*=>|Start\s*=>' "$W/init/$INIT.init"

run() {  # $1=label  $2=sif  $3...=extra args (e.g. --env)
  local label=$1 sif=$2; shift 2
  local d="$W/$label"; mkdir -p "$d"/{spool,wbm_output,WBM_run_state}
  cp -r "$CODE/model" "$d/model"
  echo ">>> [$label] run wbm.pl ($sif)  $(date +%T)"
  singularity exec -c -e --pwd / \
    -B "$d/model:/wbm/model" \
    -B "$CODE/utilities:/wbm/utilities:ro" \
    -B "$CODE/lib_dir:/wbm/lib_dir:ro" \
    -B "$SNAP/data/$SUB:/wbm/data:ro" \
    -B "$SNAP/data_init:/wbm/data_init:ro" \
    -B "$W/init:/wbm/wbm_init:ro" \
    -B "$d/spool:/wbm/spool" \
    -B "$d/wbm_output:/wbm/wbm_output" \
    -B "$d/WBM_run_state:/wbm/WBM_run_state" \
    "$@" \
    "$sif" /wbm/model/wbm.pl -v -noGdalTest -spoolDir /wbm/spool/ /wbm/wbm_init/$INIT.init > "$d.log" 2>&1
  local rc=$?
  tail -5 "$d.log"
  echo "    [$label] exit=$rc  output files: $(find "$d/wbm_output" "$d/spool" -type f 2>/dev/null | wc -l)  $(date +%T)"
  return $rc
}

# The prod SIF's own environment puts only /wbm/model on PERL5LIB; the lite image
# also has lib_dir there. Give prod the same, so both reach lib_dir.
PERLENV="PERL5LIB=/wbm/lib_dir:/wbm/model"
run prod  "$PROD" --env "$PERLENV"
run lite  "$LITE"
run lite2 "$LITE"

RESULT=PASS

nc_compare() {  # $1=label  $2=dirA  $3=dirB : nc_datacmp.pl on every .nc under <dir>/wbm_output
  local lab=$1 A=$2/wbm_output B=$3/wbm_output f out rc n=0 id=0 fl=0
  local ok_re='vars=[1-9][0-9]* bit-identical=[0-9]+ differing=0 bad=0 only_prod=\[\] only_lite=\[\]'
  echo "  [$lab] every .nc (nc_datacmp.pl, fill -9999 masked; only_prod = only in the first tree, only_lite = only in the second):"
  while IFS= read -r f; do
    f=${f#./}; n=$((n+1))
    if [ ! -f "$A/$f" ] || [ ! -f "$B/$f" ]; then
      echo "  MISSING $f  (first: $([ -f "$A/$f" ] && echo present || echo ABSENT)  second: $([ -f "$B/$f" ] && echo present || echo ABSENT))"
      fl=$((fl+1)); continue
    fi
    out=$(singularity exec -e "$LITE" perl "$DATACMP" "$A/$f" "$B/$f" </dev/null 2>&1); rc=$?
    echo "$out"
    if [ $rc -eq 0 ] && [[ $out =~ $ok_re ]]; then id=$((id+1)); else fl=$((fl+1)); echo "  FAIL $f (exit=$rc)"; fi
  done < <({ (cd "$A" && find . -name '*.nc'); (cd "$B" && find . -name '*.nc'); } | sort -u)
  NC_N=$n; NC_ID=$id; NC_FAIL=$fl
}

compare() {  # $1=label $2=dirA $3=dirB
  local lab=$1 A=$2 B=$3
  echo; echo "================= COMPARE $lab ================="
  echo "--- output file-list diff ---"
  if diff <(cd "$A" && find spool wbm_output WBM_run_state -type f | sort) <(cd "$B" && find spool wbm_output WBM_run_state -type f | sort); then
    echo "FILE LIST: identical"
  else
    echo "FILE LIST: DIFFERS (above)"; RESULT=FAIL
  fi
  echo "--- netCDF data compare ---"
  nc_compare "$lab" "$A" "$B"
  echo "netCDF summary: files compared=$NC_N  identical=$NC_ID  failed=$NC_FAIL"
  { [ "$NC_FAIL" -eq 0 ] && [ "$NC_N" -gt 0 ]; } || RESULT=FAIL
  echo "--- spool byte-identity (sha256) ---"
  local sid=0 sdiff=0 f a b
  while IFS= read -r f; do
    a=$(sha256sum "$A/spool/$f" 2>/dev/null | cut -d' ' -f1)
    b=$(sha256sum "$B/spool/$f" 2>/dev/null | cut -d' ' -f1)
    if [ -n "$a" ] && [ "$a" = "$b" ]; then sid=$((sid+1)); else sdiff=$((sdiff+1)); echo "  DIFF spool/$f"; fi
  done < <(cd "$B/spool" && find . -type f | sort)
  echo "spool identical: $sid  differ: $sdiff"
  [ "$sdiff" -eq 0 ] || RESULT=FAIL
}

compare "prod-vs-lite" "$W/prod" "$W/lite"
compare "lite-vs-lite (control)" "$W/lite" "$W/lite2"

echo; echo "=== DONE ==="
echo "RESULT: $RESULT"
[ "$RESULT" = PASS ]
