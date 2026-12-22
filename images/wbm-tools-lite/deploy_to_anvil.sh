#!/bin/bash
# Build the SIF on anvil from the locally-built docker image.
#   1. docker save  -> tar (amd64 image)
#   2. scp tar to anvil
#   3. apptainer build sif docker-archive://tar   (NO fakeroot needed: this only
#      assembles a squashfs from existing layers, so it works as x-openghm)
#
#   IMG=wbm-tools-lite:26.10.0-r1 ./deploy_to_anvil.sh
#   SIF=/some/path/other.sif      ./deploy_to_anvil.sh   # optional target path
# The default target does not overwrite the older wbm_tools_lite.sif.
set -euo pipefail

IMG=${IMG:-wbm-tools-lite:26.10.0-r1}
REMOTE_DIR=${REMOTE_DIR:-/home/x-openghm/apps/wbm/lite}
SIF=${SIF:-$REMOTE_DIR/wbm_tools_lite_26.10.0-r1.sif}
TAR=wbm-tools-lite.tar

echo ">> docker save $IMG -> $TAR"
docker save "$IMG" -o "$TAR"
ls -lh "$TAR"

echo ">> ensure remote dir"
ssh openghm "mkdir -p $REMOTE_DIR $(dirname "$SIF")"

echo ">> scp tar to anvil"
scp "$TAR" "openghm:$REMOTE_DIR/$TAR"

echo ">> apptainer build SIF on anvil (login node, unprivileged)"
ssh openghm "apptainer build $SIF docker-archive://$REMOTE_DIR/$TAR && ls -lh $SIF"

echo ">> done. SIF at $SIF"
