# =============================================================================
# WBM v3.0.0 — lightweight ENVIRONMENT container  (target: bit-identical to the
# UNH production v3 SIF, wbm_opensource_v3.0.0.sif)
#
# Like wbm-v2-lite this image ships ONLY the runtime environment — NO embedded
# code. wbm.pl, the RIMS modules (lib_dir) and the utilities are bind-mounted
# from the published code tree at run time:
#   -B <code>/model:/wbm/model  -B <code>/utilities:/wbm/utilities
#   -B <code>/lib_dir:/wbm/lib_dir
#
# Stack = what the prod v3 SIF's embedded recipe produces (reference list of
# its packages: lock/prod-3.0.0-sif.dpkg.txt): Ubuntu 22.04 (perl 5.34,
# PROJ 8.2.1, netCDF 4.8.1), GDAL 3.4.3 built from source, PDL 2.100,
# PDL::GSL 2.103 (MROOT), PDL::NetCDF 4.25, FFI::Platypus 2.11,
# Geo::GDAL::FFI 0.11, with UNH's two patches applied verbatim.
#
# Differences from the prod recipe, all deliberate:
#  - GDAL is built WITHOUT --with-perl (SWIG Geo::GDAL). Nothing in the v3 code
#    uses it: every `Geo::GDAL` in model/, lib_dir/ and utilities/ is
#    Geo::GDAL::FFI (the one bare `Geo::GDAL::Open` call, in
#    utilities/spatial_aggregation.pl write_tif, is never preceded by
#    `use Geo::GDAL` and so cannot resolve in prod either).
#  - Alien::gdal is the stub in extras/ (as in v2-lite), not the CPAN module.
#  - Dropped: git vim screen ncview cdo nco tcsh dos2unix mpi4py freeglut3-dev
#    swig libperl-dev python bits, and the CPAN Alien::* build chain: the v3
#    code never calls them.
#  - Every apt package is pinned to the version found in the prod SIF; the
#    snapshot date is the one whose package versions equal the prod SIF's.
#  - Not carried over from v2-lite: proj.txt (the custom EPSG codes were
#    appended to PROJ 6's `epsg` text file, which PROJ 8 no longer reads; no v3
#    input uses one — every Projection is epsg:4326) and WBMQuiet.pm (FFI::
#    Platypus 2.11 and the v3 RIMS no longer emit the warning it filtered).
#  - GDAL_NETCDF_IGNORE_XY_AXIS_NAME_CHECKS is not set (prod does not set it).
# =============================================================================

# Base pinned by digest: the index of the dated tag `ubuntu:jammy-20260810`
# (published 2026-08-18; `docker buildx imagetools inspect
# ubuntu:jammy-20260810`), the newest dated jammy image that is not newer than
# the apt snapshot below, so apt only moves packages forward to the pinned
# versions. (Today's `ubuntu:22.04` carries packages newer than the snapshot and
# apt would refuse to downgrade them.) The prod SIF's own base digest is not
# recoverable.
FROM ubuntu:22.04@sha256:2edbbc5dc405e9612ba3584ce95480277e3eb374407b5505fe26f17df77c7dbc AS base

LABEL maintainer="openghm"
LABEL description="WBM v3.0.0 lightweight ENV (no embedded code; bind model, utilities, lib_dir). ubuntu 22.04: GDAL 3.4.3, PROJ 8.2.1, PDL 2.100, Geo::GDAL::FFI 0.11"
LABEL wbm_version="3.0.0"

ARG DEBIAN_FRONTEND=noninteractive
ENV LANG=C.UTF-8 LC_ALL=C.UTF-8

