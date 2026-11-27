# docs

The project's knowledge base. Markdown, versioned with the code, written to be
read by **an agent and a person**. The rules and the read order live in
[`../AGENTS.md`](../AGENTS.md) — this is the index.

**This is the only index.** Adding a document means adding a line here. There
are no per-folder READMEs to fall out of step with, and no templates.

## Four kinds of document

| | Answers | Changes |
|---|---|---|
| [`architecture/`](architecture/) | what shape the system has, **and separately** what shape it is meant to have | rarely — a change here is a real design change |
| [`decisions/`](decisions/) | why it has that shape | never; append-only, supersede rather than edit |
| [`reference/`](reference/) | what the current values are | continuously |
| `ops/missions/` | what we are doing about it, and what we have done | constantly |

The fourth shelf is not in this repository. Missions are the maintainers'
planning format and live in the private `openghm-ops` repository, together with
the reference documents describing the Anvil environment, the endpoints and the
credentials ([ADR 0016](decisions/0016-split-public-and-ops-repositories.md)).
Contributing needs neither.

**Each fact lives on exactly one shelf.** If you write the same sentence twice,
one of the two is wrong. [`glossary.md`](glossary.md) is the deliberate
exception — a definition restates by nature, which is why entries there are one
sentence and never grow into explanations.

## Architecture

**Every document here is either built or target, and says which on its first
line.** That one word is the most load-bearing thing in this knowledge base:

> **Status: built.** What runs today. If the code disagrees, the code is right
> and the document is a defect to fix now.
>
> **Status: target.** What we are building toward. Nothing in it exists unless
> the text says so, and an undecided detail is an
> [open item](reference/open-items.md), not a bug.

Mixing the two in one document is how a knowledge base starts lying, so a
document does not describe both. Reference and decisions need no such marker:
[`reference/`](reference/) is current values by definition, and an ADR records
a choice, which is true the moment it is made.

**The gap between the two is the work.** Missions are written from it — a
mission takes one piece of the target and makes it built, and then it moves the
description across. That is the whole loop, and it is why the target documents
are worth keeping accurate even though none of them describes anything you can
run.