# --- System libs + build toolchain (jammy apt, dated snapshot) ----------------
# apt reads a dated snapshot of the Ubuntu archive (snapshot.ubuntu.com), not
# archive.ubuntu.com. 20260901T000000Z is the snapshot whose versions match every
# package in the prod SIF (08-31 lacks libssh-4 0.9.6-2ubuntu0.22.04.8; 09-12
# has libc6 3.15).
# The base ships no CA bundle and snapshot.ubuntu.com serves only https: the
# first apt call skips peer verification just to fetch the pinned
# ca-certificates; package integrity still rests on apt's signature check of the
# archive's Release file, which does not depend on the transport.
# build-essential + libinline-c-perl stay at runtime: Inline::C / PDL::PP
# compile at the first run.
RUN printf '%s\n' \
      'deb https://snapshot.ubuntu.com/ubuntu/20260901T000000Z/ jammy main restricted universe multiverse' \
      'deb https://snapshot.ubuntu.com/ubuntu/20260901T000000Z/ jammy-updates main restricted universe multiverse' \
      'deb https://snapshot.ubuntu.com/ubuntu/20260901T000000Z/ jammy-security main restricted universe multiverse' \
      > /etc/apt/sources.list \
 && printf '%s\n' 'Acquire::Check-Valid-Until "false";' 'Acquire::Retries "5";' \
      > /etc/apt/apt.conf.d/99snapshot \
 && apt-get -o Acquire::https::Verify-Peer=false update \
 && apt-get -o Acquire::https::Verify-Peer=false install -y --no-install-recommends \
      ca-certificates=20260601~22.04.1 \
 && apt-get update && apt-get install -y --no-install-recommends \
      tzdata=2026c-0ubuntu0.22.04.1 \
      perl=5.34.0-3ubuntu1.8 \
      cpanminus=1.7045-1 \
      wget=1.21.2-2ubuntu1.5 \
      patch=2.7.6-7build2 \
      build-essential=12.9ubuntu3 \
      pkg-config=0.29.2-1ubuntu3 \
      libffi-dev=3.4.2-4 \
      libhdf5-dev=1.10.7+repack-4ubuntu2 \
      libnetcdf-dev=1:4.8.1-1 \
      netcdf-bin=1:4.8.1-1 \
      libproj-dev=8.2.1-1 \
      proj-data=8.2.1-1 \
      libgeos-dev=3.10.2-1 \
      libsqlite3-dev=3.37.2-2ubuntu0.7 \
      libcurl4-openssl-dev=7.81.0-1ubuntu1.27 \
      libtiff-dev=4.3.0-6ubuntu0.13 \
      libpng-dev=1.6.37-3ubuntu0.6 \
      libjpeg-dev=8c-2ubuntu10 \
      libexpat1-dev=2.4.7-1ubuntu0.7 \
      libxml2-dev=2.9.13+dfsg-1ubuntu0.12 \
      zlib1g-dev=1:1.2.11.dfsg-2ubuntu9.2 \
      bzip2=1.0.8-5ubuntu0.1 \
      libbz2-1.0=1.0.8-5ubuntu0.1 \
      libgsl-dev=2.7.1+dfsg-3 \
      libinline-perl=0.86-1 \
      libinline-c-perl=0.81-1 \
      libfile-tee-perl=0.07-2 \
      libparallel-forkmanager-perl=2.02-1 \
      libmath-vecstat-perl=0.08-2.1 \
      libcgi-pm-perl=4.54-1 \
      libtime-parsedate-perl=2015.103-3 \
      libterm-readkey-perl=2.38-1build4 \
 && rm -rf /var/lib/apt/lists/*

# --- GDAL 3.4.3 from a sha256-pinned source tarball ---------------------------
# Prod builds it the same way (apt's jammy GDAL is 3.4.1). No --with-perl, see
# the header. Installed to /usr like prod (libdir /usr/lib/x86_64-linux-gnu).
RUN wget -q -O /tmp/gdal-3.4.3.tar.gz \
      https://github.com/OSGeo/gdal/releases/download/v3.4.3/gdal-3.4.3.tar.gz \
 && echo "7244962628c82921b4a4903dbb721c7222b7d82ed5928fef55a52f87f68ad1fe  /tmp/gdal-3.4.3.tar.gz" | sha256sum -c - \
 && cd /tmp && tar xzf gdal-3.4.3.tar.gz && cd gdal-3.4.3 \
 && ./configure --prefix=/usr --libdir=/usr/lib/x86_64-linux-gnu \
 && make -j"$(nproc)" \
 && make install && ldconfig \
 && cd / && rm -rf /tmp/gdal-3.4.3 /tmp/gdal-3.4.3.tar.gz \
 && gdalinfo --version

# --- PDL 2.100, PDL::GSL (MROOT), PDL::NetCDF ---------------------------------
# Text::Balanced (PDL::NiceSlice's source filter uses it): PDL's build would pull
# the latest (2.08); the prod SIF has 2.07.
RUN cpanm --notest Text::Balanced@2.07 || (cat ~/.cpanm/build.log; false)
RUN wget -q -O /tmp/PDL-2.100.tar.gz \
      https://cpan.metacpan.org/authors/id/E/ET/ETJ/PDL-2.100.tar.gz \
 && echo "8aaa6edf90255a3d0b4d0047d6270e1124bf1e1acd2414804e87310b6b39be40  /tmp/PDL-2.100.tar.gz" | sha256sum -c - \
 && (cpanm --notest /tmp/PDL-2.100.tar.gz || (cat ~/.cpanm/build.log; false)) \
 && rm -f /tmp/PDL-2.100.tar.gz
RUN cpanm --notest PDL::GSL@2.103 || (cat ~/.cpanm/build.log; false)
RUN cpanm --notest PDL::NetCDF@4.25 || (cat ~/.cpanm/build.log; false)

# --- FFI binding stack: FFI::Platypus 2.11 + Geo::GDAL::FFI 0.11, patched ------
RUN cpanm --notest Capture::Tiny@0.50 FFI::CheckLib@0.31 File::Which@1.27 \
      File::chdir@0.1011 PkgConfig@0.26026 Sort::Versions@1.62 JSON@4.11 \
      || (cat ~/.cpanm/build.log; false)
RUN wget -q -O /tmp/FFI-Platypus-2.11.tar.gz \
      https://cpan.metacpan.org/authors/id/P/PL/PLICEASE/FFI-Platypus-2.11.tar.gz \
 && echo "f5dd3320e91b01f30bd6932fd3bfe4f374bc41e1908179985171fc64f95f0cf4  /tmp/FFI-Platypus-2.11.tar.gz" | sha256sum -c - \
 && (cpanm --notest /tmp/FFI-Platypus-2.11.tar.gz || (cat ~/.cpanm/build.log; false)) \
 && rm -f /tmp/FFI-Platypus-2.11.tar.gz
# Geo::GDAL::FFI's Makefile.PL calls Alien::Base::Wrapper->mm_args (Alien::Build
# 2.84, the prod version). Only the build uses it; its dependencies resolve to
# the latest release (cpanm) and are recorded in lock/3.0.0.lock.json.
RUN cpanm --notest Alien::Build@2.84 Alien::Base::Wrapper@2.84 || (cat ~/.cpanm/build.log; false)
COPY extras/Alien_gdal_stub.pm /usr/local/share/perl/5.34.0/Alien/gdal.pm
RUN wget -q -O /tmp/Geo-GDAL-FFI-0.11.tar.gz \
      https://cpan.metacpan.org/authors/id/A/AJ/AJOLMA/Geo-GDAL-FFI-0.11.tar.gz \
 && echo "743946ad177bb089703887e24418b857af2263c6b9e507ad1913849241ca4863  /tmp/Geo-GDAL-FFI-0.11.tar.gz" | sha256sum -c - \
 && (cpanm --notest /tmp/Geo-GDAL-FFI-0.11.tar.gz || (cat ~/.cpanm/build.log; false)) \
 && rm -f /tmp/Geo-GDAL-FFI-0.11.tar.gz

# --- UNH's two patches, verbatim from the prod SIF (/patch/*_patch) -----------
# `patch` exits non-zero on a failed hunk, which fails the build (prod's recipe
# only warns). The patch target paths are resolved from @INC, not hard-coded.
COPY extras/flexraw_patch /patch/flexraw_patch
COPY extras/ffi_patch /patch/ffi_patch
RUN FR=$(perl -MPDL::IO::FlexRaw -e 'print $INC{"PDL/IO/FlexRaw.pm"}') \
 && patch "$FR" < /patch/flexraw_patch \
 && FF=$(perl -MGeo::GDAL::FFI -e 'print $INC{"Geo/GDAL/FFI.pm"}') \
 && patch "$FF" < /patch/ffi_patch \
 && grep -q 'BadValue} = ' "$FR" && grep -q 'double\[6\] double\[6\]' "$FF"

# --- Mount points + conf symlinks (DANGLING until the code tree is bound) -----
RUN mkdir -p /wbm/model /wbm/utilities /wbm/lib_dir /wbm/data /wbm/data_init \
      /wbm/spool /wbm/WBM_run_state /wbm/wbm_output /wbm/cloud_spool \
 && ln -sf /wbm/model/RIMS.conf /etc/RIMS.conf \
 && ln -sf /wbm/model/WBM.conf  /etc/WBM.conf

# lib_dir holds RIMS.pm, RIMS/WBM.pm, RIMS/DataSet.pm. UNH's tree reaches them
# through absolute model/RIMS*.pm symlinks to /wbm/lib_dir; the published code
# tree does not carry those, so lib_dir is on PERL5LIB.
ENV PERL5LIB=/wbm/lib_dir:/wbm/model
ENV PATH=/wbm/model:/wbm/utilities:${PATH}
ENV GDAL_DATA=/usr/share/gdal
ENV PROJ_LIB=/usr/share/proj
ENV PROJ_DATA=/usr/share/proj
# No PERL_INLINE_DIRECTORY: Inline uses <script dir>/_Inline, i.e. the bound
# /wbm/model/_Inline (perl-5.34 .so) published with the code (ADR 0032).

WORKDIR /wbm