| | State | |
|---|---|---|
| [gateway.md](architecture/gateway.md) | built | the portal as it actually is: request path, stack, state, jobs, and what is deliberately absent |
| [authentication.md](architecture/authentication.md) | built | roles and permissions, the three ways to become a request identity, sessions, CILogon's scaffolding |
| [repository-layout.md](architecture/repository-layout.md) | built | the top-level directories, what generates what, naming |
| [local-development.md](architecture/local-development.md) | built | what runs on a laptop, what only in the cluster, and the traps in between |
| [artifact-versioning.md](architecture/artifact-versioning.md) | **target**, mostly built | the snapshot as a unit, the five versioned axes, storage shape, what runs where; its status line says what is not built |
| [simulation-reuse.md](architecture/simulation-reuse.md) | **built**, except Continue | which runs need no compute (a draft the snapshot's output answers) and a spool shared between runs; a run that continues from the snapshot's saved state is target |
| [model-parameters.md](architecture/model-parameters.md) | **built** (section 6 target, except "Dataset choices" for a module being switched on and for a marked field that is on, "Data `.init` forks", "Switching a module on" and the checks before a submit) | how a draft sets WBM's model parameters: the parameter tree, its resolution per WBM version, how a value reaches the init, what the wizard renders, switching a module on with datasets of the model input, editing a data `.init` as the run's own copy, the checks before a submit; the later work (another dataset for a module that is on, forks of files named inside other files, the model-input side of availability) is target |

Diagram sources are SVG in [`architecture/diagrams/`](architecture/diagrams/),
rendered to PNG alongside them:

```bash
rsvg-convert -z 2 -b white -o diagrams/img/<name>.png diagrams/<name>.svg
```

## Reference

A fact here is checkable and was checked. Do not write "verified on \<date\>" —
write what is true, and mark what is not yet confirmed as open. A source
written `toolkits/…` is the archived pre-merge checkout, not a path in this
repository.

| | |
|---|---|
| [s3-layout.md](reference/s3-layout.md) | the `openghm` bucket: prefixes, keys, immutability, publishing |
| [snapshot-layout.md](reference/snapshot-layout.md) | the on-disk snapshot tree, component sizes, `SHA256SUMS`, the snapshot id |
| [snapshot-spec.md](reference/snapshot-spec.md) | where the spec lives, what a version consists of, version rules |
| [metadata-format.md](reference/metadata-format.md) | `metadata.json`, the container lock record, `containers/manifest.json` |
| [wbm-init.md](reference/wbm-init.md) | how WBM 22.1.1, 23.9.0 and 26.10.0 treat init values, as read in the code and measured on Anvil: the evidence behind the parameter tree |
| [open-items.md](reference/open-items.md) | what is still undecided, and what has to land before the repository is published |

Five more live in the private `openghm-ops` repository, because they describe
this deployment rather than the product: `anvil-environment.md` (Anvil HPC, S3,
the Composable Subsystem), `environments.md` (which endpoint each environment
uses, and who holds credentials), `secrets.md` (where each secret lives, how to
add a deployer), `external-services.md` (CILogon, reCAPTCHA, Resend) and
`email.md` (who sends and receives mail for the domain).

## Decisions

One file per decision, numbered, append-only. To change a decision, write a new
one that supersedes it and mark the old `Superseded by 00NN`. **Never edit an
accepted ADR** except to add that marker — not even to correct a path that
moved. The record of what we believed, and when, is the whole value.

Write one when a choice will outlive the mission making it. A decision buried
in a mission file is invisible six months later. Numbers are never reused: 0011
and 0012 were folded into 0010.

| # | Decision | Status |
|---|---|---|
| [0001](decisions/0001-unified-repository.md) | One repository holds the application, the toolkit and the spec | accepted — superseded in part by 0016 |
| [0002](decisions/0002-five-versioned-axes.md) | Five artifacts are versioned independently, pinned from `metadata.json` | accepted — superseded in part by 0014 and 0015 |
| [0003](decisions/0003-zot-as-sif-registry.md) | zot is the SIF registry, with a plain-S3 mirror alongside | accepted |
| [0004](decisions/0004-store-images-not-rebuild.md) | Container images are stored, never rebuilt to reproduce | accepted |
| [0005](decisions/0005-namespace-decides-the-key.md) | Open namespaces are content-addressed; curated ones are name + version | accepted — superseded in part by 0014 and 0015 |
| [0006](decisions/0006-spec-is-two-files.md) | The snapshot spec is a JSON Schema plus a separate path list | accepted |
| [0007](decisions/0007-schemas-on-s3-behind-a-proxy.md) | Schemas are stored in S3 and served by a stateless nginx proxy | accepted |
| [0008](decisions/0008-exclude-inline-from-code-hash.md) | `_Inline` is excluded from the code tree hash | accepted |
| [0009](decisions/0009-output-is-carried-not-reproducible.md) | Published output is carried in the snapshot, not a reproduction target | accepted |
| [0010](decisions/0010-repository-layout.md) | Top-level directories grouped by what a thing *is* | accepted — `deploy/` amended by 0016 |
| [0013](decisions/0013-sops-for-secrets.md) | Kubernetes secrets are SOPS-encrypted in the repository, keyed by SSH keys | accepted |
| [0014](decisions/0014-identity-is-a-minted-id.md) | A published artifact's id is minted, not derived from its content | accepted — supersedes 0002 and 0005 in part; axis 5's pin changed by 0032 |
| [0015](decisions/0015-model-input-is-a-published-artifact.md) | Model input is published on its own; snapshots link to it | accepted — supersedes 0002 and 0005 in part; one input per snapshot changed by 0045 |
| [0016](decisions/0016-split-public-and-ops-repositories.md) | The product is public; this instance's deployment is a separate private repository | accepted — supersedes 0001 in part, amends 0010 |
| [0017](decisions/0017-the-spec-is-the-source-of-truth.md) | The snapshot spec is the source of truth; the gateway stores its shape | accepted |
| [0018](decisions/0018-shared-definitions-and-no-renderings.md) | Specs share definitions from `schemas/common/`, and ship no generated renderings | accepted — amends 0006; amended by 0021 |
| [0019](decisions/0019-publishing-infrastructure-is-a-single-instance.md) | Publishing infrastructure is a single instance, in prod | accepted |
| [0020](decisions/0020-a-live-schema-viewer-is-not-a-generated-rendering.md) | A live schema viewer is not a generated rendering | superseded by 0021 |
| [0021](decisions/0021-generate-schema-docs-with-json-schema-for-humans.md) | Generate schema docs with json-schema-for-humans | accepted — supersedes 0020, amends 0018 |
| [0022](decisions/0022-file-modes-are-object-metadata.md) | A published file's mode is recorded on its own object | accepted |
| [0023](decisions/0023-simulation-output-stays-on-scratch.md) | A simulation's output stays on Anvil scratch until it is published | accepted — its last sentence overtaken by 0040 |
| [0024](decisions/0024-who-may-run-a-simulation.md) | Only a user an administrator has permitted runs a simulation | accepted |
| [0025](decisions/0025-a-gateway-job-runs-the-pinned-toolkit.md) | A gateway job is a slurmly batch job whose body runs the pinned toolkit | accepted |
| [0026](decisions/0026-how-a-job-verdict-is-reached.md) | How a job's verdict is reached, and how long its files live | accepted |
| [0027](decisions/0027-live-updates-are-polled.md) | A job's live state is polled and shared, and its logs are read by byte offset | accepted |
| [0028](decisions/0028-a-new-simulation-is-stored-when-the-user-saves-it.md) | A new simulation is stored when the user saves it, and a stored draft saves its own edits | accepted |
| [0029](decisions/0029-a-run-computes-only-what-is-not-published.md) | A run computes only what is not already published | accepted |
| [0030](decisions/0030-what-a-person-creates-is-a-snapshot-draft.md) | What a person creates is a snapshot draft, not a simulation | accepted — read with 0001 to 0029 |
| [0031](decisions/0031-a-snapshot-draft-is-published-by-a-job.md) | A snapshot draft is published by a job on Anvil, under an id the gateway minted first | accepted |
| [0032](decisions/0032-wbm-code-is-published-and-pinned-by-tree-hash.md) | WBM code is published under `wbm-code/` and pinned by its tree hash | accepted |
| [0033](decisions/0033-wbm-output-is-read-on-anvil-by-the-toolkit.md) | WBM output is read on Anvil by the toolkit, and the gateway asks for subsets | accepted |
| [0034](decisions/0034-community-content-lives-in-the-gateway-database.md) | Community-page content lives in the gateway's database, and its files in GridFS | accepted |
| [0035](decisions/0035-cilogon-is-ordinary-sso.md) | CILogon is ordinary single sign-on: a matching email connects, a connected identity signs in | accepted |
| [0036](decisions/0036-a-folder-downloads-as-a-zip-up-to-500-mb.md) | What a visitor checks in a published tree downloads as one ZIP, up to 500 MB | accepted; the limit raised by 0041 |
| [0037](decisions/0037-a-run-longer-than-one-job-continues-in-the-next.md) | A run longer than one job continues in the next job, from WBM's last saved state | accepted |
| [0038](decisions/0038-a-run-gets-its-init-edits-as-one-changes-file.md) | A run gets its init edits as one changes file, and the gateway owns the parameter schema | accepted |
| [0039](decisions/0039-a-draft-edits-a-data-init-as-its-own-copy.md) | A draft edits a data `.init` as its own copy, a fork the changes file carries | accepted |
| [0040](decisions/0040-a-runs-output-on-scratch-downloads-as-a-zip-up-to-500-mb.md) | What a person checks in a run's output on scratch downloads as one ZIP, up to 500 MB | accepted; the limit raised by 0041, the connection changed by 0042 |
| [0041](decisions/0041-the-zip-limit-is-10-gib.md) | The ZIP limit is 10 GiB, with an exact length at any size and a question before a large one | accepted |
| [0042](decisions/0042-the-gateway-reads-anvil-files-on-its-own-ssh-connection.md) | The gateway reads Anvil's files over an SSH connection of its own | accepted |
| [0044](decisions/0044-the-project-is-in-development-again-until-the-model-inputs-are-regrouped.md) | The project is in development again until the model inputs are regrouped | accepted — withdraws the date of operation from rule 1 |
| [0045](decisions/0045-a-model-input-holds-one-category-and-a-snapshot-links-the-inputs-it-reads.md) | A model input holds one category of datasets, and a snapshot links the inputs it reads | accepted — supersedes 0015 in part; section 8 decided by 0046 |
| [0046](decisions/0046-a-draft-chooses-its-datasets-and-its-model-inputs-follow.md) | A draft chooses its datasets, and its model inputs follow | accepted — the network exclusion reversed by 0047 |
| [0047](decisions/0047-a-draft-chooses-the-files-its-file-fields-read-the-network-included.md) | A draft chooses the files its file fields read, the network included | accepted |
| [0048](decisions/0048-a-draft-asks-for-the-compute-its-run-needs.md) | A draft asks for the compute its run needs | accepted |
| [0049](decisions/0049-review-tells-whether-the-drafts-spool-is-cached.md) | Review tells whether the draft's spool is cached | accepted |
| [0050](decisions/0050-a-draft-can-start-from-a-wbm-code-version.md) | A draft can start from a WBM code version | accepted |
| [0051](decisions/0051-wbm-26-10-0-has-a-lib-dir-and-no-links.md) | WBM 26.10.0 has a `lib_dir/`, and a published code tree has no links | proposed |

## Missions

Missions are the maintainers' planning format and live in the private
`openghm-ops` repository, at `ops/missions/<date>-<slug>/`. A mission is a
folder of five documents — the structured request you hand an agent — and when
it closes it collapses into one file under `ops/missions/archive/`.

An outside contribution does not need one. A pull request is a pull request.

## Keeping this honest

```bash
python3 docs/tools/check_devdocs.py            # links, anchors, paths, just recipes
python3 docs/tools/archive_mission.py <date>-<slug>   # a finished mission -> archive/
```

The checker finds broken links, unresolvable anchors, and backticked repository
paths that do not exist. It checks the **shape** of a document, never the contents of a mission —
see [`tools/README.md`](tools/README.md) for why that line is drawn where it is.
It reads this repository only: `ops/` is a separate repository that may be
absent, and a check whose result depends on whether someone cloned it would be
worse than no check.
