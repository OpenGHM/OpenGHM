# The gateway — architecture

**Status: built.** This describes what runs today, in `web-gateway/`. Where it
and the code disagree, the code is right and this file is a defect. The shape
we are building *toward* is
[artifact-versioning.md](artifact-versioning.md); nothing on this page is a
plan.

Authentication is large enough to have its own page:
[authentication.md](authentication.md). Registration values — CILogon,
reCAPTCHA, email — are in
`ops/docs/reference/external-services.md` (private).

---

## 1. Two halves, one product

| | |
|---|---|
| `web-gateway/frontend/` | Next.js 16 (App Router), React 19; the image runs Node 20, `output: "standalone"` |
| `web-gateway/backend/` | FastAPI, async throughout; the image is `python:3.12-slim` |

They deploy together, from one commit, into one namespace
([repository-layout.md](repository-layout.md)). There is no third service.

## 2. The request path

![The gateway at run time](diagrams/img/gateway_topology.png)

*The browser reaches only the Next.js server; FastAPI has no Ingress. Everything
outside the namespace is reached by FastAPI, except CILogon (the Next.js server)
and the links the browser follows itself. Source:
[`diagrams/gateway_topology.svg`](diagrams/gateway_topology.svg).*

What each arrow is:

- **MongoDB** is the only state the gateway owns (§4); the backend reaches it with
  motor, and nothing else in the cluster does.
- **Anvil, over two SSH connections** opened lazily by the backend. One is slurmly's
  (`web-gateway/backend/app/services/slurm.py`, one `slurmly` client, at most
  `ANVIL_MAX_CONCURRENT_COMMANDS` commands at a time): `sbatch`, `squeue`, `sacct`,
  `scancel`, and the toolkit commands for output and the scratch cache. The other is the
  gateway's own, for files (`app/services/anvil_files.py`, [ADR 0042](../decisions/0042-the-gateway-reads-anvil-files-on-its-own-ssh-connection.md)):
  **SFTP** for listings and output subsets, and for a run-output ZIP's bytes one remote
  `python3` per archive that streams the files as frames, writing only what the backend has
  granted (§5); AES-GCM preferred, replaced when it drops. Jobs that run there upload to S3 with their own
  credentials; the backend never does.
- **Anvil S3 over public HTTPS** is read anonymously by the backend in small pieces
  (§5), and by the browser through the links the backend builds.
- **CILogon** is reached by the frontend only: NextAuth does the OIDC handshake and
  hands the backend a verified identity; the backend never contacts CILogon
  ([authentication.md](authentication.md#cilogon)).
- **reCAPTCHA**: the register page loads Google's widget in the browser; the backend
  verifies the token (`web-gateway/backend/app/services/recaptcha.py`) and lets a
  registration through when Google cannot be reached.
- **Resend** sends verification, password-reset and account-linking email from the
  backend (`web-gateway/backend/app/services/email.py`); with no key it logs instead.
  The admin console's Email page sends a typed message through it and shows the quota
  ([the admin console](#the-admin-console)).
- **Redis** is not in the path: nothing reads `REDIS_URL` (§6).

**The browser never calls FastAPI.** It is enforced by deployment, not
convention: FastAPI has no Ingress. The Ingress routes `/` to the frontend
Service and nothing else, and `BACKEND_URL` is `http://openghm-backend:8100` —
a ClusterIP name that does not resolve outside the namespace. A fetch moved
from the server into a client component does not merely change where it runs;
it has nowhere to go.

Authenticated pages fetch on the server through
`web-gateway/frontend/lib/api-client.ts`, which attaches the backend JWT from
the NextAuth session; only the open reads (the Data Repository, the Community page, the home feed) pass `allowAnonymous`,
and with no session any other call fails as a 401 before it leaves the server.
What a server action cannot carry goes through a Route Handler that streams the
backend's answer on, under `web-gateway/frontend/app/api/`: `jobs/[id]/logs/` and
`jobs/[id]/files/` (the run's logs and output ZIP), `repository/…` (a published
tree's files and ZIP, the WBM output subset), `community/files/[id]` (public CMS
media, no session sent) and the admin's upload to the media library.
`auth/[...nextauth]` is NextAuth itself.

Five pages cannot do that, because they run before there is a session:
`register`, `verify-email`, `forgot-password`, `reset-password` and
`confirm-link`. They post to **`/api/public-auth/<action>`**, a Route Handler
on the frontend's own origin that forwards to the backend with the server-side
`BACKEND_URL`. Its allowlist is those five actions and nothing else — it must
never become a general proxy into an API whose other routes expect an
`Authorization` header the browser does not have.

That handler exists to keep a `NEXT_PUBLIC_` variable out of the request path.
Next.js inlines those at `next build`, and this project promotes **one built
image** from dev to prod (the `promote-frontend` recipe in the private ops
repository), so a build-time URL can be
correct in at most one environment. It had been correct in neither: the five
pages used `NEXT_PUBLIC_BACKEND_URL`, which was set nowhere, so the deployed
bundle carried its `http://localhost:8100` default and registration, password
reset and email verification reached nothing at all.

The same rule governs the reCAPTCHA site key. It is public, but it is
`RECAPTCHA_SITE_KEY` rather than `NEXT_PUBLIC_RECAPTCHA_SITE_KEY`:
`web-gateway/frontend/app/auth/register/page.tsx` is a `force-dynamic` server
component that reads it per request and hands it to the client form.
**A `NEXT_PUBLIC_` variable in this codebase is a bug** — there is no
build-arg plumbing for one, and adding it would tie an image to an
environment.

`proxy.ts` at the frontend root is the NextAuth middleware — Next.js 16 renamed
`middleware.ts` to `proxy.ts`. It redirects unauthenticated requests for
`/dashboard` and `/admin` to the sign-in page, with the path and query as
`callbackUrl`. `/workspace` is not redirected: each Workspace page asks
`workspaceSession()` (`web-gateway/frontend/lib/auth-guard.ts`) and, with no
session or an ended one, renders `SignInRequired` in place of its content: the
page's band and one card with a link to sign in and back. Both are
conveniences, not the authorization check; that happens in FastAPI
([authentication.md](authentication.md)).

**`WORKSPACE_ENABLED`** turns the Workspace off for a deployment that only
shows the repository; unset means on. Both halves read the same variable at
run time, by the rule above. The frontend's root layout is `force-dynamic` and
hands `siteFeatures()` (`web-gateway/frontend/lib/features.ts`) to every
client component. While it is `"false"`:

- Every way into the Workspace stays visible, marked with a Coming soon chip,
  and is not a link: the header item, the footer link, Home's two
  "Open Workspace" buttons, and a snapshot's "Run this snapshot" button.
- `proxy.ts` rewrites every `/workspace` address to `/workspace-unavailable`,
  one card that points to the Data Repository. No Workspace page renders.
- FastAPI answers 403 `workspace_disabled` to a draft's creation, duplicate,
  edit, submit and publish. Reading, cancelling and deleting the drafts that
  exist still work, so the admin console's job list keeps working.

**`REPOSITORY_ENABLED`** does the same for the Data Repository, and only the
frontend reads it: the repository's data is public on S3 and the backend has no
draft to refuse. While it is `"false"` the header item, the footer link and
Home's "Explore Data Repository" buttons are marked Coming soon and are not
links, `proxy.ts` rewrites every `/repository` address to
`/repository-unavailable`, and the datasets are left out of Home's feed and of
`/news`. The `/api/repository/...` routes the pages call are not closed, and
neither is the backend's `/api/v1/repository`: anyone who knows an address can
still read what S3 already serves anonymously. The two switches are
independent.

Every page also carries the development notice
(`web-gateway/frontend/components/layout/development-notice.tsx`), a strip above the header. It
stays until the first release. The header's Resources item (Models, Toolkit) is a
Coming soon chip with no link in every deployment: it has no pages yet.

**The pages.** Everything is server-rendered at request time (the root layout is
`force-dynamic`); the sign-in rules are above and in
[authentication.md](authentication.md).

| Address | Is | Signed in? |
|---|---|---|
| `/` | home: the hero, the "Latest Snapshots & News" feed (§4) and the project's introduction sections | no |
| `/repository`, `/repository/[id]`, `/repository/[id]/files`, and the same under `/repository/model-inputs/[id]` | the Data Repository: catalogue, a snapshot's or model input's page, its file browser (§4, §5) | no |
| `/community`, `/community/workshops/[slug]`, `/community/tutorials/[slug]`, `/news`, `/news/[slug]`, `/about` | the Community page and its detail pages, news, About (§4) | no |
| `/auth/signin`, `register`, `verify-email`, `forgot-password`, `reset-password`, `confirm-link`, `complete-profile` | sign-in and the account flows ([authentication.md](authentication.md)); the sign-in page's dev quick-login buttons exist only under `next dev` | no |
| `/workspace` | My snapshot drafts: the list, with status tabs, search, sort and paging | yes, in place |
| `/workspace/new/code/[name]/[version]` | the same settings page for a new snapshot that starts from a WBM code version, unsaved (§4) | yes, in place |
| `/workspace/new`, `/workspace/new/snapshots`, `/workspace/new/[datasetId]` | how to start (`/workspace/new`: build on a published snapshot, or start from scratch on a WBM version), the snapshot chooser (`/workspace/new/snapshots`), then the unsaved draft on one settings page: the parameter tree's groups as sections, Compute and the Run panel (§4) | yes, in place |
| `/workspace/[id]` | a stored draft on the settings page while it is a `DRAFT`, else the job page (§5) | yes, in place |
| `/workspace/data` | Published by me: what the caller published, from `GET /repository/mine`, narrowed in the browser by `?kind=snapshot\|model-input` | yes, in place |
| `/dashboard/profile` | the account page: details, sign-in methods, verification notice | redirected |
| `/admin/...` | the admin console: Overview, Users, Simulations, Audit log, System, Home, Community | redirected; staff or admin ([authentication.md §5](authentication.md#5-accounts-and-who-manages-them)) |
| `/workspace-unavailable` | what every `/workspace` address shows while `WORKSPACE_ENABLED` is `"false"` | no |
| `/dev/workspace/[state]` | the job page drawn from fixtures for each status and failure cause, with nothing polled or sent; a 404 in a production build | yes |


## 3. The stack, as built

Read this table as an inventory, not as an intent. Several things a reader
expects are deliberately absent, and §6 says which.

| Layer | What is actually there |
|---|---|
| Frontend | Next.js 16.3.8, React 19.2.3, App Router |
| UI | Tailwind CSS 4, shadcn/ui on radix-ui, Geist fonts through Next's font loader, `sonner` toasts (restyled as the site's own card), no theme switch, `@dnd-kit` for reordering in the CMS |
| Client state | React state and hooks; no store library |
| Rich text | Tiptap 3 (`@tiptap/react`, StarterKit, Image, Placeholder), in the admin CMS only; the public pages render its JSON with their own components ([ADR 0034](../decisions/0034-community-content-lives-in-the-gateway-database.md)) |
| Maps and charts | Leaflet + react-leaflet for bounding boxes. **No chart library** — `web-gateway/frontend/components/charts/` holds two hand-written components that render on the server with zero client JS |
| Frontend auth | NextAuth v5 (Auth.js) |
| Frontend → backend | axios, server-side only |
| Backend | FastAPI 0.115, uvicorn, pydantic 2 / pydantic-settings; PyYAML reads the WBM parameter tree (`web-gateway/backend/app/wbm_init/param_tree.yaml`) |
| Database driver | motor (async pymongo), GridFS for the Community uploads |
| HTTP client | httpx — the anonymous S3 reads and the reCAPTCHA check; no S3 client |
| Tokens | `python-jose` for JWTs, `bcrypt` for passwords |
| Email | `resend` — verification, password reset and sign-in linking, one layout in `web-gateway/backend/app/services/email_templates.py` |
| HPC | `slurmly`, pinned to a git commit; not on PyPI |

## 4. Where state lives

One MongoDB database, `openghm`. Fourteen collections and one GridFS bucket, and
every index on them but GridFS's own is created at startup in
`web-gateway/backend/main.py` (the unique one on `users.sso_external_id` through
`web-gateway/backend/app/core/account_startup.py`) — that file is the schema, in the sense that nothing
else declares one.

| Collection | Holds |
|---|---|
| `users` | accounts; `email` is unique and lowercase, and `sso_external_id` is unique where set |
| `jobs` | one document per **snapshot draft** — editing or submitted, including the SLURM ids once it runs |
| `refresh_tokens` | one document per signed-in device, TTL-reaped |
| `pending_sso_signups` | half-finished SSO steps: sign-ups for a provider that gave no email (30 minutes) and connect intents from the profile (10 minutes), TTL-reaped |
| `login_failures` | one document per failed password sign-in, by email (or by device id when the attempt carries a valid device token) and by client IP, TTL-reaped after 15 minutes: the sign-in throttle ([authentication.md](authentication.md#email-and-password)) |
| `audit_events` | append-only, `auth`, `job`, `system` and `content` categories |
| `datasets` | the browsable catalogue of published snapshots |
| `model_inputs` | the same, for published model inputs ([ADR 0015](../decisions/0015-model-input-is-a-published-artifact.md)) |
| `community_workshops`, `community_tutorials`, `community_publications` | the Community page's items; `slug` is unique on the first two ([ADR 0034](../decisions/0034-community-content-lives-in-the-gateway-database.md)) |
| `community_news` | news posts for the home page's "Latest Snapshots & News" and `/news`; `slug` is unique |
| `site_settings` | one document, `_id: "home_updates"`: that section's title, label, card count, sources and pins |
| `community_settings` | one document, `_id: "community"`: the page's hero and groups text |
| GridFS bucket `community_files` | files an admin uploads for the Community page: collections `community_files.files` and `community_files.chunks` |

Each `datasets` document is an **envelope**
(mission `2026-09-23-catalogue-envelope`):

```
{ _id, document: {…the spec's own metadata.json, verbatim, no _id inside it…},
  owner_user_id, visibility, registered_at }
```

`document` is a snapshot's `metadata.json`
([ADR 0017](../decisions/0017-the-spec-is-the-source-of-truth.md)), and
nothing else — `_id` mirrors `document["id"]`, same as before; `owner_user_id`,
`visibility` and `registered_at` are the gateway's own record of *this*
registration, not properties of the artifact (the same snapshot mirrored to a
second gateway would have a different uploader). Both specs set
`additionalProperties: false` at their root, so a gateway-side field folded
into the document rather than kept beside it would make that document fail
its own spec — which is what happened before this mission, tolerated only
because nobody wrote it down. `app.models.repository.build_envelope()` is
the one place that assembles this shape; `from_metadata_json()` is the one
place that reads it back out. `GET /api/v1/repository/mine` reads
`owner_user_id`: it returns the snapshots and model inputs whose owner is the
signed-in user, newest `registered_at` first, and it feeds the Workspace's
Published by me section. Each item carries its envelope's `visibility`
(`"public"` or `"private"`) and `registeredAt` beside the catalogue fields.
Freezing and visibility are separate: a snapshot is immutable once published
whichever it is. Only the home feed filters on `visibility` (it leaves out
`"private"`), and nothing can set it yet; every envelope is `"public"`. Who owns an
envelope depends on how it got there: the gateway's own publish (§5) writes the
draft's owner, while the two manual `POST` routes and the maintainers' resync of
what is published on S3, snapshots and model inputs alike (a script in the private ops
repository), write
`owner_user_id: null`, which only a hand edit changes.

`POST /api/v1/repository/datasets` is the manual write path; Mongo's unique `_id`
rejects a repeat of the same snapshot with `409` rather than silently
overwriting it, which would break rule 1.

A `jobs` document is a **snapshot draft** ([ADR 0030](../decisions/0030-what-a-person-creates-is-a-snapshot-draft.md)):
mutable while its `status` is `DRAFT` (shown as "Editing"), read-only from the
moment it is submitted, and its execution is its **simulation** (mission
`2026-09-20-simulations`, private). The API, the collection and the status
values keep the `jobs` and `DRAFT` names. Two routes create one, both as a draft, both for an active account
that is not a guest (`require_active_user`): `POST /api/v1/jobs/derive/{dataset_id}`
pre-fills it from a published snapshot's parameters, and
`POST /api/v1/jobs/{id}/duplicate` copies the settings of one of the caller's
own snapshot drafts, whatever its status (`422 snapshot_not_found` when its snapshot
has left the repository). Neither starts one from a model input alone: the wizard has no model-input start.
A third route, `POST /api/v1/jobs/derive-code`, starts a draft from a WBM code version instead
([ADR 0050](../decisions/0050-a-draft-can-start-from-a-wbm-code-version.md), accepted; **built and run on Anvil**,
below); a copy of such a draft starts from the same version.

**A draft's basis.** Every draft has a `basis`, set when it is created and never changed: `{kind: "snapshot", id}` or
`{kind: "code", name, version}` (`app/services/draft_basis.py`; `dataset_id` stays for a snapshot basis and is null for a
code basis, whose `dataset_title` is "WBM 23.9.0"). A document stored before the field has none and reads as a snapshot
basis on its `dataset_id`; no migration. The responses carry `basis`. A code basis is accepted only for a version whose
manifest status is `current` and that pins a container image by digest (`container: {image, version, digest}` in
`wbm-code/manifest.json`; `GET /api/v1/wbm-code` lists `startable` versions and each version's `container`): else
`422 wbm_code_not_current`, `wbm_code_no_container` or `wbm_code_unknown`, and `503 wbm_code_manifest_unreadable` (this
check does not fail open). The draft starts empty: no period, the tree's default output variables, no custom parameter, and
`model_input_ids` always a list (`[]` until a dataset choice reads an input; the server adds the inputs the choices read and
drops the ones none reads, with no base list to keep). `GET /api/v1/jobs/derive-code/{name}/{version}` previews it
without storing, as `GET /jobs/derive/{id}` does.

The editing routes read the basis, not the snapshot: for a code basis `PATCH` checks `custom_params` and the list
against the parameter tree and the composed init (`app/wbm_init/compose.py`: the locked values, `Routing` and
`Output_vars` at their defaults, the draft's period and variables, every custom parameter and fork, nothing else) and
skips what needs a snapshot (the start's alignment, which the checklist reports instead, and the post-processing choice:
`climatology` is refused). `model-parameters`, `dataset-init` and `checks` are also served under the version,
`/api/v1/repository/wbm-code/{version}/model-parameters|dataset-init|checks`, because an unsaved draft has no job id and
no snapshot id: the wizard sends the version, the parameters on screen and the draft's list of model inputs. `checks` first
reports what the draft still lacks (`app/wbm_init/required.py`: `Network`, `MT_Precip.Primary`, air temperature as the
mean or both minimum and maximum, `soilAWCapacity`, `rootingDepth`, a run period that starts on the first day of an output
file and lies inside the chosen forcing's common coverage), each as an error with its init key in `paths`, then the tree's
cross rules on the composed init; `compute` is the estimate described next.

*Compute.* There is no measured run to scale, so the estimate is from cells (`compute_estimate.estimate_from_cells`,
ADR 0050 section 5): `18 s + 5.0 us x cells x simulated days` for the time and `0.70 GB + 4.0 KB x cells` for the memory
(module-free runs measured on Anvil: Global 2.3M cells and Wyoming 67,480 cells; the memory refitted on 2026-11-26 to the gateway runs' MaxRSS), cores for 1.25 times the memory at
1896 MiB each (the draft's own when larger), and 1.8 times the time plus 15 minutes for the fetch as the walltime, at most one job's 96 h, with the run limit
of two weeks and the largest memory one job can have held against the figures as for a snapshot. A measured module adds
its own terms, fitted to WBM 26.10.0 runs on Global and Wyoming ([wbm-init.md](../reference/wbm-init.md) §9, Batch 8):
Irrigation 90 s + 5.7 us per cell-day and 2.7 KB per cell, Glaciers 0.27 KB per cell, and `Runoff_mask` 56 ns and 68 B per
pixel of the network's box and polygon of its mask (`table_header.count_rows` of the attribute file, plus one), each a day
for the time; 100 polygons or the Global box when they cannot be read, which `memory_notes` says. Any other module on adds
ADR 0048's difference once (3.7e-5 s per cell-day, 10.3 KB per cell above the module-free line), an upper bound. The cells are `networks[].cells`
of the chosen network in the draft's model inputs and the days are the run's with its spin-up. The `compute` block has the
snapshot basis's fields with `basis: "cells"`, `reference: {}`, `reference_days` equal to `simulated_days`, no `*_again` figure,
and `cells` and `modules` (the init keys of the modules costed); it is null while the period or the cells are not known, and
the first real run is the measurement (no spool check: there is none for a code basis, and the first run's time is asked).

*Submit.* `POST /jobs/{id}/submit` of a code-basis draft (`jobs._prepare_code_run`) refuses before the claim, with the same
error shape as a snapshot's: `wbm_code_withdrawn`, `wbm_code_unknown`, `wbm_code_no_container`, `503 wbm_code_manifest_unreadable`
(a draft on `legacy` code still runs); `503 anvil_not_configured`; `unsupported_fields`; `climatology_unavailable`;
`invalid_custom_params` and `invalid_model_inputs` (the save's own checks, again); `422 cross_rules_failed` with `errors`
as `{rule, level, message, paths}`, the same list the `checks` endpoint gives (the checklist and the tree's error rules:
`app/services/code_run.py` serves both); `compute_not_estimable` (the network states no cells), `run_over_limit` and
`run_over_memory_limit`. Then the gateway composes the whole init with the run's id (the simulation id with hyphens made
underscores, which `compose` takes) and sends it as the changes file with `"base": "empty"` and the code version. The body
runs, under the fetch lock, `openghm code fetch wbm/<version>` and `sim fetch-inputs --code wbm/<version>` with every listed input, then
`sim run --code wbm/<version> --id <sim_id> --model-input ... --cores N --changes ... --walltime ... --spool cache`; cores and
walltime are the estimate's and are stored in `submit_script`, so a continuation (ADR 0037) sends the same job. A snapshot
basis's submit, published answer, spool check, `_refuse_*` helpers and measured data are not run for a code basis: they read the
base snapshot. The run is read like any other: the outcome record (`outcome.json`) reads `simulation.json`'s `exit_code`,
`init`, `post_processing` and `spool` and none of `snapshot`, so a `simulation.json` that records `code` instead is read the
same, and the record adds `code` (`wbm/<version>`) with an empty `snapshot_id`; the output and file routes use the
simulation id; `GET /jobs/{id}` and `/jobs/{id}/status` carry `basis`.

**A code basis is published without a base** (ADR 0050 section 6). `POST /jobs/{id}/publish` takes the same `about` and
the same claim as for a snapshot basis, and runs the same `openghm snapshot publish`, which reads the run's
`simulation.json` and, finding `code` and no `snapshot`, copies `model/`, `utilities/` and `gdal_test_files/` from
`wbm-code/wbm/<version>/` instead of a base. `publish.compose_code_metadata` writes the document from scratch, so nothing
is inherited and **there is no `about.isBasedOn`**: `simulation.init` is `<sim id>.init`; `temporalCoverage` the draft's
period; `inputVariables` one entry per forcing role the draft chose a dataset for, from its model inputs' metadata (the
min/max air-temperature form has no role in the closed vocabulary and gets none); `outputVariables` the draft's own, the ones written monthly only marked `monthlyOnly`, from
the version's `model/WBM_dataCube_expand.csv` (read over HTTPS; first row of a repeated name); `activeProcesses` the
modules the composed init has on (their names in the parameter tree) and the processes its outputs turn on;
`spatialCoverage` and `resolution` the chosen network's `networks[]` entry; `recommendedCompute` the run's own
measurement (ADR 0048 section 4: `measured.first` or `again`, with `cores` and `walltime` derived from it, or just the
cores it ran with and its time when its peak memory was not recorded); `uses.modelInputs` the draft's list;
`uses.container` the image the manifest pins for the version, with the `oras` and `https` of `containers/manifest.json`;
and `uses.modelCode` the version with **the tree hash a snapshot pins, which leaves out `gdal_test_files/`** and so is not
the manifest's `treeHash` (computed from the version's `SHA256SUMS`, `wbm_code.snapshot_tree_hash`). What the public bucket
does not give (the manifest, the sums, the image index, the dictionary) is `503 wbm_code_unreadable` before the claim.
`GET /api/v1/jobs/derive/{dataset_id}`
previews the draft the POST would create: it answers with the same fields,
built by the same code, with an empty `id`, and stores nothing and writes no
audit event. The new-snapshot-draft screen shows it until the user saves, so the
defaults stay defined in the backend. A copy takes the snapshot,
slug, `about` (a name it has gets " (copy)", the name cut so the result is at most 300 characters; one it lacks stays absent), model
input, parameters and compute, and nothing of the simulation. A new draft has no name,
and none is stored for it: the name is a label, with no uniqueness rule, and it is
not a path, a SLURM name or the run id (`sim_id`). What the list, a draft's page header and the browser tab's title show for one is made in the frontend (`displayName`, from `defaultName`): the snapshot's short
title (version and years left out) and the run period, "WBM CONUS tutorial
simulation · 2000–2001", with the run id beside it in the list. Only a draft with no snapshot title says
"Untitled (<first 8 of the id>)" in the page; the Run panel asks for the name. The tab's
title follows a saved rename without a reload.

**The draft is one settings page** ([ADR 0053](../decisions/0053-the-new-snapshot-wizard-is-one-settings-page.md), which
replaced the step-by-step wizard and its Reproduce screen). Its sections are the top-level groups of the parameter tree,
the physical processes of a run ([ADR 0052](../decisions/0052-the-wizards-steps-are-the-init-trees-groups-by-process.md),
[model-parameters.md](model-parameters.md) section 5), one under the other, in the order things can be chosen: **Where** (the `region_period` group's first half:
the river network, the routing method, and a stored spatial subset), **Climate** (`climate`), **When** (its second half, `?step=when`: the run period and
spin-up, which must lie inside what the climate data covers; [ADR 0055](../decisions/0055-processes-and-model-parameters-are-sections-of-their-own.md), amendment of 2026-12-07), **Land surface and soil**
(`land`), **Processes** (every module of the tree, wherever the tree puts it, and the processes an output turns on: a row for
each that is on, and **Add a process**, a drawer of all of them), **Model parameters** (the calibration coefficients that apply
to the setup as rows, and **All parameters**, a drawer of the remaining parameters of `rivers_groundwater` and `water_use`;
[ADR 0055](../decisions/0055-processes-and-model-parameters-are-sections-of-their-own.md)), **Outputs** (`outputs`: the
output variables, output scaling and post-processing as rows, then the tracking and output-file parts of the tree) and
**Compute** (`review`: the cores, the estimate they give and the notes of the checks). A dataset is chosen once, on its row
in the section of the process that reads it, and a process (a tree module) is a row of Processes with its trash, and its
datasets and settings in the drawer of its Edit. `DRAFT_STEPS` in `web-gateway/frontend/lib/workspace/draft-wizard.ts` is still the list of steps,
`SETTINGS_SECTIONS` there says which section shows which. A snapshot draft and a draft from a WBM code version share the
page. The page has:

- **the band** (`draft-hero.tsx`): the name (a pencil beside it edits it in place), "Not saved" for a draft nobody has saved,
  what it is based on (linked) and its WBM version, **Search settings or init keys** (Cmd/Ctrl+K), Cancel (a new draft) or
  Delete (a stored one), Save draft, Help, and the tabs **Settings**, **Changes (n)** and **Init file**
  ([ADR 0056](../decisions/0056-the-init-file-tab-the-page-search-and-the-run-dialogs.md)). The Changes tab is what Review's
  list used to be (`draft-changes-tab.tsx`): one line for each section that holds a
  changed parameter with an Edit link, the run's model inputs and where one is swapped, the init's own description behind
  a button, and any change the tree has no field for, with a Remove. The Init file tab (`draft-init-tab.tsx`) is the init as
  it will run, a preview: a line diff against the snapshot's init (Changes only, Whole file), with Copy and Download and
  the lines the gateway writes marked. The search (`settings-search.tsx`, `lib/workspace/settings-search.ts`) finds every row,
  process, coefficient and parameter by label or init key, and brings a pick into view, opening a drawer or a "More settings"
  where that is the way to it.
- **the list of sections** on the left (`settings-nav.tsx`), sticky from `lg` and a row above the sections below it, the
  section being read marked (`useActiveSection`, scroll-spy), with badges (`sectionBadges`): "N left" for the inputs a
  code-basis draft still lacks, "N on" for the processes that are on, "N changed" for the coefficients and parameters the
  draft changes, "Fix" for a section that holds something the client knows is wrong, the cores on Compute.
- **the Run panel** on the right (`run-panel.tsx`, sticky from `xl`, after the sections below it), which is the review: "Ready
  to run", or "Not ready to run" with the submit card listing each problem with a Fix link (`DraftSubmitCard` with
  `panel`), the number of changes (a link to the Changes tab), the cores, the estimated time, what SLURM asks for and
  whether the input cache holds the days (`runFigures`), the published-results notice and a compact card when the snapshot
  already publishes exactly these settings (the button, "Run simulation" as ever, then asks first in a dialog: "Nothing
  has changed", with Cancel, Run anyway and Open the snapshot), Save draft with the save
  status, and the draft's name and description. A draft from a WBM code version also has **essentials** above its sections:
  "N of 7 essentials left" with a button to the next one (`essentials-banner.tsx`).

`?step=<tree group>` (`review` for Compute, `parameters` for Model parameters, which is no group of the tree) is an anchor: opening the address scrolls to that section, the list, a Fix or
Edit link (`goTo`, which also focuses the field and, for the model inputs, opens the Changes tab) and the browser's
back/forward do the same with `history.pushState`, and a draft with no step opens at the top. `?step=period|data|model|output|run`,
the names of earlier versions, open the section that took over (`period` and `data` Where, `model` and `run` Land
surface and soil, `output` Outputs) and `?step=reproduce` the top, and the address is rewritten. Which step edits a field is
`FIELD_STEP` in `lib/workspace/draft-wizard.ts`; a problem with a model-parameter key (`custom`) links to the section of the
role that holds the key (`customAnchor` in `lib/workspace/draft-checks.ts`: Processes for a process's key, Model parameters for
a coefficient or a parameter of the two process groups, else the top-level group that holds it, `customStep`; without the
snapshot's tree the spin-up and run-period keys, the river network and the inputs a code basis must choose are told, anything
else opens Land surface and soil). A refused save knows the keys the server named; a check finding, the paths it names. Nothing holds a section back: the
checks, the published answer and the spool cache are asked when the page opens.

**The wizard for a code basis** (ADR 0050, accepted; **frontend built**; it reads the backend routes above).
The start screen's "Start from scratch" card runs on the latest version of `GET /wbm-code` that is in `startable`, with a
select when there is more than one; the versions that are not in it are listed under the card with why (legacy, withdrawn,
no image pinned). Choosing opens `/workspace/new/code/wbm/<version>?step=region_period` on the preview (`GET /jobs/derive-code/{name}/{version}`), with
nothing stored; Save as draft or Submit creates it (`POST /jobs/derive-code`). The sections are the same as a snapshot draft's, in the same order (`SETTINGS_SECTIONS` in `lib/workspace/draft-wizard.ts`), with the
river network chosen first; a stored code draft
opens like any other. `ctx.code` (not `ctx.dataset`) tells the wizard, and the hooks that took a snapshot id
take a basis ref (`lib/jobs/basis.ts`: the id, or `code:<name>:<version>`) that picks the sibling route.
- *The required inputs* are rows of the steps that hold them (ADR 0054), each an empty "Required" row
  (`DatasetSettingRow`) or the chosen dataset, picked in the dataset drawer (`DatasetPicker`): the river network on Region and period, precipitation and air
  temperature on Climate (a mean, or a minimum and a maximum, chosen above the fields; the other form's fields are
  not drawn; the minimum and maximum form is offered only where the tree has datasets for both, today it has none), soil
  available water capacity and rooting depth on Land surface and soil (soil water as field capacity and wilting
  point is not offered: WBM needs one of the two as a dataset and the catalogue has neither; `offered: false` in
  `show-env.ts`, and a draft that already sets them is still shown in that form). The checks run for a code basis
  as it is edited (after 0.5 s), their `required_input` errors are the text under each empty row, link to the section of
  their key and count in that section's "N left" badge, and the Run panel is not ready while one remains (the submit is
  gated by the same errors on the backend).
- *When*: no default period. The Run period and Spin-up rows are Locked until the forcing is chosen on Climate
  (once the tree is read); then the run period drawer's bar and date limits are the chosen forcing's common coverage
  (`forcingCoverage`), a button offers its whole years, and choosing the start writes the default spin-up, ten loops
  over the run's first year (`withSpinupDefault`, `Spinup.*` keys), until the person edits it.
  Moving the run end back cuts a spin-up that would end after it to the run's last month (`withSpinupWithinRunEnd`).
  A snapshot draft's spin-up cut that way is derived, not the person's: moving the run end later again, or restoring the
  period in one step (`withSpinupFollowingStart` gets the run's earlier end), gives the snapshot's spin-up length back.
  A code draft's spin-up the person has not set is the default for the current run period (`withDerivedCodeSpinup`: the
  default for the start, cut at the run's last month and the forcing's end), however the period got there, so a period
  shortened and then restored, or moved and moved back, has the spin-up a fresh draft with that period has.
- *Output* lists every name WBM accepts for that version, from `GET /repository/wbm-code/{version}/output-variables`
  (names only, from the generated `output_vars/<version>.txt`; `fetchCodeVariables` adds the words and unit of those a
  published snapshot on the version describes) and has no post-processing choice. *The Changes tab* lists every chosen dataset and the Run panel labels the
  compute "estimated from N cells, not measured"; there is no published answer and no spool check. The job page
  names the draft "WBM 23.9.0 · New snapshot"; its publish card is the snapshot draft's, with the form's name field saying the
  snapshot is made from that WBM version and is not based on another.

**The wizard saves only when asked**
([ADR 0028](../decisions/0028-a-new-simulation-is-stored-when-the-user-saves-it.md)).
`/workspace/new/<snapshot id>` is the wizard over a draft that is not stored: it is
filled from `GET /jobs/derive/{id}` and creates nothing until the person presses
**Save as draft** or submits, which derives the draft, sends the edits as one
`PATCH` and opens the stored draft. A stored draft's **Save draft** button, or
Ctrl/Cmd+S, writes its edits; nothing saves by itself. A save sends only the groups that
changed in this tab since it last knew the server's copy (`about` only the changed `name` or
`description`; `parameters`, `slurm_config` and `model_input_ids` each whole or not at all), so a field
another tab saved and this one did not touch is not written back; a field it did change overwrites. While the wizard differs from
what is stored, a reload, a link out of it and Back or Forward ask first
(`web-gateway/frontend/lib/workspace/leave-guard.ts`).

`PATCH /api/v1/jobs/{id}` writes only while `status` is `DRAFT`: the update's
own filter carries the status, so once it has moved past `DRAFT`, or a submit
lands between the read and the write, the answer is `409 not_a_draft` and a
finished simulation's own record cannot be rewritten. `about` is merged key by key (a
key sent as `null` is removed, `about: null` clears the block) and written key by key too
(`$set about.name`, `$unset about.keywords`), so two overlapping edits of different keys both
survive; the merged block is validated whole, and a name, description, keyword or creator name
is stored without the spaces around it and refused when nothing is left of it (422), `parameters`
replaces the stored object and cannot be `null`, and `slurm_config` changes the
fields sent. A start date is checked (below) only when it differs from the
stored one. An edit writes no audit event.

`DELETE` removes a draft, or a finished job together with its files on Anvil
(§5); an active job gets `409 job_active`. `GET /api/v1/jobs` lists the caller's
snapshot drafts, newest change first: `page` and `page_size` (at most 100),
`status` (a status, or `ACTIVE` for the four live ones), `sort` (`updated`, the
default, or `created`) and `user_id`. The list is the caller's own even for staff and admin;
`user_id` naming another owner, or `*` for everyone (what the admin console's
Simulations page sends), needs `job:view:any` and is a `403` without it.
`GET /api/v1/jobs/stats` counts them by status, with the same scope, for the list's
tabs and the console's cards. Another person's draft by id is a `404`. A snapshot draft and a snapshot are
deliberately not the same document: the spec's `runtime.execution` requires `startedAt`, `finishedAt`
and `slurmJobId`, none of which a draft can honestly carry, and a
finished snapshot draft is not itself in `datasets` until someone publishes it —
a step that does not exist yet ([open items
9](../reference/open-items.md) and [10](../reference/open-items.md); **Next**
list *publish a snapshot draft as a snapshot*).

A draft's start date is checked against where its snapshot's model may start a
simulation. WBM writes a simulation's first step into band 1 of an output file, so a simulation can
only start on the first day of one: with `File_Size 'year'` in the init, on
January 1, with `'month'`, on the first of a month. An init that sets neither
`File_Size` nor `Time_Series` is `'year'` too, WBM's default
(`images/wbm-tools-lite/wbm/model/RIMS/WBM.pm` line 495; read from the model
code, no v1 run was taken to the end). `web-gateway/backend/app/services/run_start.py`
reads `File_Size` and `Time_Series` from the init that `simulation.init` names,
over the public HTTPS read of §5, once per snapshot id, with the same patterns
`openghm sim run` uses. `GET /api/v1/repository/datasets/{id}` carries the
result as `runStartAlignment` (`year`, `month`, `none` for `File_Size 'day'`,
another value, or no `File_Size` beside a `Time_Series` key, or `null` when the
init could not be read). The browser holds the same rule in
`web-gateway/frontend/lib/jobs/run-start.ts` (`checkRunStartFor`). The draft
wizard's Region and period step says it once, in one line under the two dates
("Start on January 1 · End on 2001-12-31 · Coverage 2000-01-01 → 2001-12-31",
`web-gateway/frontend/lib/jobs/run-period.ts`); a start that breaks it is flagged in red under the
Start field with the nearest valid one as a one-click "Use …"; Save does
not send such a start, and the Run panel lists it with a link to the
field, which keeps Submit off.
`PATCH /jobs/{id}` (when the start changes) and the submit (every start) answer
`422 run_start_not_aligned` for the same start. A rule that cannot be read
blocks nothing, and the toolkit's own check stays as the last line: it runs when the
changes file (below) sets `MT_Code_Name.Run_Start`, on the init as edited.

The same init also limits the simulation's *end*. With `TA_multi_year_start` and
`TA_multi_year_timestep` both set in its `PostProcessing` block, WBM stops at
start-up unless that year lies inside the simulation: `post_processing` in
`images/wbm-tools-lite/wbm/model/RIMS/WBM.pm` (line 4279) dies with "Aggregation
multi-year start is outside of the run dates..." when the year is before the
run's first year or after its last complete year, whatever the block's `Run`
flag (Anvil job 21016198, `Run => 0`, ran the v2.0.0 snapshot from 2000-01-01 to
2000-12-31 and died of it; the snapshot's aggregation starts in 2001). So a simulation
must start in or before that year and end on or after its December 31. Snapshot
metadata does not hold `PostProcessing`, so the gateway reads the year from the
same init read, once per snapshot id, and sends it as `aggregationStartYear` on
`GET /api/v1/repository/datasets/{id}` (`null` when none is set or the init
could not be read). The browser mirrors the rule in
`web-gateway/frontend/lib/jobs/aggregation-window.ts`, flags it in red under
the Start or End field (a short form: "End on or after 2001-12-31."), and the
Run panel lists it in full. The full sentence names the allowed
range, and says "must end on 2001-12-31" rather than "(allowed: X to X)" when the
coverage leaves one date; the gateway words it the same way
(`aggregation_messages`). The save is not refused:
an edit stores whatever the person is part-way through typing. A date equal to
the snapshot's own is not held to it (the published simulation passed), and December 30
is let through, as a 360-day calendar's last day that the init does not
announce. `openghm sim run` and `sim submit` check the same rule when the changes
file sets `MT_Code_Name.Run_Start` or `MT_Code_Name.Run_End`
(`_check_run_dates_vs_aggregation`, on the init as edited) and stop before staging.

WBM always writes the daily, monthly and yearly output, which is all a published snapshot holds, whenever
the init has a `PostProcessing` block. A draft chooses whether WBM's post-processing also runs after the
simulation, which is the block's `Run => …`: with `Run` true `PostProcessing.pl` runs, and what it
writes depends on the rest of the block, as WBM reads it
(`images/wbm-tools-lite/wbm/model/RIMS/WBM.pm`): climatology files (`_dc`, `_mc`, `_yc`, in the output's
climatology directory) when `Temporal_Aggregation` and `Climatology` (true when absent) are true; yearly
climatologies over each `TA_multi_year_timestep`-year range from `TA_multi_year_start` when both are set;
and spatial aggregation into the output's spatial_agg directory when `Polygon_Aggregation` is set. The same init read as above
gives the snapshot's own choice, which `GET /api/v1/repository/datasets/{id}` carries as `postProcessing`:
`standard` (`Run` false in Perl's sense: `0`, `'0'`, `''`), `climatology` (`Run` true), `none` (no
`PostProcessing` block, or none with a `Run` key of its own, directly in it, not `Run_Start`/`Run_End` or a
`Run` in a nested hash), or `null` when the init could not be read. It also carries what the block sets,
key by key as WBM reads it, as `postProcessingSettings` (`{ run, temporalAggregation, climatology,
climatologyDefault, multiYear: { start, step } | null, polygonAggregation, forks: number | null }`, `null`
where `postProcessing` is `none` or `null`). `climatology` is `Climatology` with WBM's default (true) for an
absent or empty key, which `climatologyDefault` says; `multiYear` is set when both `TA_multi_year_*` keys
are, whatever `climatology` says, and `forks` is null when `Forks` is absent. Whether a setting takes effect
is derived by the reader: climatology files need temporal aggregation, multi-year climatologies need those.
The backend reads the block brace-balanced, top-level keys only, with a reader of its own
(`run_start.post_processing_from_init` and `post_processing_settings_from_init`, tested on the same real
inits as the toolkit's
`openghm.post_processing`). A draft holds the choice as `parameters.post_processing`:
`"standard"`, `"climatology"` or `null`, the snapshot's own, which a new draft starts at and a
draft stored before the field has. Output shows it as one checkbox, "Run post-processing after the
simulation" in the "Post-processing" section (checked is `"climatology"`, unchecked `"standard"`),
showing the snapshot's own value until the draft has one. The line under it says what post-processing
writes for this snapshot's init (derived from `postProcessingSettings`: climatologies of each output variable with
their file count, variables × 3, yearly climatologies over N-year periods from a year, aggregates over
polygons, or that the init sets nothing to write) and gives the snapshot's own
measured post-processing time, `recommendedCompute.postProcessingWalltime`
([metadata-format.md](../reference/metadata-format.md#where-simulation-comes-from)). Below it a read-only
list, "Set in this snapshot's init", shows each setting with its init key: `Run`, `Temporal_Aggregation`,
`Climatology` (marked "(default)" when the init does not say), the multi-year pair, `Polygon_Aggregation`
and `Forks`, with "no effect" beside a climatology or multi-year setting whose parent is off. It is shown
whenever the settings are known, also while the checkbox is disabled, and nothing in it is editable. Its
`Forks` row notes that a run that post-processes uses its job's cores instead: the toolkit sets the staged
init's `Forks` to the cores the job holds (`sim.py`) and puts the init's own value back afterwards. The Outputs section, the submit
confirmation and the job page say "On" or "Off".
A snapshot whose choice is `none` shows the checkbox disabled. `PATCH /jobs/{id}` stores the value with
the rest of `parameters`, and the submit writes `PostProcessing.Run` into the changes file (below), `0` for
`standard` and `1` for `climatology`, only when the value is set and differs from the snapshot's own (a
snapshot whose init could not be read gets the change for any set value, and the toolkit has the last
word). A set value on a `none` snapshot is refused with
`422 post_processing_unavailable`, on the PATCH and on the submit; an init that cannot be read blocks
nothing. A stored value that is neither choice reads as `null`, so an old draft is never unreadable. The
toolkit applies the change to the staged init, and its post-processing step runs, checks and records the
result ([ADR 0025](../decisions/0025-a-gateway-job-runs-the-pinned-toolkit.md)).

**Climatology is switched off, and where on it needs a measurement.** One flat percentage cannot cover both a
tutorial snapshot (about two minutes of post-processing) and the Global one (hours): post-processing time
grows without bound with a snapshot's size and period (the Global snapshot needs about 15 core-hours per
variable-year), and the gateway does not predict it per draft yet. So the backend setting
`CLIMATOLOGY_ENABLED` defaults to false. The measurement stays in place beneath it: when the setting is on,
the walltime of a climatology draft is sized by the snapshot's own measured `postProcessingWalltime`, and a
snapshot without one cannot be asked for climatology. The dataset detail carries
`climatologyAvailable`: true when the setting is on, the init has a `PostProcessing` block with a `Run`
(`postProcessing` is `standard` or `climatology`) and `postProcessingWalltime` is a SLURM time; false
otherwise, including when the init could not be read. `PATCH /jobs/{id}` and the submit refuse
`parameters.post_processing == "climatology"` with `422 climatology_unavailable` while the setting is off, and,
with it on, of a snapshot with no `postProcessingWalltime` (the setting is checked first; on the submit it is
kept as `last_submit_error`; `standard` and `null` are unaffected, and `post_processing_unavailable` keeps its
precedence on a snapshot whose own choice is `none`). The wizard disables the checkbox while it is unchecked, with a line
saying it is not available yet, the same for both causes, when `climatologyAvailable` is not true; a
stored draft that asks for it shows checked, can still be unchecked, and has the 422 on the field. The gate only stops a draft from asking for it:
a snapshot whose own init says `Run => 1` still post-processes when it is run with its defaults, and its
walltime then includes `postProcessingWalltime` where the snapshot has one.

**A draft's model parameters** ([model-parameters.md](model-parameters.md),
[ADR 0038](../decisions/0038-a-run-gets-its-init-edits-as-one-changes-file.md)).
`parameters.custom_params` is `{init key path: string}` (`{"wbmParam.alpha": "3.5"}`), or
`null` for none; `""` on a module's own path (`Glaciers`) switches that module off, and a module the
snapshot has off is switched on by the keys it requires (`Glaciers.glMelt` and `Glaciers.glArea`, each
a dataset of one of the snapshot's model inputs as its container path).
`PATCH /jobs/{id}` checks it when the request carries a non-empty `custom_params` and the
snapshot is still in the catalogue; a PATCH that leaves it out, or sends none, reads nothing.
The check is `web-gateway/backend/app/wbm_init/validate.py` against the parameter tree resolved for the snapshot's WBM
version, with the snapshot's init for the current values (`web-gateway/backend/app/services/model_parameters.py`):
- **Dropped first.** A key whose value equals the snapshot's own (the same text, or the same
  number) is not a change and is not stored, so the draft keeps only real changes, as the
  period overrides do.
- **Refused.** An unknown key, a key outside the version, a key a draft field owns, a locked
  or inert one; a value that is not ASCII, is not in the form of its type, or is outside its
  options or range; an empty value other than a module's switch-off; a field of a module that
  is off and cannot be switched on by this save (the message says why); a module switched on that
  does not set what it requires (the message is at the module's path), or a dataset that is not
  one of the linked model inputs' datasets in the field's unit that WBM can read; a field in a block the init sets from
  a file; and a module switched off while the
  draft's output variables still need it. An output variable the module unlocks
  (`unlocks_outputs` in the tree) must be removed first, and Glaciers is also refused while any
  variable ends in `_pg`; the message is at the module's path and names the variables. The
  variables checked are those sent in the same PATCH, else the stored draft's. The answer is `422` with
  `detail = {code: "invalid_custom_params", message, errors: {path: message}}`, one message per
  refused key, and nothing of the PATCH is written. The wizard keeps the refused keys out of the
  save and shows each message at its field.
- **Unreadable.** The check needs the init: when it cannot be read or parsed the answer is
  `503 init_unavailable`, and a snapshot that names no WBM version the tree covers (22.1.1 or
  23.9.0) is `422 model_code_version_missing`. The submit gives the same answers (below). A
  `custom_params` that names a module the snapshot has off also reads the linked model inputs'
  `metadata.json` and the data inits they list (public reads, kept per process); when they cannot be
  read, what the module would be given is refused with that reason and nothing else is.

`parameters.forks` is `[{path, original, set}]` or `null`: a dataset the draft edits as the run's own copy
([ADR 0039](../decisions/0039-a-draft-edits-a-data-init-as-its-own-copy.md), model-parameters.md section 6).
`path` is the field's init key, `original` the data `.init` it reads, `set` any of `Var_Scale`, `Var_Offset` and
`Units` as text (empty: the copy only repairs the original). The PATCH and the submit check it with
`custom_params` (`web-gateway/backend/app/wbm_init/forks.py`): the same `422 invalid_custom_params`, the
message at the field's path in `errors`, and a read of the original in the linked model inputs (a model input
that cannot be read refuses nothing). A save that sends only `forks` is checked too.

`GET /api/v1/repository/datasets/{id}/model-parameters` serves the tree the wizard renders.
- **Request.** No query. It is open like `GET /repository/datasets/{id}`: it holds nothing the
  snapshot's public init does not.
- **Response.** `{code_version, groups}`: the tree for the snapshot's `uses.modelCode.version`,
  as nested nodes. A `group` has `children`. A `module` has `path` (its init key), `state`
  (`on` or `off`, from the snapshot's init), `switch_off` (the tree allows switching it off and
  it is on), `switch_on` and `switch_on_reason` (the snapshot has it off and everything it requires
  can be given from the linked model inputs; the reason when not), `forkable`, `candidates` (a module that is itself a
  dataset: the datasets it can be given; for one that is on, the datasets it can read instead, with the one it reads now marked `current`), `current` (a module that is itself a
  dataset and is on: what its key holds in the snapshot, text; null otherwise) and `children`. A `field` has `path`, `type`,
  `editable`, `edit_as`, `forkable` (it takes a data `.init`, its modules are on or can be switched on, no file
  sets its block: the draft can edit the dataset it reads as a copy), `covers_part` (the data is meant to cover part of the river network: the chooser does not mark it), `required`, `candidates` (the linked model
  inputs' datasets in the field's unit, with each one's `disabled` reason and `repair`, what a copy fixes in a file WBM
  23.9.0 refuses, on a dataset field of a module that can be switched on; else `null`), `current` (the
  init's value as text, `null` when the key is absent), `default` (resolved for the version), `unit`,
  `options` (`{value, label}`), `min`, `max`, `calibration` and `calibration_source` (its source, or `null`), `show_if` and `doc`. Every node has
  `tier` (`basic` or `advanced`). `editable` is true only for a field that can be set now: a
  scalar, or a dataset field with `edit_as: "number"`, and not when its module is off or a file
  sets its block. `edit_as` is `"number"` for a dataset field whose `accepts` lists a number, which
  the wizard edits as a constant (WBM reads it as that value in every grid cell, replacing the
  dataset), and `null` for every other field. Left out: what the version
  excludes, `locked`, `inert` and never-written keys, keys a draft field owns, and groups
  left empty.
- **Errors.** `404` for an id the catalogue does not hold; `503` with
  `detail = {code, message}` for `init_unavailable` (the init cannot be read; a failed read is
  not tried again for 60 s) and for `model_code_version_missing`.

`POST /api/v1/repository/dataset-coverage` (signed-in, no snapshot) tells the dataset chooser how each candidate lies over
the draft's river network, from the header of its first file; the rule and its tolerance are in
[model-parameters.md](model-parameters.md) ("Coverage of the network").

`GET /api/v1/repository/datasets/{id}/dataset-init?path=/wbm/data/...x.init` serves the values of one data
`.init` of the snapshot's model inputs for the wizard's Edit dataset panel: `{path, name, Code_Name, Units,
Var_Scale, Var_Offset, Time_Series, Start_Date, End_Date}` as text, empty for a key the file lacks. It is open
like `model-parameters`. `422 invalid_path` for a path that is not a data `.init` under `/wbm/data/` or
`/wbm/data_init/`, `404` for an id or a file the catalogue and model input do not have, `503
model_input_unavailable` when the model inputs cannot be read.

**Reading a run's files from several model inputs** (`web-gateway/backend/app/wbm_init/model_input.py`).
A `Source` is the snapshot id and the ids of its `uses.modelInputs`, in order. A container path under
`/wbm/data/` or `/wbm/data_init/` is in whichever linked input lists it in its published `SHA256SUMS`
(read whole once per input id and kept, in ranged chunks eight at a time, one read shared by the requests that wait on it; `source_of` does it, and only for more than one input. The Climate input's is 3.9 MB: about 10 s from a laptop, bandwidth-bound, 2026-11-22): the
first in list order when two list it, the first input when none does (the path is then missing, as
with one input). A folder's names are the union over the inputs, and the wizard's dataset candidates
the union of the inputs' `datasets[]`, each `init` relative to its own input. An input with no
`SHA256SUMS`, or one that cannot be read, is `Unavailable` like any unreadable bucket.

The page draws that tree as its sections, and every key in exactly one place (`placeByPath` in `lib/workspace/placement.ts`): the
four groups that have a section draw their own keys, as rows or under More settings, and a process (a module and what is below
it) is in Processes, a calibration coefficient in Model parameters, and the other keys of the two process groups in its All
parameters drawer; the Changes tab lists the keys the draft changes, a line for each step
([model-parameters.md](model-parameters.md) section 5). The "Settings that can't run yet" block, in Where, holds
only a stored spatial subset.

**Which WBM code a new snapshot draft may use.** A draft runs on its base snapshot's `model/` and
`utilities/`, so the base decides the code. `wbm-code/manifest.json`
([s3-layout.md](../reference/s3-layout.md#publish-a-code-version)) gives each published version a status:
`current`, `legacy` or `withdrawn`. The gateway reads it over HTTPS (`app/services/wbm_code.py`, cached
60 s; a failed read is retried after 15 s) and publishes it at `GET /api/v1/wbm-code`
(`{versions, current, latest, readable}`, public). Every snapshot response carries a top-level
`codeState` beside `uses`: `current`, `legacy`, `withdrawn`, `unlisted` (its version is not in the
manifest), `mismatch` (listed, but its tree hash is neither the manifest's nor, for a version with a pinned image, the one a snapshot made from it pins: `wbm_code.snapshot_hash_of_sums`) or `unknown` (no manifest could be read, or the
snapshot names no code). A new draft may start only from a snapshot whose state is `current` or `unknown`:
`GET` and `POST /jobs/derive/{dataset_id}` answer 422 `wbm_code_not_current` (with `version`, `state`, `current`)
for the others, and the New snapshot wizard offers only the allowed ones. Duplicate, Try again and Copy
start from a draft that already has its base and are not asked. A manifest the gateway cannot read blocks nothing.

A draft's `model_input_ids` is its list of model inputs, or null for its base snapshot's
(`uses.modelInputs`, [ADR 0045](../decisions/0045-a-model-input-holds-one-category-and-a-snapshot-links-the-inputs-it-reads.md),
[ADR 0046](../decisions/0046-a-draft-chooses-its-datasets-and-its-model-inputs-follow.md)). The response
carries `effective_model_input_ids` (the list, or the base's) and `effective_model_input_state`:
`inherited`, `chosen`, or `inherited-missing` (the base links an id the `model_inputs` catalogue does not
hold). The server keeps the list; a save settles it (`web-gateway/backend/app/services/draft_inputs.py`, `_settle` in
`web-gateway/backend/app/api/v1/jobs.py`) and returns the `custom_params` it may have changed:

- a dataset chosen for a marked field from an input the list lacks adds that input at the end;
- an input the draft added that no choice or fork reads any more is dropped, and a list equal to the
  base's is stored as null; an input of the base is never dropped this way;
- a `model_input_ids` that puts another input of the same category in place of a base input replaces
  it, and every marked field that is on and reads a dataset of the old input moves to the new input's
  dataset of the same subcategory and a compatible unit when exactly one matches (a fork on it follows
  and keeps what it sets); any other field keeps its value and the checks name it, as a path no input
  holds. A null puts the base's back the same way;
- repeats, an empty list, ids the catalogue lacks, and a base input removed without a replacement are a
  422 `invalid_model_inputs` (`errors.model_input_ids`); two inputs holding one path with different
  bytes (their `SHA256SUMS` hashes, root-level `metadata.json`, `SHA256SUMS` and readmes aside) is the
  same 422, or `invalid_custom_params` at the field when a choice brought the second input; a manifest
  that cannot be read is 503 `model_input_unavailable`.

Submit settles the list again and refuses a stored one that disagrees. `duplicate` copies the list,
because the parameters it copies choose datasets of those inputs. The checks and the published answer
take the list in their body (`model_input_ids`), and `GET .../model-parameters` and `.../dataset-init`
in their query: a list other than the snapshot's own, in its order, is never answered by the published
output (`model_input_override`).

`model_inputs` holds the same envelope shape for the other published
artifact: a model input's own `metadata.json` under `document`, written by
`POST /api/v1/repository/model-inputs`, which **admin and staff** may call (`repository:manage`),
the people who upload the bytes themselves. Both write paths build
`document` with `exclude_none=True`, and that is not a detail: dumping the
model without it materialises every declared-but-absent optional field as
`null`, and an absent field and a `null` are different things to JSON
Schema. Both collections held documents that failed validation against
their own spec until this was fixed — `about.creator[].orcid` and
`about.relatedLink` were the visible cases — so `document`'s "verbatim" is a
property the write path has to actively preserve, not one it gets for free.

**Registering an artifact does not prove it exists.** The backend has no S3
client and no credentials by design (§5), so it cannot discover what has
been published, nor verify that the bytes behind a document are really in
the bucket. Registration is always "someone tells the gateway", never "the
gateway finds out", and the catalogue and the bucket can drift. For a
snapshot published from a draft the gateway is told by its own publish job:
publishing (§5) mints the id, writes `metadata.json`, uploads, verifies the
upload anonymously, and only then registers. `POST /repository/datasets`, the
manual write path, needs the repository-manage permission. A model input is
published by a maintainer with `openghm model-input publish`
([ADR 0045](../decisions/0045-a-model-input-holds-one-category-and-a-snapshot-links-the-inputs-it-reads.md))
and reaches the catalogue by the maintainers' resync; nothing in the gateway
publishes one.

MongoDB runs as a StatefulSet with a PersistentVolumeClaim
(`ops/k8s/base/mongo.yml`). That is the one place cluster state exists, and
it predates the rule against it in [`../../AGENTS.md`](../../AGENTS.md) — which
governs what the *snapshot* pipeline deploys, not the gateway's database.

### The Data Repository

`/repository` is **one mixed list** of snapshots and model inputs, filtered by
facets and sorted and paged by the server. It reads
`GET /api/v1/repository/catalogue`
(`web-gateway/backend/app/api/v1/repository.py`; the logic is pure and lives in
`web-gateway/backend/app/services/catalogue.py`). Both collections are read whole and filtered in
memory, as the older list routes do; there is no text index.

Each item is the response of its kind (`DatasetResponse` or
`ModelInputResponse`, [metadata-format.md](../reference/metadata-format.md#the-gateways-catalogue))
plus a computed `kind`, `"snapshot"` or `"model-input"`. The response is
`{ items, totalCount, totalPages, page, facets }`.

**Query parameters**, all optional: `q`; `type` (`snapshot` or `model-input`,
anything else is `422`); the facet parameters below; `year_start`, `year_end`;
`spatial_res_min`, `spatial_res_max` (degrees); `north`, `south`, `east`, `west`
(a bounding box in decimal degrees, EPSG:4326); `sort`
(`relevance` default, `newest`, `title-az`, `title-za`, `coverage-start`); `page` (>= 1);
`page_size` (default 10, 1 to 100). Facet and `type` parameters **repeat**
(`?tag=a&tag=b`); they are not comma lists, because a value can
contain a comma.

| Facet parameter | Spec field | Label | Applies to |
|---|---|---|---|
| `type` | the item's kind | "Model Snapshot", "Model Input" (fixed order, always both) | both |
| `category` | the model input's top-level `category` ([categories/1.0.0.json](../../schemas/model-input-spec/categories/1.0.0.json)) | the value | model inputs |
| `subcategory` | the distinct non-empty `datasets[].subcategory` of a model input, in order of first appearance (also returned on the item as `subcategories`); each option also carries its `category` so the sidebar can nest it | the value | model inputs |
| `tag` | `about.tags[]` (an item with three tags counts in three options; vocabulary in [metadata-format.md](../reference/metadata-format.md#abouttags)) | the value | both |
| `keyword` | `about.keywords[]` (exact string match, case-sensitive) | the value | both |
| `creator` | `about.creator[].name` | the value | both |
| `license` | `about.license` | the value | both |
| `output` | `simulation.outputVariables[].name` | `fullName` | snapshots |
| `forcing` | `simulation.inputVariables[].role` | the raw role (the UI humanises it) | snapshots |
| `process` | `simulation.activeProcesses[]` | the value | snapshots |
| `wbm` | `uses.modelCode.version` | the value | snapshots |

**Semantics.** Values within one facet are OR, different facets are AND. A
filter a kind cannot satisfy excludes that kind: a model input has no output
variables, forcing, processes or container, so any selection in those four
facets leaves only snapshots. A snapshot has no category, so a `category` selection
leaves only the model inputs of the selected categories; likewise a `subcategory` selection leaves
only the model inputs that have at least one of the selected subcategories.

- `q` is a case-insensitive substring over `about.name`, `about.description`,
  `about.keywords` and `about.tags`.
- `year_start`/`year_end` select by overlap with the temporal coverage (a start after the end is
  422 `invalid_year_range`, as an inverted box is refused)
  (`simulation.temporalCoverage`; a model input's `coverage.temporalCoverage`).
  An artifact with no temporal coverage, which a climatological model input
  may not have, never matches an active year filter.
- `spatial_res_min`/`spatial_res_max` compare a snapshot's
  `spatialResolutionDegrees`. A model input matches when **any** of its
  `networks[].resolution` is in range; networks without one are ignored, and
  a model input with none never matches an active resolution filter.
- `north`/`south`/`east`/`west` select by overlap with the spatial coverage
  (`simulation.spatialCoverage`; a model input's `coverage.spatialCoverage`,
  the union over its networks and datasets), edges touching included, the
  same rule as the years. The filter is active only when all four are given;
  a partial box, a south above the north, or a value outside -90 to 90
  (latitudes) or -180 to 180 (longitudes) is `422` with `detail.code`
  `invalid_bounding_box` and a message that names the fault. A west above the
  east is a box across the antimeridian, its longitudes `[west, 180]` and
  `[-180, east]`; so is a coverage with `westlimit` above `eastlimit`, and
  180 and -180 count as the same meridian. An item with no spatial
  coverage never matches an active box; both specs require one, so none does
  today. The UI takes the four edges as numbers (the Region group of the
  sidebar, and of the snapshot picker's "More filters" dialog).

**Facet counts** are disjunctive. For each group, the count is the items that
match `q`, the ranges, the box and every *other* group's selection, ignoring the group's
own, so choosing one option leaves its siblings' counts visible. A selected
value with no match is still listed, with count 0; other zero-count options
are not. Groups sort by count descending, then label case-insensitively;
`type` keeps its fixed order, `category` follows the order of the categories list, and `subcategory` goes by category, then the list's order within it, then order of appearance. `facets.yearBounds` is `{min, max}` over the
whole unfiltered catalogue (earliest start year, latest end year), or `null`
when nothing has a temporal coverage.

**Order** is deterministic and ends in the id. `newest` is
`about.datePublished` descending, then name, then id. `title-az` and `title-za`
sort by `about.name` case-insensitively. `relevance` with a `q` scores a name
hit 3, a keyword or tag hit 2 and a description hit 1, summed, highest first, and
breaks ties as `newest`; with no `q` it is `newest`.
`coverage-start` puts the earliest temporal coverage start first
(`simulation.temporalCoverage.start`; a model input's
`coverage.temporalCoverage.start`), items with no coverage last, and breaks
ties by name, then id. The single-kind `/datasets` and `/model-inputs` routes
do not take it.

`GET /repository/datasets` and `GET /repository/model-inputs` stay as the
separate, single-kind lists. The snapshot chooser
(`/workspace/new/snapshots`) does not read them: it asks this route for `type=snapshot`
twelve to a page, with the search, every filter the Data Repository has but the
type it fixes, and its facet counts. The filters come from one definition in the
frontend (`CATALOGUE_FILTER_GROUPS` in
`web-gateway/frontend/lib/repository/catalogue.ts`), which also says, per group,
whether the picker's compact panel shows it (`picker`: tags, years, resolution);
a "More filters" button there opens a dialog with all of them, so a filter added
to the definition is in the picker without a second edit
([ADR 0028](../decisions/0028-a-new-simulation-is-stored-when-the-user-saves-it.md)).

`GET /repository/mine` (signed in) is the one catalogue read that needs a
session: the same two item shapes, with `kind`, for what the caller owns, plus
each item's `visibility` and `registeredAt`. No paging, no facets.

**A snapshot's page** (`/repository/[id]`) lays out the description, the spatial
coverage map, the output variables, the active processes, related links, a
citation card, the Download section (§5), the facts of the record and an execution
card (the pinned code and container, each linked model input, and the run's SLURM record), and
it carries schema.org `Dataset` JSON-LD. The hero's "Run this snapshot" opens the
unsaved settings page (`/workspace/new/<id>`); with the Workspace
off it is a Coming soon chip. A model input's page shows its category and lists its
networks and datasets instead. `/snapshots/<id>`, the form a published snapshot's `about.url` takes,
redirects (temporarily) to `/repository/<id>`.

### The Community page

Everything on `/community` and its detail pages except the labels is written by
admins in `/admin/community` and stored in the gateway's own database, in the
collections above ([ADR 0034](../decisions/0034-community-content-lives-in-the-gateway-database.md)).
The routes are in `web-gateway/backend/app/api/v1/community.py`, two routers in
one module; what content may contain is checked in
`web-gateway/backend/app/services/community_content.py`, and uploads are
handled in `web-gateway/backend/app/services/community_files.py`.

The anonymous answers (`GET /community` and the detail pages) carry no `updated_by`, an internal user id: it is on
the admin models only (`Admin*` in `app/models/community.py`).

**Public**, anonymous, under `/api/v1/community`: `GET /` (published settings,
workshop cards, tutorial cards and publications in one response),
`GET /workshops/{slug}`, `GET /tutorials/{slug}`, `GET /news/{slug}` (published only, else 404; a news post without a body has no page, so 404 too) and
`GET /files/{file_id}` (streams the bytes: `Cache-Control: public,
max-age=31536000, immutable`, `X-Content-Type-Options: nosniff`, `inline` for
images and PDFs and `attachment` for the rest).

**Admin**, under `/api/v1/admin/community`, all needing `content:manage`, which
the `admin` and `staff` roles hold: `GET`, `POST`, `GET|PUT|DELETE /{id}` for
`workshops`, `tutorials`, `publications` and `news`; `POST /tutorials/reorder`;
`GET|PUT /settings`; and on `/files`, `POST` (multipart field `file`), `GET` (the
media library's list) and `DELETE /{id}`. A slug already in use is `409 slug_taken`.
The lists act on several rows at once: `POST /{workshops|tutorials|publications|news}/bulk`
with `{"action": "delete" | "publish" | "draft", "ids": [...]}` and
`POST /files/bulk-delete` with `{"ids": [...]}`, 1 to 200 unique ids each.
They answer `{"done": [...], "missing": [...]}`: an id with no item is
reported, not an error, and the rest are still done. A file that a workshop,
tutorial, news post or publication still uses (cover, link or body, drafts
included) is not deleted: `DELETE /files/{id}` and `files/bulk-delete` answer `409 file_in_use`, the message
naming the items, and a bulk request deletes nothing then. `publish` and `draft`
change only `state`, `updated_at` and `updated_by` (the console calls the states Visible
and Hidden).
Every write is an audit event in the `content` category, `community.<kind>.create`,
`.update` or `.delete`, `community.tutorial.reorder`, `community.settings.update`,
`community.file.upload` and `community.file.delete`, with the item's id as its
target. A bulk action writes one event per item, named as the single-item
route names it (a state change is `.update`).

### The home page's "Latest Snapshots & News"

The cards on `/` are a feed over three sources, set up by admins in
`/admin/home/updates` and `/admin/home/news` (ADR 0034). The routes are in
`web-gateway/backend/app/api/v1/home.py` and the composition in
`web-gateway/backend/app/services/home_feed.py`.

- **Sources.** Published news posts (by their own `date`), published workshops
  (by when they were announced, `created_at`, tag Community Event) and datasets
  whose envelope `visibility` is not `private` (by `registered_at`; title and
  summary are `document.about.name` and `.description`, the link is
  `/repository/<id>`, and the card draws the snapshot's coverage map). A news post's tag is one of `announcement`, `dataset`,
  `event`, `other`. A post with a body has a page `/news/<slug>`;
  without, its card links to `link_url`; without that, it is not a link.
- **Settings**, one document in `site_settings`: `title`, `eyebrow`, `count`
  (1 to 12, default 3), `sources` `{news, workshops, datasets}` and `pins`
  (ordered `{kind, id}`, at most 12). A pin shows first, in order, while its
  item exists and is published or public, whether or not its source is on; a pin
  whose item is gone or hidden is skipped, and the admin page flags it. The rest
  is the newest of the enabled sources, `count` cards in all.
- **Public**, anonymous, `/api/v1/home`: `GET /updates` returns `{settings, items}`;
  `GET /updates/all` is the `/news` page, the enabled sources newest first, at
  most 60, pins not special.
- **Admin**, `/api/v1/admin/home`, `content:manage`: `GET|PUT /settings` (a pin
  must exist, else `422 unknown_pin`; the response lists each pin with whether it
  shows), `GET /candidates?q=&kind=` (what can be pinned, newest first, at most
  50), `POST /pins` and `DELETE /pins/{kind}/{id}` (used by the pin buttons in the
  News and Workshops lists; `409 pins_full`). Audit events `home.settings.update`,
  `home.pin.add`, `home.pin.remove` and `community.news.*`.

If the backend does not answer, the home page leaves the section out.

A workshop's `status` (`upcoming` or `past`) is derived at read time: past once
its last day, `end_date` or else `date`, is before today in the site's time zone,
America/Indiana/Indianapolis (`SITE_TIME_ZONE`). `date` is
optional: a workshop with no date yet is upcoming and listed after the dated
ones, and `end_date` needs a `date`. Rich text is
stored as ProseMirror JSON limited to a whitelist of nodes and marks, with links
and image addresses checked on write, at most 512 KiB; the frontend draws it
with its own renderer and never sets raw HTML. A workshop has a cover image;
any other photo is an image node in its body, so there is no gallery. An upload
is at most 25 MiB, read as it arrives, and its extension, declared type and
first bytes must agree; SVG is not accepted. A file is addressed `/api/community/files/<24-hex id>`, the
Next.js route that proxies the backend.

## 5. The two paths that leave the cluster

### Data — links, not bytes

The backend holds no S3 credentials, and there is no S3 client in
`requirements.txt`. It concatenates `S3_PUBLIC_BASE_URL`, a bucket and a key
into a public HTTPS string and returns that; the browser downloads from Anvil
S3 directly, bypassing the API. What the backend reads itself, it reads
anonymously with plain `httpx`, and only in small pieces:

- a snapshot's init (`web-gateway/backend/app/services/run_start.py`), to
  learn what it asks of a simulation's dates;
- a snapshot's `wbm_output/` listing (`published_answer.py`), to tell
  whether its published output answers a draft
  ([simulation-reuse.md](simulation-reuse.md) §3);
- one folder of a published tree, or the first 256 KiB of one file, for the
  files page (`tree_browse.py`, below);
- a folder's objects, one after another, to write it as a ZIP
  (`tree_archive.py`, below);
- a run's output on Anvil scratch, listed and read over SFTP, to write it as a
  ZIP for the run's owner (`run_files.py`, "Downloading a run's output" below);
- for a snapshot's Download card, the container's size (one `HEAD`,
  `tree_browse.sizes`) and a summary of its `wbm_output/` (a listing with no
  delimiter, `tree_browse.output_folders`), both kept since a published
  object never changes.

The bucket allows `GET` and `HEAD` by CORS from this site's origins only (set 2026-11-20,
[ADR 0043](../decisions/0043-prepared-downloads-share-one-dialog-and-a-run-file-comes-down-as-it-is.md)),
so a page of the gateway can read a published object from script, which is how a single file is
saved; listing, sizing and ZIPs still go through the backend. A page of any other origin can only
follow a link.

Two read routes return those strings for a published artifact:
`GET /api/v1/repository/datasets/{id}/links` and
`GET /api/v1/repository/model-inputs/{id}/links`. They are open like the other
`GET` routes, and an unknown id is `404`. A tree is thousands of files, so a
response is the prefix (`snapshots/<id>/`, `model-inputs/<id>/`) plus its
`metadata.json` and `SHA256SUMS`. A snapshot's also carries the fetch command
(`openghm snapshot fetch <id>`), the container's `uses.container.https` and the
`modelInputs`: one entry per `uses.modelInputs`, in order, with its id, its
`model-inputs/<id>/` prefix and, when the `model_inputs` collection holds it, its `name`,
`slug` and `category`; a model input's carries
`openghm model-input fetch <id>`. The strings are built from the stored
document and the two settings on each request, and nothing checks that the
objects exist. A snapshot's response adds `containerSize` (null when the
`HEAD` did not answer `200` within 3 s) and `output`: one entry per
`wbm_output/<run>/<folder>/` with the count and bytes of the files under it,
empty when the listing failed or ran past 20 pages.

The detail pages render them in a Download section, kept small and built
for the two reasons to come. A snapshot's opens with its **output**, which is
nearly all of its bytes (the Global v1.0.0 snapshot: 486 GiB, 452 GiB of it
daily): its size and two doors, **Download a subset** and **Output files**,
into one dialog with a tab for each (below, "Reading output"). Then
**Reproduce the run**: the code and init (the files page), each model input
(its name, category and page) and the container (a direct download), and `openghm snapshot
fetch`, which gets those three and never the output. `metadata.json` and
`SHA256SUMS` are not offered by themselves; the fetch reads them and the files
page lists them. The section streams in under a `Suspense`, since the output
listing can take seconds the first time. When the links cannot be had the page
still renders and the section says "Downloads are unavailable right now" with a
Try again button (a 404 leaves the section out). A model input's section is the
fetch command, the files page and the S3 address.

The section's **Browse** links open `/repository/<id>/files` (or
`/repository/model-inputs/<id>/files`), which walks the tree a folder at a
time, with `?path=` naming the folder and `?file=` the file open in a
preview. It reads two open routes per kind, under `datasets/{id}` and
`model-inputs/{id}`:

- **`GET …/files?path=<folder>&cursor=<token>`** is one `ListObjectsV2`
  page of one folder (a `/` delimiter, `max-keys=1000`):
  `{ id, path, folders: [{name, path}], files: [{name, path, size,
  lastModified, url, previewable}], nextCursor }`. `nextCursor` is the
  bucket's continuation token, passed through rather than followed, and the
  page offers **Load more** while it is set. No published folder holds more
  than 366 entries yet, so paging has run only against
  a token taken mid-folder. `previewable` is false for a name with a binary
  extension (`.nc`, `.tif`, `.dat` and the like). A published tree is
  immutable, so a non-empty page is kept in the process by prefix and
  cursor, 512 at most.
- **`GET …/files/preview?path=<file>`** is one `GET` of the first 256 KiB:
  `{ path, size, kind: "text" | "binary", text, truncated }`. The bytes are
  text when they hold no NUL and decode as UTF-8, a character cut at the end
  of the range aside. It is not kept.
- **`GET …/files/folder?path=<folder>`** totals a folder at any depth, by a
  listing with no delimiter (at most 20 pages): `{ path, files, bytes,
  limit_bytes, fits, complete, url }`, `url` being the folder's public HTTPS URL.
  `fits` is whether the folder is at most 10 GiB, the most one ZIP may hold ([ADR 0041](../decisions/0041-the-zip-limit-is-10-gib.md)). A listing cut off at the cap answers
  `fits: false, complete: false` with the counts it reached. A complete answer
  is kept in the process like a page.
- **`POST …/files/archive`** streams entries of one folder as one ZIP
  ([ADR 0036](../decisions/0036-a-folder-downloads-as-a-zip-up-to-500-mb.md)).
  The body is a form (a `folder`, and a `names` field for each entry) or JSON
  `{ folder, names }`: 1 to 1000 names, each a file name or a folder name
  ending in `/`, directly inside `folder` (`422 invalid_path` for any other
  shape, `422 invalid_selection` for a count or body out of range, `404
  path_not_found` for a name the folder does not hold). It is a POST so that a
  browser form can carry the names and the browser itself takes the response to
  disk. A file is stored as its name, a folder as its name and what is under it
  at any depth. It lists afresh, finding the names in `folder`'s listing and
  each folder's objects in one listing of at most 20 pages shared by all of
  them, and answers `413 selection_too_large` (with `bytes` and `limit_bytes`)
  before sending anything when the total is over 10 GiB or could not be listed
  whole. The file is `<id>-<name>.zip` for one entry, else `<id>-<folder's name,
  or "files" at the root>.zip`. Entries are stored, not
  deflated (NetCDF is compressed already), written by the standard library's
  `zipfile` to a buffer with no `tell()`, which makes it put each entry's
  checksum after its data. Each object is read anonymously over one client
  (`tree_archive.py`): up to 8 are requested ahead of the one being written,
  one buffered whole only if it is at most 16 MiB and the buffered total stays
  within 64 MiB, a larger one streamed in 64 KiB pieces in its turn; the
  output order is the selection's, and a failed read ends the response and
  cancels the others. The exact length
  follows from the listed sizes and names, ZIP64 records included (`archive_length`,
  checked against `zipfile`'s own output in the tests), and is sent as `Content-Length`
  at any size. The ZIP is not resumable: it is one stream whose directory needs every
  file's checksum, and the form that asks for it is a POST.
  At most `ARCHIVE_MAX_CONCURRENT` (6; the SSH connection to Anvil accepts 10 channels, so
  at most 8) archives are written at once per process; another is `429
  archive_busy`, not queued (the Next.js proxy asks again twice, 0.5 s and 1.5 s
  later, since another backend pod may have a place). A read that fails once the response has begun
  ends the connection without a clean finish (and is logged), so the browser
  shows a failed download.

The frontend passes both routes through
(`web-gateway/frontend/app/api/repository/{datasets,model-inputs}/[id]/files/{folder,archive}`).
Every row of the files page's table and of the output dialog's browser starts
with a checkbox (the header's ticks the rows loaded so far), and a bar over the
table totals what is ticked: files at their listed size, a ticked folder by its
`…/files/folder` summary, asked once per folder while the view is open. Over
10 GiB, or with a folder the summary could list only in part, the bar's
**Download ZIP** is off and says so before anyone clicks, and the bar gives the
anonymous `aws s3 sync` that copies the ticked entries instead: the folder
itself when one folder is ticked, else the viewed folder with an
`--exclude "*"` and one `--include` per entry, so the tree is kept. Otherwise, from 1 GiB, it first asks in a dialog (the size, that an interrupted
ZIP starts over, and for a published tree the `aws s3 sync` that can resume), and then it starts the
download through the shared download dialog
([ADR 0043](../decisions/0043-prepared-downloads-share-one-dialog-and-a-run-file-comes-down-as-it-is.md)):
the dialog opens at once, says the ZIP is being prepared, then shows progress, and shows a
refusal the backend still gives. A single ticked file is not zipped, and each file row has a
download button. A published file comes from its S3 URL: the page asks its `Content-Type` (`HEAD`,
allowed by the bucket's CORS) and hands one the browser would save to the browser itself, and reads
and saves one it would show (text, JSON). A run's comes from `GET /jobs/{id}/files/download?path=`
as it is, over SFTP, through the same dialog.

An unknown id is `404`. A path that is absolute, has an empty, `.` or `..`
segment, a backslash or a control character, or is over 900 characters is
`422 invalid_path`. Nothing under a folder, or no such file, is
`404 path_not_found`. A bucket that cannot be read is `503
listing_unavailable` or `preview_unavailable`. A file's checksum and a look
inside a NetCDF file are not shown.

The bucket is `S3_BUCKET`, set to `openghm` — the one bucket this project
has, with every artifact under a prefix
([`../reference/s3-layout.md`](../reference/s3-layout.md)). There is
deliberately no output-bucket setting. A simulation's output stays on Anvil
scratch and reaches S3 only when it is published as a snapshot
([ADR 0023](../decisions/0023-simulation-output-stays-on-scratch.md)), so there is
no job-output link to return; its owner downloads it as a ZIP the backend reads over
SFTP ([ADR 0040](../decisions/0040-a-runs-output-on-scratch-downloads-as-a-zip-up-to-500-mb.md),
"Downloading a run's output" below).

### Jobs — SSH, and no queue

A snapshot draft is created as a DRAFT (`POST /jobs/derive/{dataset_id}` or
`POST /jobs/{id}/duplicate`) and edited with PATCH, including its `slurm_config`
(the cores; a walltime a stored draft or a client still holds is ignored).
`POST /jobs/{id}/submit` then **awaits the SLURM submission in the request**.
There is no worker and no broker.
`web-gateway/backend/app/services/slurm.py` holds one lazily created
`slurmly.SlurmSSHClient` behind an asyncio lock. It runs `sbatch`, `squeue`,
`sacct`, `scancel` and the log tail over that one SSH connection, as
`x-openghm` (`ANVIL_SSH_USERNAME`), with the key from `ANVIL_SSH_KEY_CONTENT`, or
the file `ANVIL_SSH_KEY_PATH` names (the local stack mounts one,
[local-development.md](local-development.md)); where the deployed key lives is
`ops/docs/reference/secrets.md` (private).

**What a job runs** ([ADR 0025](../decisions/0025-a-gateway-job-runs-the-pinned-toolkit.md)).
slurmly writes the `#SBATCH` lines and its module preamble.
`web-gateway/backend/app/services/job_script.py` renders the body. The body runs the `openghm`
toolkit installed on Anvil at `ANVIL_OPENGHM_HOME`, whose directory is named
for the public commit it was built from:

1. `openghm snapshot fetch <id> --no-model-input` into `ANVIL_CACHE_DIR/snapshots/<id>`, then
   `openghm sim fetch-inputs` on that tree, both held under `flock ANVIL_FETCH_LOCK`. The lock lives on `/home`, because
   `flock` on the GPFS scratch filesystem only locks within one node. The
   first verifies the tree and the pinned image, the second the model inputs, and
   both download what is missing. `sim fetch-inputs` gets the changes file and, when the
   draft's list of model inputs is not the snapshot's, the `--model-input` ids that
   `sim run` gets, and leaves out the days of daily datasets that this run cannot read
   ([ADR 0062](../decisions/0062-a-run-fetches-the-days-it-reads.md)): the cache may hold
   part of an input, and `sim run` refuses to start when a day it needs is not there.
   A toolkit without that command fails every job, so the two are deployed together.
   Snapshot, code and image files are hashed every time. A model input file is hashed when it is downloaded, when its size or
   times changed, and when it was last hashed 14 days ago
   ([ADR 0061](../decisions/0061-a-cached-model-input-is-not-hashed-by-every-run.md)):
   hashing the 27.6 GB climate input took 11 min 46 s of SLURM 23057844
   (2026-12-28). It all happens under the lock, so one job's fetch is what the
   next one waits for.
2. `openghm sim run` on that tree, with `--id <sim_id>`, `--walltime <the
   `--time` the job asks SLURM for>` and `--spool cache`: the run links the days
   the shared spool cache holds and hands it the days it built after exiting 0
   ([simulation-reuse.md](simulation-reuse.md) §4), and its lease on them lasts
   as long as the job can. When the draft differs from the snapshot, it also gets
   `--changes "$OG_WORK_DIR/changes.json"`, a file the script writes itself before
   the fetch (below). When the draft's list of model inputs is not the
   snapshot's, as an ordered list, every id of it follows as `--model-input <id>`;
   otherwise the body is what it was before lists existed, spool key included.

**The changes file** ([ADR 0038](../decisions/0038-a-run-gets-its-init-edits-as-one-changes-file.md)).
A draft's edits to its snapshot's WBM init reach `sim run` as one JSON file, not as
options (`job_script.render_changes_file`):

```json
{
  "code_version": "23.9.0",
  "set": {
    "MT_Code_Name.Run_End": "2001-06-30",
    "Output_vars": "runoff discharge",
    "PostProcessing.Run": 1
  }
}
```

- **Keys** are init key paths. A submit sets up to four from the draft's own fields, and only
  the ones whose value differs from the snapshot's own (`job_script.run_overrides` decides, as
  it did when each was a flag): `MT_Code_Name.Run_Start` and `MT_Code_Name.Run_End`
  (`YYYY-MM-DD`), `Output_vars` (the variables joined by one space) and `PostProcessing.Run`
  (the integer `0` for `standard`, `1` for `climatology`). It adds one entry for each key of the
  draft's `custom_params`. A draft that differs nowhere writes no file and passes no
  `--changes`: it runs the published init.
- **Dataset copies** (`"forks": [{"from", "to", "set"}]`, [ADR 0039](../decisions/0039-a-draft-edits-a-data-init-as-its-own-copy.md)):
  one entry per distinct copy of a data `.init` the draft edits. `to` is `/wbm/wbm_init/datasets/<original
  basename>__<8 hex>.init`, named by the gateway (`forks.copy_path`), `set` the values as JSON numbers
  (`Var_Scale`, `Var_Offset`) or text (`Units`). The field's key is in `set` with the copy's path: a fork
  does not repoint the run init by itself. `render_changes_file` takes the list as an argument and writes the
  key only when there is one, so a draft without copies has the file it had.
- **Custom parameters** are checked again at submit, against the tree, in the same way and
  with the same `422 invalid_custom_params` as the PATCH: a stored draft is not trusted. What
  now equals the snapshot's value is dropped again. They are then typed by their field
  (`validate.typed_changes`): an `int` and a `bool01` become integers, a `number` a number, a
  module switched off `""` and every other value text; a dataset field edited as a number
  (`edit_as`) is sent as a number, as a `number` is. A setting the init holds under an alias
  is written to the alias. The draft's own fields win for their own keys, though the two never
  overlap, since a key a draft field owns is refused as a custom parameter. A key must be an
  init key path and a value a string or a finite number, or the render raises
  `422 invalid_parameters`.
- **`code_version`** is the snapshot's `uses.modelCode.version`
  (`job_script.model_code_version`), which the toolkit checks against the snapshot it
  runs. A draft with changes whose snapshot names no version is refused with
  `422 model_code_version_missing`, before anything is queued (custom parameters are
  refused by the same code earlier, when the snapshot has no version the tree covers).
- **The script writes the file.** The body puts the JSON into
  `changes.json` in the job's work directory (`$OG_WORK_DIR`) with a quoted heredoc (`<<'OPENGHM_CHANGES'`, after
  `mkdir -p "$OG_WORK_DIR"`), so bash expands nothing in it. The JSON is
  `json.dumps` with sorted keys and `ensure_ascii`, which makes it ASCII (WBM 23.9.0 aborts on
  any other byte) and gives no line that could end the heredoc. A continuation job
  (ADR 0037) runs the stored script as it is, and so writes the same file again. Each
  value is checked as it was when it was a flag (a real date, output variables made of
  letters, digits and underscores, a `Run` of `0` or `1`) and refused with
  `422 invalid_parameters` otherwise.
- **The toolkit's checks** stay as they were and run on the init as edited
  (`openghm.sim.build_persim_init`): run-start alignment, the aggregation window, and
  the refusal of `PostProcessing.Run` on an init with no `PostProcessing` block. The
  applied file is recorded in the run's `simulation.json`.

Before the fetch the body turns SLURM's requeue off for its own job: Anvil
requeues a batch job after a node failure (`JobRequeue=1`, `MaxBatchRequeue=5`,
read from Anvil's SLURM configuration), and the requeued run would write the same `sim_id` into the
same work directory, over the first attempt's half-written output, while the
gateway saw one job. slurmly has no `--no-requeue` field, so the body runs
`scontrol update JobId=$SLURM_JOB_ID Requeue=0` (a failure of it is a warning,
not a failed job). A run SLURM requeued before that happened has
`SLURM_RESTART_COUNT` above 0: it fetches and runs nothing, records
`restart_count` in `outcome.json` and exits 75. The publish job keeps the
requeue, because a rerun of `openghm snapshot publish` is idempotent.

Each step runs through a `step` wrapper that records its exit code, and an
`EXIT` trap (with `TERM`, `INT` and `HUP` trapped too) writes `outcome.json`
into slurmly's job directory with the toolkit venv's Python
([ADR 0026](../decisions/0026-how-a-job-verdict-is-reached.md)). The record
holds the phase reached, each step's exit code, whether the simulation was staged,
the WBM markers its log holds (`All Done!`, `Failed to warp`, `Nothing to do`) and
log tail, the output manifest, and `post_processing`: the toolkit's own record
(`simulation.json`) of the post-processing the run's init asks for, copied whole,
or null when the init does not ask or the file holds none. The script exits non-zero when those facts
are not a success, so SLURM's state agrees. The body's schema is the docstring
of `job_script.py`. WBM prints `Failed to warp` to its **stderr**, not to its
log, and exits 0, so the record cannot hold it: `classify` also looks for the
markers (`WBM_MARKERS`) in the stderr tail, and a run that did this ends
`wbm_silent_failure` although SLURM said `COMPLETED`.

SLURM is asked for `--cpus-per-task` and `--time`, which `slurm.resolve_compute` resolves
once; the same string is `sbatch --time` and `sim run --walltime`:
- a snapshot with `recommendedCompute.measured.first` is **estimated** (ADR 0048,
  `compute_estimate`): time `T = E` for `d ≤ D`, else `F + p·d` on the line through the entry and the
  snapshot's reference run (`runtime.execution.elapsedWalltime` over `DraftShape.reference_run_days`;
  proportional to the days when that is absent or not longer and slower); when the snapshot also has a
  `measured.again` of the same period, at least the same line through `again` plus `(E − E_again) / u_e`
  for each of the draft's new dates `u` (`cross_rules.distinct_days`: the union of its spin-up and its
  run, a first run's spool-building cost; `u_e` the entry's period), plus, on another river
  network, `3.7e-5 s × (c − C) × d` (never below zero); memory `R = M` plus `14.3 KB × (c − C)`
  (never below zero). `E`, `M`, `D` and `C` are the entry's elapsed time, `maxRss` (sacct's
  K, M, G and T are powers of 1024), simulated days and network cells; `d` is the draft's
  simulated days (spin-up days × loops plus the run period, `cross_rules.simulated_days`) and
  `c` its network's `networks[].cells`. Cores are `max(1, ceil(1.25 × R / 1896 MiB))`, or the
  draft's own `slurm_config.cores` when set and larger. Walltime is `1.8 × T` (`TIME_HEADROOM`: a busy `shared` node runs the same job up to about 1.6 times slower, ADR 0048) plus 15 minutes for the fetch (`job_script.FETCH_ALLOWANCE_SECONDS`), rounded up to the
  second, **never more than 96:00:00** (`MAX_WALLTIME_SECONDS`); a run that post-processes
  (the draft asks for `climatology`, or asks nothing and the snapshot's own init does:
  `job_script.runs_climatology`) adds `postProcessingWalltime` to `T`. The walltime is never
  the user's. `POST /repository/datasets/{id}/checks` returns the estimate as `compute`
  (`cores`, `needed_cores`, `walltime`, `walltime_seconds`, `estimated_seconds`, `estimated_seconds_again`,
  `memory_bytes`, `basis`, `simulated_days`, `reference_days`, `capped`, `reference`);
  `needed_cores` is what memory alone asks for (`cores` is the larger of it and the draft's own figure, so the wizard's "recommended" chip reads `needed_cores`); `estimated_seconds_again` is the same time from `measured.again` (what a run takes when the
  toolkit's cache holds the draft's spool variant), null when there is no such entry or it is not
  shorter; it informs the display, and asks SLURM for something only through a submit's own spool
  check (below); `basis` says whether it is
  `measured`, `scaled_network` (a larger network), `network_not_larger` (another network with no more cells: the measured run is kept, never scaled down) or `network_not_estimated` (another network whose cells are not
  recorded). A draft that changes what the spool is made from (`compute_estimate.changes_spool`: a dataset, a module, a
  dataset copy or the set of model inputs, but not the period, the outputs or WBM's coefficients) counts at least
  `BUILD_SECONDS_PER_NEW_DATE` (0.65 s) for each date it steps through first, since the measured first run may have
  downloaded a published spool;
- a submit of a snapshot with a usable `measured.again` asks the toolkit once more, fresh (ADR 0049
  section 4: `spool_check.check(fresh=True)`, at most 20 s, soft), whether the cache holds the
  draft's days; on `cached` it asks `1.8 × estimated_seconds_again` plus the same 15 minutes (`resolve_compute(again=True)`,
  `ComputeEstimate.walltime_again`) instead of `walltime`, and records `compute_asked: "again"` on
  the job (`"first"` otherwise). Cores and memory stay the first estimate's, and the 2-week run
  limit is held against the first one;
- a snapshot with no `measured.first` keeps the older request: cores from the draft's
  `slurm_config`, else `recommendedCompute.cores`, and walltime the snapshot's recommended
  walltime × 1.5 plus the 15 minutes (`with_headroom`), plus `postProcessingWalltime` when the run
  post-processes (`job_script.recommended_walltime`), at most 96:00:00; SLURM rounds a value with
  seconds up to the minute. It is not scaled by the run period or the cores;
- a recommendation over 96 h is not refused for that: the job asks for 96 h, and a run
  that needs longer continues in further jobs, up to the simulation's 2-week
  limit (below, "A run longer than one job");
- the account (`ANVIL_ACCOUNT`) and partition come from settings.

Memory on the `shared` partition comes with the cores, at most 1896 MB per core
(`MaxMemPerCPU`, read from Anvil), and WBM takes at most 8 threads
(the toolkit passes one per core, so a simulation holding more cores than that leaves the
rest idle): the snapshot's recommended core count is there for the memory. A simulation given
fewer cores than that may be killed for running out of memory. The wizard shows a one-line warning for that
(`describeCoresBelowRecommendedShort`, with the arithmetic behind "Why?"), not an
error: Submit stays on and the backend does not check it.

The job records `sim_id`, `slurm_job_id`, `toolkit` (home and commit),
`work_dir` (`ANVIL_OUTPUT_BASE/<sim_id>`) and slurmly's `remote_job_dir`
(`ANVIL_REMOTE_BASE_DIR/jobs/…`).

**A draft the snapshot already answers is not queued**
([ADR 0029](../decisions/0029-a-run-computes-only-what-is-not-published.md)).
`POST /repository/datasets/{id}/published-answer` takes a draft's parameters and
model input and says whether the snapshot's published output answers it: no
model input, spatial domain, custom parameters or dataset copies of its own, the period inside
`simulation.temporalCoverage` (a later start included), and every variable
among the `simulation.outputVariables` not marked `monthlyOnly`, and no climatology the snapshot's own init did not
ask for (a draft that asks for `standard` is answered by a climatology snapshot, whose daily, monthly and
yearly files are a subset of what it published). Otherwise it gives one reason code per
difference: `model_input_override`, `spatial_domain`, `custom_params` (also for a draft that copies a dataset),
`period_before_published_start`, `period_after_published_end`, `variables_not_published`,
`climatology_not_published` (the published simulation has no climatology; asking for it needs
a new simulation) and `published_output_missing`. When it is answered it lists the public files that hold the
answer: `<run>/daily/wbm_<year>.nc` for each asked year and
`<run>/{monthly,yearly}/<variable>/wbm_<year>.nc` for each asked variable,
read from an anonymous listing of `snapshots/<id>/wbm_output/`, which the
process keeps once per snapshot (`web-gateway/backend/app/services/published_answer.py`). A year
with no daily file makes the draft not answered (`published_output_missing`).
The Run panel asks it for the draft on screen, unsaved or stored, and shows
those files with sizes and links (compact, behind "Show files") above the rerun card instead of the submit card; pressing
Run simulation there opens a dialog before anything is saved ("Nothing has changed", or "These results are already
published" when the draft has changes the published results cover), and its "Run anyway" submits with `{"rerun": true}`. A failed check (502 `published_listing_unavailable`) never blocks
submitting.

**The checks before a submit**
([model-parameters.md](model-parameters.md) section 6, `web-gateway/backend/app/wbm_init/cross_rules.py`).
`POST /repository/datasets/{id}/checks` takes `{parameters}`, a draft's parameters as the editor
holds them (saved or not, a new draft has no id, as for `published-answer`), and answers
`{errors, warnings, files_checked}`. Each entry is `{rule, level, message, paths}`: `rule` is the
id in the tree's `cross_rules`, `level` is `error`, `warn` or `info`, `paths` are the init key
paths the rule concerns (`MT_Code_Name.Run_End` is the end date input), and `warnings` holds the
`warn` and `info` entries. `files_checked` is false when the model inputs could not be read, so
dataset coverage was not judged (a warning says so). A signed-in user may ask: it reads nothing
a person could not read anonymously. 404 for an id that is not a snapshot, and 503
`init_unavailable` or `model_code_version_missing` as for `model-parameters`. The Run panel
asks it once when the page opens and again when the parameters change; a failure of the check never
blocks a submit.

The checks answer what a save and a submit would refuse, as errors in the same shape, for both bases
(`POST /repository/datasets/{id}/checks` and `/wbm-code/{version}/checks`; the previews refuse with the
save's own 422): the custom parameters and forks the tree refuses and a list of model inputs that
cannot be (`rule` `invalid_custom_params` or `invalid_model_inputs`, the key in `paths`; a key a cross
rule already speaks of is not said twice); for a snapshot basis also an empty variable list
(`output_variables_required`), an empty or unreal date (`run_period_invalid`), a name that is not a name
(`output_variables_invalid`), a spatial domain the run cannot apply (`unsupported_fields`) and, for either basis,
a variable name WBM does not write on the code version (`output_variables_unknown`, from the generated
`Output_vars` option list; none is judged for a version with no list). The words are the submit's. A save stays
lenient: a draft may be incomplete. A read of the model inputs that fails at the bucket costs only the
datasets it concerns (listed with a reason), and a save that depends on one is 503 `model_input_unavailable`,
never a validation error. A request is capped before any key is looked up: at most 500 custom parameters of at
most 200 characters in the name, and a 422 names at most 50 keys (`more_errors` counts the rest).

**What submit refuses.**
- A draft the snapshot answers, unless the body says `{"rerun": true}`: 409
  `answered_by_published`, before the Anvil checks. A rerun is audited with
  `rerun: true`. A listing that fails lets the submit through.
- A draft whose base snapshot's code is `withdrawn` (422 `wbm_code_withdrawn`, with the manifest's
  `reason`) or is not the code the manifest lists for its version (422 `wbm_code_mismatch`). The check runs
  first, and a `legacy` or `unlisted` code does not refuse.
- A draft that subsets the snapshot's spatial domain: 422 `unsupported_fields`, with `fields`
  naming `parameters.spatial_domain`. The toolkit has no option for it yet (open item 9). Custom
  parameters and a list of model inputs are not in the list: they run.
- Custom parameters the tree refuses, and dataset copies (`parameters.forks`) it cannot carry: 422
  `invalid_custom_params`, with `errors`, one message per key or field path (above). The submit checks a module's switch-off against the stored draft's output variables. When the snapshot's init cannot be read they cannot be checked, so the
  answer is 503 `init_unavailable` and nothing is queued; a draft with no custom parameters and no
  dataset copies does not read the init for this.
- A draft with changes against a snapshot that names no WBM version
  (`uses.modelCode.version`): 422 `model_code_version_missing`. The changes file
  needs it (above).
- A set post-processing choice on a snapshot whose init has no post-processing setting
  to change: 422 `post_processing_unavailable`. An init that cannot be read
  blocks nothing, and the toolkit refuses the change there as the last line.
- A start date the snapshot's model cannot start a simulation on: 422
  `run_start_not_aligned`, with `suggested_start` when a valid start lies inside
  the snapshot's period.
- Run dates outside the snapshot's multi-year aggregation window (above): 422
  `run_dates_outside_aggregation`, with `fields` (`start`, `end` or both),
  `aggregation_start_year`, `latest_start` and `earliest_end`, and a message that
  names the allowed range. A window that cannot be read blocks nothing.
- A draft that fails an error rule of the tree's `cross_rules` (above): 422
  `cross_rules_failed`, with `errors`, one `{rule, level, message, paths}` per failed rule in the
  tree's order, and a message that joins theirs. The checks run after the run-date refusals and
  before anything is written. A warning refuses nothing, and neither do model inputs that
  could not be read (dataset coverage is then not judged) or an init that cannot be read.
- An Anvil that cannot be reached: 503 `anvil_unreachable`. When sbatch may
  already have run (the connection dropped, or its answer did not parse), the
  route runs `scancel --name=<sim_id>` at once; if that fails too, the name
  stays in the draft's `orphan_sim_ids` and the sweep retries it. An
  unexpected exception (500 `internal_error`) is treated the same way, as is a
  failed write of the SLURM id after sbatch answered (500, `submit_interrupted`
  on the draft): the job is scancelled by name, or the name kept.
- An sbatch that says no: 502 `sbatch_rejected`. slurmly's leftover job
  directory, found by the attempt's `sim_id` in its `metadata.json`, is removed.
  The message names the cause in plain English when SLURM's reason code is one
  of a few known ones (`web-gateway/backend/app/services/sbatch_refusal.py`: a run time or core
  count over the limit, too many jobs, the allocation's compute budget used
  up), followed by the first lines of SLURM's own text with paths left out.
  Any other refusal is shown as SLURM wrote it. The code stays
  `sbatch_rejected` either way.

After a refusal the draft goes **back to DRAFT**, with `last_submit_error`
`{code, message, at}`. Every refusal of a submit replaces it, the ones before
the claim included (`answered_by_published`, `unsupported_fields`,
`invalid_custom_params`, `init_unavailable`,
`post_processing_unavailable`, `model_code_version_missing`, the run-date refusals, `cross_rules_failed`, `anvil_not_configured`, an
account that may not run, the active-job limit), so a reopened draft never shows
the reason of an earlier try; the claim itself clears it. A refusal's message always
ends in a full stop (`sbatch_refusal.sentence`), so "Your draft is unchanged."
follows cleanly.
The DRAFT→SUBMITTED claim is one conditional update, so a double click or a
concurrent PATCH cannot submit twice.

**A submit the gateway loses track of.** The claim sets SUBMITTED and a `sim_id`;
the SLURM id is written only after sbatch answers. If the process dies in
between, the job would stay SUBMITTED with no `slurm_job_id`, which the status
sweep cannot look up, while a job may be queued on Anvil. So each tick also
looks for jobs SUBMITTED with no SLURM id not written for
`JOB_SUBMIT_INTERRUPTED_AFTER_SECONDS` (300, more than a submit's few SSH commands
take): `scancel --name=<sim_id>`, slurmly's leftover directory removed, and the
draft returned with `last_submit_error` `submit_interrupted`. If the scancel
cannot run, the name goes to `orphan_sim_ids` and the orphan pass retries it. A
**cancel** of such a job is CANCELLED at once and keeps its `sim_id` in
`orphan_sim_ids` for the same pass, and **deleting** a job that still carries
orphans scancels each by name first and answers 409 `orphan_cancel_failed`, with
nothing deleted, when one cannot be. Who may submit at all is
[ADR 0024](../decisions/0024-who-may-run-a-simulation.md).

Status is pulled, never pushed
([ADR 0027](../decisions/0027-live-updates-are-polled.md)). A background
asyncio task started in the lifespan handler runs a sweep every
`JOB_BACKGROUND_SYNC_ACTIVE_INTERVAL` seconds (10) while a job, a publish or a test run has a SLURM id and no
verdict, or an orphaned name is still being cancelled, and every
`JOB_BACKGROUND_SYNC_INTERVAL` (60) otherwise. Each step is its own `try`, in this order: one batched
`get_jobs` for every non-terminal job (`sync_active_jobs`); the end-time backfill (below); the
interrupted submits given back (below); the publish verdicts (`sync_publishes`); interrupted publishes
(`reconcile_interrupted_publishes`); the draft test runs (`sync_test_runs`, `reconcile_interrupted_test_runs`, see "Test run" below); the orphan `scancel` retries; and the daily purge check. A lookup that
fails skips the tick, and a job it did not report is only counted absent after a
`sacct` of the gateway's own shows it gone (`confirm_absent`). The status route settles one job the same way (`update_job_status()`).

**Watching a job.** `web-gateway/backend/app/services/job_live.py` shares SLURM's answers
in process for `JOB_LIVE_TTL_SECONDS` (5): the sweep and every viewer's
status poll use one lookup per job per window, and a job is settled by one
caller at a time. The status answer carries `live`: SLURM's queue reason,
time limit and start estimate, and, for a running job, the progress read
from the WBM log's last per-day line (`Spinup k/N (date)` or
`File <name> (date)`). `GET /jobs/{id}/logs?stream=stdout|stderr|wbm` reads
one chunk by byte offset (base64 over one SSH command), and
`GET /jobs/{id}/logs/{stream}/download` streams the whole file up to
`JOB_LOG_DOWNLOAD_MAX_BYTES` (50 MiB). The browser polls every 5 s through
server actions, and not at all while its tab is hidden; the download goes
through the one Next route handler for jobs,
`web-gateway/frontend/app/api/jobs/[id]/logs/[stream]/route.ts`. The three
streams are three files: `wbm` is the model's own log, `stdout` is the job
script's output, and `stderr` is everything the script wrote to stderr, not
only errors. Nothing rewrites them for the screen: the job is what keeps its
logs clean. The module preamble is quiet (`gateway_execution_profiles` in
`slurm.py`: `module -q` on every module command, no `module list`; an unknown
module still prints its error and fails the job), the script writes no banner
of its own, and `openghm snapshot fetch` prints its `N/M files` counter only
when stderr is a terminal, so a batch job's stderr holds real messages only.
The Logs panel is one box that lays the three files end to end in the order
they happen (they share no timestamps): the job output, the WBM log, the
messages, each block opened by a `──── Job output ────` separator line, each
file's lines exactly as written and numbered as in the file. A run of three or
more `N/M files` counter lines is folded on screen into its last line, with a
"… N progress lines hidden" mark and a Show button (`foldProgress`); Copy and
Download still give every line. The only other things
the box adds are its own separator, note and Retry lines, and colour: lines
that look like errors are red and warnings amber (`web-gateway/frontend/lib/workspace/log-severity.ts`, a word
list, colour only), plus a failed job's reason as the failure card quotes it.
A job that ran before the toolkit went quiet shows its module notices and
counter lines as they were written. The three streams are polled one after another,
never at once.

A poll that fails does not end the page quietly. A 401 stops it and shows the
sign-in banner (`proxy.ts` lets every server action through, even with no
session at all, so the backend's 401 reaches the page as data); a 404 stops it
and shows a notice that the snapshot draft no longer exists, with a link to
"My snapshot drafts" and no Cancel or Refresh; anything else backs off (5, 10,
20, 40, then 60 s) under "Retry now". Every server action turns a failure into a
sentence: the backend's own `message` for a `{code, message}` or plain-string
`detail`, and fixed ones for a backend that cannot be reached, a timeout and a
5xx with no message (`web-gateway/frontend/lib/action-failure.ts`).

**The help of the draft page.** The start screen and the settings page have help written for a hydrologist: each step's
overview, and on each step one block per section (Where and when: region, run period, spin-up; Climate, Land surface and
soil, Rivers, lakes and groundwater and Water use: one block each; Outputs: output variables, post-processing, tracking and
polygons; Compute and the Run panel: name and description, compute). On the start screen, from `xl` (1280 px), the page is
a two-column grid in the page's column (1360 px at most) with the panel as a 20 rem `sticky` aside; below `xl` a "Help"
button beside the heading opens the same content in the sheet used elsewhere. On the settings page the right-hand column
is the Run panel, so the one "Help" button, in the band, opens the sheet at every width. The panel shows the help of the
section last focused or last entered by the pointer (the step that holds it, `helpStepOf`), else the overview of the
section being read, and keeps it when the pointer leaves, until another section is chosen. An index above the topic lists
the overview and every section and marks the one shown; choosing an entry shows that topic. The topic is a polite live
region and the panel never takes focus. All the words are in one module,
`web-gateway/frontend/lib/workspace/wizard-help.ts`, which reads the numbers it quotes (memory per core,
the 96 h limit, the 30 days) from where the code keeps them, and says whether climatology is available
from `climatologyAvailable`. A section declares its help with `DraftSection`'s `help` prop
(`web-gateway/frontend/components/workspace/draft-section.tsx`).

**The job page** (`/workspace/{id}` past DRAFT, `web-gateway/frontend/components/workspace/job-detail.tsx`)
reads top to bottom in the order a person asks: the header (breadcrumb, the
snapshot draft's own name with its status, and once the job has ended the buttons
"Duplicate" (a completed job only), "New from this model snapshot" and "Delete
snapshot draft", which on a phone are one "More actions" menu; in the same navy band as
the Data Repository's and the wizard's), one status summary
(`web-gateway/frontend/components/workspace/job-status-summary.tsx`) that changes with the live status, the publish card,
and the Logs. The summary is the only place with a state's main
action: Cancel simulation while it is queued or running, "Try again with these settings"
after a failure or a cancel. That button and "Duplicate" are the one copy action
(`POST /jobs/{id}/duplicate`), shown once: the header has it only where the
summary does not. A completed job's results (scratch path, file counts, when
Anvil may delete them, and "Browse and download files", the run's file browser) sit in the summary, a failed job's cause and log excerpt.
The facts of the simulation are one "Run details" card
(`web-gateway/frontend/components/workspace/run-details-card.tsx`), styled as the Data Repository's "Snapshot info": the snapshot it is based on
(a link), the run period, the output variables and output, the cores and
walltime the job asked for (the cores its own, else the base snapshot's, and the
walltime the base snapshot's `recommendedCompute` gives, all worked out as the
submit does it, `effectiveCompute`, marked as recommended, with the
post-processing time in the walltime when the job asked for climatology; while
SLURM has the job, the limit it enforces), the
model parameters the run changed and the datasets it copied
([model-parameters.md](model-parameters.md)), the
Slurm job, the run id, and the times (submitted, started with how long it
waited, ended with how long it ran, in the viewer's zone, the full date on
hover). The job document stores no resolved cores or walltime, so the page
reads the snapshot for them; with no snapshot it shows a dash. Each fact is on
the page once: the card has the work directory only where the summary has no
results path. From `xl` (1280 px) the page is a grid like the wizard's
(`web-gateway/frontend/components/workspace/aside-layout.tsx`, in the page's column, 1360 px at most): the card is a
20 rem aside beside the status summary, the publish card and the Logs, which
scrolls with the page; below `xl` it follows the status summary in the page.

**A run longer than one job** ([ADR 0037](../decisions/0037-a-run-longer-than-one-job-continues-in-the-next.md)).
The first submit stores what it sent, `submit_script {body, cores, walltime}`. When
SLURM ends a job with `TIMEOUT`, `_conclude` first asks whether to continue it
(`_consider_continuing`): not when a cancel was asked, not once
`MAX_JOBS_PER_SIMULATION` (4) jobs have run it (`job_limit`), and otherwise only
when `<toolkit home>/bin/openghm sim state <work dir> --json`, run over SSH with the
simulation's own pinned toolkit, answers `resumable` with a `saved_at` later than
that job's SLURM start. Any other answer, an exit other than SSH's 255 included
(a toolkit without the command), is `no_new_state`; a call that could not run
writes nothing and the next tick asks again. To continue, one compare-and-set
moves the ended job onto `previous_jobs` (SLURM id, slurmly directory and log
paths, start, end, state, exit code, `state_saved_at`), clears the current job's
fields and sets the simulation `SUBMITTED` with `continuation {number,
requested_at, tries}`; the stored script is then submitted again under the same
job name (`sim_id`) and the same partition, account and QOS. A refusal by sbatch
fails the simulation `continuation_failed`. A lost answer scancels by name and
counts a try; `reconcile_interrupted_submits` retries such a continuation (claiming
it, and submitting only after its scancel by name worked) instead of giving the
draft back, and fails it after `JOB_CONTINUATION_MAX_TRIES` (5). The toolkit does
the rest on the work directory (its README, "Rerunning a simulation"): WBM resumes
from its last saved 31 December, and `sim run` exits 64 for a state no single save
wrote (`run_state_incomplete`) and 65 when WBM exited 0 short of `Run_End`
(`run_incomplete`). A cancel between two jobs ends the simulation `CANCELLED` and
leaves the name to the orphan pass; delete removes every earlier job's slurmly
directory too; the stdout and stderr log routes take `?job=<number>`, while WBM's
log is one file that every job appends to. Responses carry `previous_jobs` (without
paths), `job_number`, `max_jobs`, `continuation` and what the first submit asked SLURM for
(`asked_cores`, `asked_walltime`, `asked_continuation_walltime`: from `submit_script`, never its body; null
on a draft and on a job stored before the script was kept). The run page's Execution card shows these, in
SLURM `--time` syntax (`17:24` is 17 min 24 s). The
simulation page shows "Job N" and the earlier jobs (never how many it may use), and the log viewer
has a job picker.

A simulation may take at most two weeks (`MAX_RUN_SECONDS`, the gateway's own
limit, decided 2026-10-19), which `MAX_JOBS_PER_SIMULATION` enforces as
`ceil(MAX_RUN_SECONDS / MAX_WALLTIME_SECONDS)` jobs. The limit is held against an
estimate made before the run, as it is (no headroom) and not capped at one
job's 96 h. For a snapshot with a measured first run it is the draft's own estimate
(`compute_estimate.estimate`, ADR 0048: its days and network scaled from the measured run,
with the post-processing time when the run post-processes), the same one the job is
submitted with; for any other, the snapshot's recommended walltime with the
post-processing time (`job_script.estimated_run_seconds`). The slack for a run's
uncertainty is already in the jobs the limit allows (4 x 96 h = 384 h); the 50%
belongs only to what one job asks SLURM for. A submit whose estimate is over the limit
is refused with `422 run_over_limit` (kept as `last_submit_error`, nothing
queued), and the wizard lists the same as a problem of the whole draft
(`submitProblems`, from the checks' `compute` when there is one) and shows the estimate,
with no walltime and no job count, as "Estimated time" in the Run panel and the Compute section, and in the
confirmation. A shorter period lowers a measured snapshot's estimate; for any
other the estimate is the reference run's, and only turning post-processing off can
lower it. The message says that turning it off would be enough when it would be.

Where the checks (`POST /repository/datasets/{id}/checks`, which also takes the draft's cores) return
a `compute` estimate (ADR 0048, a snapshot with `measured.first`), the Run panel, the Compute section and the confirmation show it
instead: the estimated time (a range, cached run to first run, when `estimated_seconds_again` is set) with how it came about (measured for the snapshot, scaled to the chosen
river network, or the network's cost not estimated), what SLURM is asked for (and that a run cut to
one job's limit goes on in more than one job), and the cores with the memory they are for. The
Region row's note on a changed network keeps "not estimated" unless the estimate is scaled to it.
Without `compute` the lines above are unchanged.

**The init as it will run.** `POST /repository/datasets/{id}/init-preview` (and `/wbm-code/{version}/init-preview`) takes the
checks' body and answers `{version, base, file, lines, changed}` for the Init file tab ([ADR 0056](../decisions/0056-the-init-file-tab-the-page-search-and-the-run-dialogs.md)):
the snapshot's init as a line diff (`same`, `del` and `add` lines, each `{no, kind, text, gateway}`; `gateway` marks a line the
gateway or the toolkit writes when the run is staged) with the draft's changes, which are the changes file a submit writes
(`jobs.settle_run_changes`, `jobs.run_changes`). For a code basis `base` is `empty` and every line is an `add` (the composed init,
`compose`). It is rendered by `app/wbm_init/preview.py`, not by the toolkit (the backend does not import it); a test holds the two
to the same reading on the fixture inits. A signed-in user may ask (`repository:view`). 404 for an id that is not a snapshot, 503
`init_unavailable` and the 422 the settle step gives for a draft it refuses.

The Run panel then asks whether the draft's spool is in the toolkit's cache ([ADR 0049](../decisions/0049-review-tells-whether-the-drafts-spool-is-cached.md)):
`POST /repository/datasets/{id}/spool-check` takes the checks' body and returns `state`
(`cached`, `partial`, `none`, `unlisted`, `unknown`), `variant`, `needed`, `missing`, `years` and `checked_at`.
It writes the draft's changes file (the one a submit writes, `jobs.run_changes`) to a `mktemp -d`
directory on Anvil and runs `openghm spool has` over SSH (`anvil_scratch.spool_has`, 20 s), and
reads every failure (Anvil not set up, unreachable, a toolkit error, a snapshot not on Anvil) as
`unknown` with status 200. Answers are kept 5 minutes per (dataset, changes, model inputs);
each user may make 6 calls a minute, then 429 `rate_limited`. The page asks once per draft body after
the estimate renders and never holds Submit (the Run panel's "Input cache" row says the answer): `cached` shows the *again* time, `none` and `partial`
the *first* time, `unlisted` (nobody published these inputs' days, and an earlier run left some in the cache), `unknown` and a pending answer the range. The request to SLURM is the *first* one
whatever the answer.

**How a job ends** ([ADR 0026](../decisions/0026-how-a-job-verdict-is-reached.md)).
The first time the sweep sees a terminal SLURM state it reads `outcome.json`
and the stderr tail once, and `web-gateway/backend/app/services/job_verdict.py`'s `classify`
names one cause: SLURM's `CANCELLED` first, then SLURM's kills (`TIMEOUT`,
`OUT_OF_MEMORY`, the node-failure family), then the record. A record whose
`restart_count` is above 0 is a requeued run the body refused to repeat, and is
`node_failure`. The job stores
`status`, `failure {cause, phase, message, excerpt}`, the record, the raw
`slurm_state` and `slurm_exit_code`, and SLURM's own `slurm_start` and
`slurm_end`. A time SLURM does not have, NO_VAL (4294967294, which slurmly turns
into 2106-02-07T06:28:14Z: a job cancelled while queued never started), epoch 0
and anything after the year 2100 are no time: nothing is stored, and a job
that already holds one reads as having none. The cancel the verdict names
(`cancelled_by_user`: the gateway recorded a request) is read from the job
again just before it is written, not from the copy the tick began with. `classify`
is total: a record that is JSON but not the record the script writes (`steps`
a list, an exit code that is a string) is `outcome_missing`, so the sweep
settles the job instead of retrying it every tick. The excerpt reads the end of
the job's stderr through the same base64 reader as the logs route (the last
64 KiB, undecodable bytes shown as U+FFFD): slurmly's own tail decodes strictly,
and one byte that is not UTF-8 emptied it.

The message names the lever the owner has. `out_of_memory`, and a run killed with
exit code 137 or 247 (SLURM's `137:0`, `247:0` or signal 9 when it left no record),
say memory comes with cores (about 1.9 GB each on `shared`, `ANVIL_SHARED_MB_PER_CORE`)
and how much memory the simulation had, its cores times that, from the cores it asked
for (worked out as `resolve_compute` does; the message says less when the
snapshot is gone): start a new snapshot draft with more cores, or a shorter run period. `timeout` says it by phase (while fetching, or before WBM
finished); a job that was not continued (below) says why, with `detail`
`no_new_state` (no state saved during the job: a shorter period) or `job_limit` (said as the 2-week limit reached, not as jobs: a shorter
period). A fetch step that exits 64 to 78
(sysexits, what `flock` answers with for a lock directory or a toolkit that is
not there) is its own cause, `gateway_setup` (phase `fetch`), not `fetch_failed`:
the gateway's Anvil setup is at fault, not the snapshot. The message says to tell
an administrator, and the page says the same under the title "Anvil isn't set up
correctly for OpenGHM", with "Try again with these settings" kept for after they
have fixed it. A toolkit that cannot run at all before any step is not told
apart: it leaves no step exit code, so it is `outcome_missing`. A run whose init asks for post-processing
(`PostProcessing => { Run => 1 }`) has the toolkit run WBM's `PostProcessing.pl`
itself after WBM exits 0, and fail `sim run` when it fails or leaves its output
incomplete. The record then holds `post_processing.ok: false` beside a staged run
step that did not exit 0 (or one that did: the record is the truth), the
record's own `ok` is false, and `classify` names `post_processing_failed` (phase
`run`) instead of `wbm_error`, checked first: WBM's run finished and its daily,
monthly and yearly output is complete, and only the aggregations are missing. The
message names what the record says is missing (climatology files found against
expected, spatial aggregates, programs that could not be started) and says
submitting again runs the step again; the excerpt is `post_processing.tail`, the
last lines of `PostProcessing.log`, bounded like the other excerpts. A
`post_processing` that is not an object, or whose `ok` is not the boolean `false`
(`null` when WBM failed first and the step never ran), is read as absent, and the
run is judged as before. A `sim run` that stopped before staging with no
`openghm:` line gets a neutral message, not "check the snapshot's settings". A
`wbm_error`'s reason is the last paragraph of stderr with the toolkit's own
`spool:` lines and warnings left out, cut from its start so its end shows. The
stored cancel messages name nobody ("cancelled from OpenGHM"): who asked is
`cancel_requested_by_email`, which the page words from the viewer's side. A
job absent from every lookup for `JOB_LOST_AFTER_SECONDS`
(600), each time confirmed by that `sacct`, is judged from its record, or is
`lost`. Every status write is
conditional on the status it read.

A squeue row carries no start time, end time or exit code (slurmly's squeue
parsing reads none), so a job whose verdict came from one has `completed_at`
but no `slurm_end`. The sweep fills those from sacct: for a job with a verdict
from SLURM's state, no `slurm_end`, and `completed_at` within
`JOB_END_BACKFILL_WINDOW_SECONDS` (24 h), it asks in one batched `get_jobs`,
once the job has been over for `JOB_END_BACKFILL_RETRY_SECONDS` (300) and again
that long after each try, at most `JOB_END_BACKFILL_MAX_TRIES` (5) times. Only
a sacct row counts; it sets `slurm_end`, and `slurm_start` and
`slurm_exit_code` if they are empty, and nothing else: the verdict and
`completed_at` stay as they were. A lookup that fails costs no try. An earlier
job of a continued simulation (`previous_jobs`) is settled from a squeue row too,
so each entry with no `slurm_end` is filled the same way, whatever the
simulation's status, in the same lookup: its window and first wait count from the
entry's `recorded_at`, its tries are its own, and the write matches that entry
alone (by `number`, with `slurm_end` still empty).

Live progress reads only the day lines after the last `The job started on …` line
WBM prints at each start, so a continued job shows no simulated date until it has
one, rather than the day the job before it was cut.

**Cancel** records `cancel_requested_at` and runs `scancel`; the status stays
until SLURM reports `CANCELLED`, and the UI shows *Cancelling*. A job with no
SLURM id yet is cancelled at once, and its `sim_id` is kept in `orphan_sim_ids`
because a job may exist. A job that is not queued or running answers 409
`not_cancellable` with `{code, message, current}`.

**Files.** A job owns two directories on scratch: slurmly's job directory and
`work_dir`. The shared caches are never removed by a job. `DELETE` removes
both directories, the work directory only if it is exactly
`ANVIL_OUTPUT_BASE/<sim_id>` and not a symlink, and then the document; if a
removal fails the document stays. The delete of the document is conditional on
the status that was read: when it removes nothing because a submit claimed the draft
meanwhile the answer is 409 `job_changed`, with no `job_deleted` event; when another delete won
the race and the draft is gone, 404. Anvil purges scratch files untouched for 30 days
(per file, so a run can be left half there), and a daily check sets `files: purged` on a job whose work directory is gone.
The gateway also deletes a finished run's directories itself, `RUN_RETENTION_DAYS` (30 for now, temporary since 2026-12-24; back to 14 in January 2027) after it ended, and keeps the
document (`files: expired`): see "Run storage" below.

**Run storage** ([ADR 0058](../decisions/0058-a-user-has-a-run-storage-quota-and-a-run-has-a-retention-period.md)).
Every run is the one account on scratch, so the gateway keeps a ledger per user
(`web-gateway/backend/app/services/run_storage.py`).

- **A run's footprint.** The job's outcome writer records the work directory's regular files and bytes at its end
  (`outcome.work`, `{bytes, files}`); the sweep stores it as `files_usage`. A run going, or finished with no record,
  counts the `storage_estimate` its submit stored. A draft, a run whose `files` is `purged` or `expired`, and a run that
  never staged count nothing. A test run writes no output and is not counted.
- **The limit** is `RUN_STORAGE_QUOTA_BYTES` (1 TB) and `RUN_STORAGE_QUOTA_FILES` (10,000), or the user's own
  `storage_quota_bytes` and `storage_quota_files` (an admin's `PATCH /users/{id}`, `null` is the default). admin and
  staff are measured and never refused.
- **The estimate** of a draft's run: `bytes = 1.6 * c * (v * d + m * ceil(d / 30.4375)) + 4000 * c`, `files = 60 + (2 * v + m)
  * ceil(d / 365)`, for `d` days of output (the run period, not the spin-up), `c` cells of its network (`networks[]` of the
  model input, as the compute estimate reads them), `v` daily and `m` monthly-only variables (`Output_vars`,
  `Output_vars_m`). The constants are Global's measures (ADR 0058): a Global run is estimated a little high, a small dense network low. A run whose cells are
  unknown is not estimated and not refused.
- **The refusal.** `POST /jobs/{id}/submit` is `409 storage_quota_exceeded` when `used + estimate` passes either limit,
  with `estimated_bytes`, `estimated_files`, `used_*`, `quota_*` and `largest_runs`, before anything is claimed. The
  checks (`POST /repository/datasets/{id}/checks`, `/wbm-code/{version}/checks`) answer `storage` (the same numbers, `exceeds`,
  `exempt`, `message`), so the Review card says it before the click. `GET /jobs/storage` is the caller's usage for the
  runs list; a job's answer carries `files_expire_at`, `files_expired_at`, `retention_hold`, `storage_bytes` and
  `storage_files`.
- **Retention.** `retention.expire_run_files`, a step of the background sweep after the purge check, removes the
  directories of a finished run `RUN_RETENTION_DAYS` after `completed_at` with `slurm.remove_job_files` (the job's own
  directories only, the work directory only if it is exactly `ANVIL_OUTPUT_BASE/<sim_id>` and not a symlink) and sets
  `files: expired` and `files_expired_at`; the document stays. It never removes a run with a `continuation`, one being
  published, a failed publish still inside its own window, or one an administrator holds (`PUT /jobs/{id}/retention-hold`,
  admin only, audited). A failed removal waits `RUN_RETENTION_RETRY_SECONDS` (3600); an Anvil that cannot be reached ends
  the pass; at most `RUN_RETENTION_BATCH` (5) runs go in one pass. Audit event `job_files_expired`.
- **The pages.** The run page says when its files go ("Files are deleted on <date> (in N days). Download or publish what
  you want to keep.") and afterwards that they were; the runs list header shows "312 GB of 1 TB used"; the admin user page
  shows a user's usage against their limit and edits it. No email is sent (the gateway sends none for this).

A run uploads nothing, by decision
([ADR 0023](../decisions/0023-simulation-output-stays-on-scratch.md)). The job
writes to Anvil scratch, and the output stays there until the draft is
published. Its owner can download what they tick as one ZIP of at most 10 GiB
([ADR 0040](../decisions/0040-a-runs-output-on-scratch-downloads-as-a-zip-up-to-500-mb.md),
"Downloading a run's output" below).

### Publishing — a second job, under an id minted first

Publishing a snapshot draft as a snapshot is the one step that uploads a run
([ADR 0031](../decisions/0031-a-snapshot-draft-is-published-by-a-job.md)).
It has its own record on the job, `publish`, beside the run's. `status` stays
`COMPLETED`, so nothing that reads it changes.

**Who and when.** `POST /jobs/{id}/publish` takes the `about` a person
writes: name, description, creators, license, keywords and tags. The
draft's owner or an admin may call it.

- **Publishable** means:
  - status `COMPLETED`, with no `failure`;
  - not a draft a published snapshot answered;
  - `publish` absent or `failed`;
  - run files not purged and not expired.
- **Otherwise** it answers 409 `not_publishable`, whose `reason` is
  `not_completed`, `run_failed`, `answered_by_published`, `publishing` or
  `already_published`, or 409 `run_files_missing`.

**What it does** (`web-gateway/backend/app/services/publish.py`):

- **Claim.** A conditional update sets `publish.state: publishing`.
- **Mint the id**, 256 random bits, on the first attempt only.
- **Compose `metadata.json`.** It starts from the base snapshot's catalogue
  document:
  - `id` is the new id, and `slug` is made from the name;
  - `about` is the person's, plus `datePublished`, `url`
    (`PUBLIC_SITE_URL/snapshots/<id>`, which the frontend redirects to
    `/repository/<id>`) and `isBasedOn` (the base);
  - `uses.modelInputs` is the job's list of model inputs;
  - `simulation` takes the draft's period and output variables, and
    `inputVariables` is derived for every role whose field (`publish.ROLE_FIELDS`,
    the table in [metadata-format.md](../reference/metadata-format.md)) the draft
    chose a dataset for or forked: `dataset` is the `Code_Name` of the file the run
    reads (a fork's `<basename>__<8 hex>`), `fullName` and `unit` from the chosen
    dataset's entry in its model input (a fork's `Units` when it sets one); a
    chosen dataset no listed input describes refuses the compose. An untouched
    role stays the base's;
  - `runtime.execution` comes from the run's SLURM record.

  A document the generated model refuses is a 422 `invalid_about`. Nothing
  is stored then, and no id is spent.
- **Submit.** It writes the document over SFTP and sbatches a publish job:
  `publish-<first 12 characters of the id>`, 1 task, 2 cores, `PUBLISH_WALLTIME`. The job runs `openghm
  snapshot publish <work_dir> --metadata … --id <id> --s3cfg
  <ANVIL_S3CFG>`, the run's toolkit at `ANVIL_OPENGHM_HOME`. An `EXIT` trap
  writes `publish-outcome.json`, holding the exit code and the stderr tail,
  into the publish job's own directory.
- **A refusal after the claim** (sbatch rejected, SSH down, a bug) leaves
  `publish.state: failed`, with that cause and a retry.

**The verdict** (`slurm.sync_publishes`, every sweep tick). A publish whose
SLURM job has ended is classified from its outcome file:

| Outcome | cause | retry |
|---|---|---|
| exit 0 | registered, then `published` | |
| 2 bad input | `publish_bad_input` | `edit`: recompose under the same id (the toolkit checks before it writes) |
| 3 output incomplete | `publish_output_incomplete` | `none` |
| 4 a key holds other bytes | `publish_conflict` | `none` |
| 5 no credentials | `publish_setup` | `none` |
| 6 upload failed, 7 verify failed | `publish_upload_failed`, `publish_verify_failed` | `same` |
| 8 a cached model input file is not the published one | `publish_input_changed` | `none` |
| no outcome, or TIMEOUT, CANCELLED, NODE_FAIL | `publish_job_failed` | `same` |

- **A `same` retry** sends the stored document byte for byte, under the same
  id, so the toolkit skips what already landed. Two publish jobs for one id
  are harmless for the same reason. That is why an interrupted publish
  submit is simply `publish_submit_interrupted`, with nothing cancelled.
- **Registration** inserts the stored document into `datasets`, owned by the
  draft's owner, public. That happens before the record says `published`, so
  a draft that reads as published is already listed.
- **`DELETE`** of a draft while it publishes is 409 `publish_in_progress`.
  Deleting a published draft leaves the snapshot, which is its own artifact.

The job page (`web-gateway/frontend/components/workspace/publish-card.tsx` and
`publish-sheet.tsx`) shows:

- **the form**, warning that the snapshot is public and cannot be changed. It
  starts from the words of the failed attempt, else the draft's own `about`.
  Deriving stores no `about` on a draft, so the page reads the base snapshot
  and fills creators, license, keywords and tags from it where the draft has
  none. Name and description are the draft's or empty, with the base's name
  shown beside the Name field as "Based on";
- **while publishing**, the SLURM job, polled by the same live hook, which
  keeps polling while `publish.state` is `publishing`;
- **published**, the id and a link to the repository;
- **failed**, a headline for the cause (frontend wording), the backend's
  `message` as the detail (what happened, and whether anything was uploaded),
  and the action `retry` allows. Each line says one thing, so the `message`
  names no action and does not repeat the headline.

The list marks a published draft *Published*.

### Test run — WBM's `-test` as a short job beside the draft

A draft can be tested before it is submitted
([ADR 0057](../decisions/0057-a-draft-has-a-test-run.md)): a short job runs the
draft's own job body with `sim run --spool fresh --test`, which is WBM's
`-test` (one time step, no output). A researcher learns that the init starts
before the run spends allocation. It is a second job on the draft's document, in
`test_run`, as a publish is, and it is not the draft's run: `status` stays `DRAFT`,
the test's writes never change `updated_at` (the submit's claim compares it), and
the draft gets no `sim_id`, `work_dir` or `submit_script` from it.

- **Routes.** `POST /jobs/{id}/test-run` (202, the draft with `test_run`), `POST
  /jobs/{id}/test-run/cancel`, `GET /jobs/{id}/test-run/logs?stream=stdout|stderr`
  (live, by byte offset like the run's logs). Owner only; a draft only (409
  `not_a_draft`); one at a time per draft (409 `test_run_active`) and
  `TEST_RUN_MAX_ACTIVE_PER_USER` per user, admin and staff exempt (429
  `test_run_limit`). A submit while a test is `testing` is refused (409 `test_run_active`: cancel the test or
  wait for its result), so the submit's claim never races a test's writes.
- **Checks before anything is sent** are the submit's that decide whether the run
  starts: the snapshot and its code, unsupported fields, the model parameters,
  the start and period, the cross-rules. Not the ones about size (the time limit,
  the published answer). A snapshot basis and a code basis (ADR 0050) are both
  tested (`_prepare_snapshot_test`, `_prepare_code_run(test=True)`).
- **The job** is `render_job_body(test=True)`: the same fetch, changes file and
  toolkit as the run, `--spool fresh --test`, so the spool cache is neither read
  nor fed and no run state is kept. Its own `outcome.json` (`TEST_OUTCOME_PY`)
  has the steps, WBM's markers and no output block. Its work directory is removed
  by the job after the record is written. SLURM name `test-<sim_id>`; walltime
  `TEST_RUN_WALLTIME` (30 min); partition `ANVIL_PARTITION` unless
  `TEST_RUN_PARTITION`; the cores the draft's run resolves to, because
  memory comes with cores on `shared`.
- **The record** (`TestRunRecord`): `state` `testing`, `passed`, `failed` or
  `cancelled`, the attempt, the SLURM id and slurmly paths, `draft_updated_at`
  (the draft as tested), and `result` (`headline`, and for a failure the last 12
  lines WBM or the toolkit printed). A failure is worded as a run's is
  (`job_verdict.classify`).
- **The sweep** (`test_run.sync_test_runs`, after the publishes in
  `background_sync`) looks up every `testing` record with a SLURM id in one batch;
  `reconcile_interrupted_test_runs` cancels by name and ends one whose submit
  never recorded an id. Both write only while `state` is `testing` and `attempts`
  is the one read.
- **Cleanup.** A new test, and the draft's delete (which cancels a going test
  first and refuses to delete if Anvil cannot be asked), remove the earlier
  test's slurmly directory and work directory.
- **The page.** A "Test run" button under the submit button of the Run panel
  (`draft-test-run.tsx`) saves first, starts the test, follows it (the draft is
  polled every 5 s while it is `testing`), and shows the result in plain words,
  with a Log that updates meanwhile. A draft saved since the test is said to have
  changed.

A pass is not a promise that the run finishes: `-test` passes a dataset that ends
before the run does and a Msk output without its block
([`wbm-init.md`](../reference/wbm-init.md), section 12).

### Reading output — the toolkit cuts, the gateway forwards

A run's WBM output can be described and cut into subsets, for a snapshot draft's run
on scratch and for a published snapshot
([ADR 0033](../decisions/0033-wbm-output-is-read-on-anvil-by-the-toolkit.md)). The
gateway has no NetCDF reader and no copy of the output's layout: each call runs one
`openghm output inventory` or `openghm output subset` on Anvil
(`web-gateway/backend/app/services/wbm_output.py`), through `slurm.run_remote` and the
same `<ANVIL_OPENGHM_HOME>/bin/openghm … --config <ANVIL_OPENGHM_HOME>/gateway.toml` a
job uses, and passes the toolkit's JSON on as it is. The shapes are the
toolkit's, documented in [its README](../../packages/openghm/README.md#reading-output-openghm-output)
(rule 4). The routes are in `web-gateway/backend/app/api/v1/wbm_output.py`, the same
four for each source:

| Route | Answers |
|---|---|
| `GET …/output` | the inventory: files and years that exist, each variable with its units and display settings, the grid |
| `GET …/output/map?variable&resolution&start[&bbox&width&height&ramp&min&max&log&image&projection&encoding]` | a PNG, or with `image=webp` a lossless WebP: a north-up map of one time step, transparent where there is no data, its rows in equal steps of latitude or, with `projection=mercator`, of web Mercator y so that it lies on Leaflet's tiles; `ramp`, `min`, `max` and `log` replace that part of the legend; `encoding=json` gives the toolkit's answer, with the image as `base64` beside the legend, value range, units, box and `mediaType`. The Output card asks for WebP in Mercator at the map's on-screen width |
| `GET …/output/series?variable&resolution&point[&start&end&display]` | JSON: the values of the cell nearest `point` (`LON,LAT`) over the period |
| `GET …/output/subset?variable&resolution[&start&end&bbox]` | a NetCDF-4 file (application/x-netcdf), as an attachment: one variable over the period and box |

`…` is `/api/v1/jobs/{job_id}` or `/api/v1/repository/datasets/{dataset_id}`. Dates are
`YYYY`, `YYYY-MM` or `YYYY-MM-DD`, `bbox` is `W,S,E,N` and `resolution` is `daily`,
`monthly` or `yearly`; the gateway checks only their syntax (422 before anything runs),
and what they mean is the toolkit's.

- **Who.** A job's output is for the job's owner and holders of `JOB_VIEW_ANY` (staff and
  admins), as its logs are; anyone else gets the 404 a missing job gets
  ([ADR 0024](../decisions/0024-who-may-run-a-simulation.md)). A published snapshot's is open to anyone, like the other
  repository read routes, and 404 for an id the catalogue does not hold. The work
  directory is `ANVIL_OUTPUT_BASE/<sim_id>`; a draft that never ran is 404
  `output_missing`, and one whose scratch Anvil purged (`files: purged`) is 410
  `output_purged`.
- **Errors** are `{"code", "message"}`. The toolkit's exit status decides: 2 (it refuses
  the request: a year the output lacks, a box with no cell, a call over its limits) is
  422 `output_request_refused` with its message; 3 (no output there) is 404
  `output_missing`; anything else, or an answer that is not a JSON object, is 502
  `output_failed`. 503 `anvil_not_configured` and `anvil_unreachable` are as for the
  admin routes; 503 `output_busy` is a read that found all three places
  (`MAX_CONCURRENT_READS`) taken for 15 s: the published routes are open, and each call is a
  process on a login node.
- **A published snapshot's answers are kept** (inventory, map, series), in the backend
  process, keyed by the toolkit command (which names the install, the snapshot and every
  argument), at most `ANSWER_CACHE_BYTES` (64 MiB), least recently used first out. A
  snapshot does not change (rule 1), and the deployment runs one backend process, so
  every viewer shares it; a restart empties it. Identical calls in flight share one
  toolkit run, and a kept answer takes no read place. A run's output, a download and an
  error are never kept. Redis was not used, for the reason ADR 0027 gives.
- **Download.** The toolkit writes the `nc` subset to `<uuid>.nc` under
  `ANVIL_OUTPUT_DOWNLOAD_DIR` (default `<ANVIL_REMOTE_BASE_DIR>/output-downloads`, on
  scratch), the backend streams it over SFTP on slurmly's one connection
  (`slurm.stream_remote_file`, which reaches into slurmly's transport; its
  docstring says so, rule 2) with `Content-Length` and a `Content-Disposition` filename, and
  deletes it when the stream ends, fails or is cancelled (`slurm.remove_remote_file`). A file
  nobody streamed (a client that left before the first byte, a restart) is removed by a sweep
  of files a day old that runs before a download, at most every ten minutes.
- **Nothing is stored.** No cache, no derivative, no job document field: each request is
  one SSH round trip, about a second plus the read. `Cache-Control` is `public,
  max-age=3600` for everything a published snapshot answers (PNG and JSON map, series, and the NetCDF
  subset: its output never changes) and, for a run's, `private, no-cache` on the PNG map and
  `private, no-store` on the subset.

**In the UI**, a published snapshot's output is the Download section's "Simulation
output" dialog (`web-gateway/frontend/components/repository/output-dialog.tsx`). The
browser reaches the two routes it needs through Next route handlers that pass the answers
through, `/api/repository/datasets/{id}/output` and `…/output/subset` (only `variable`,
`resolution`, `start`, `end` and `bbox` are passed on).

- **Download a subset.** The inventory, read when the tab first shows, lists the variables
  (searchable; described by the metadata's `fullName` as the page's table shows it, the
  file's own long name where the metadata has none, and counted as "in the output files":
  more than the table's "configured" count, since a variable written per mask, such as
  `dischMsk`, is one per mask in the files, `dischMsk_1`, `dischMsk_4`), the time
  steps each has and their years. The period is picked as a run of years and, for monthly
  and daily data, of months, sent as `YYYY-MM` (the toolkit reads an end month to its last
  day). The size shown is the most the file can hold, steps x rows x cols x 4 bytes, since
  the file is deflated and how well depends on the variable: measured 2026-10-14, a
  Wyoming box of yearly `runoff` came out at 96% of it and a Global month of daily
  `runoff` over a box at 43% (100 MB, about 2 minutes end to end). Over 1 GiB the dialog
  warns, mirroring the toolkit's `MAX_NC_BYTES`; it does not refuse, and the toolkit's
  own refusal is shown in its words (a Global daily request reads a whole map per day, so
  at most about 53 days fit one call, and about 35 for the whole grid). The file is fetched by script, so the button can say
  "Cutting the file…" and then show progress against `Content-Length`; it is saved from a
  blob under a name of the dialog's (`runoff_monthly_2000-01_2000-12_box.nc`), shown
  before the download with the same request as an `openghm output subset` command.
- **Output files.** A row per time step folder with its size and share of the output,
  each opening that folder in the dialog itself (the files page's listing and table, the
  folder kept in state rather than the URL, so a look never leaves the page; the files
  page, for a preview, opens in a new tab), and the whole output folder as an `aws s3 sync
  --no-sign-request --endpoint-url <S3_PUBLIC_BASE_URL> s3://<bucket>/snapshots/<id>/wbm_output/<run>/`
  command. There is no toolkit
  command that fetches the output; `snapshot fetch` leaves it out.

A run's output on scratch has no UI for the subset, maps or series yet; its files have a browser and a ZIP
(next section).

Every command of the `openghm` toolkit the UI shows (the fetches on the Download
sections, the subset's "Same file from a script") carries a **Coming soon** chip
(`web-gateway/frontend/components/ui/coming-soon-chip.tsx`), as does the home page's Toolkit feature: the
command can be read and copied, but the toolkit is not on PyPI yet
([its README](../../packages/openghm/README.md#install)). The chips come off when it is
published.

### Point sampling — networkTools as a short job after the run

A finished run's output can be sampled at chosen points, snapped to the river network
([ADR 0060](../decisions/0060-a-finished-run-has-point-sampling-jobs.md)). It is a tool applied to a run, not a
part of the draft: the draft, the snapshot spec and the published snapshot do not change. The instant
"nearest cell" series of the Output card stays and is a different thing (no snapping, nothing written).

- **The job.** A short SLURM job (`1` core, `POINT_SAMPLING_WALLTIME` 30 min, `ANVIL_PARTITION`, SLURM name
  `psamp-<id>`) whose body runs `openghm sample <work dir> --id … --var runoff_d --start … --end … --snap-km …
  --point ID,LON,LAT …` from the pinned toolkit install and writes `outcome.json`. The toolkit runs UNH's
  `networkTools` (`wbm_site_data`) in the run's own image with the run's code version mounted (`utilities`,
  `lib_dir`, `model`, a writable copy of `_Inline`), so the tool is the one the run was made with. Never in the
  backend, never on a login node (rules 6 and 7).
- **The folder.** `<work dir>/tools/point_sampling/<id>/`: `request.json`, `networktools.init` and `.log`, `raw/`,
  `series.csv` (`date,<point id>,…`), `points.csv` (`id,lon,lat,status,snap_lon,snap_lat,snap_km`), `result.json`
  (written last). It lives inside the run's work directory, so retention and a run's delete remove it with the run
  and the storage footprint (ADR 0058) already measures it.
- **What the toolkit corrects.** networkTools drops a point that is not on its network without a word and then shifts
  the `Lon`, `Lat` and `Snap_Dist` columns of its snap table by one row. The toolkit drops points outside the grid
  before it runs, names any other missing one `outside`, trusts only `Site_ID`, `Snap_Lon` and `Snap_Lat`, and
  computes `snap_km` itself.
- **The record.** One document per sampling in `point_samplings` (a run has many): `sampling` → `done`, `failed` or
  `cancelled`, ADR 0057's life (conditional writes on the attempt, `sync_point_samplings`,
  `reconcile_interrupted_point_samplings`, a verdict in plain words with the toolkit's `problems` and last lines).
  `retention.py` and the run's delete call `point_sampling.discard_for_run` first (a run that cannot be cleared is
  kept, 409 `point_sampling_cancel_failed`).
- **Routes**, under `/jobs/{id}/point-sampling`: `POST` (start, 202), `GET` (the run's list), `GET /{sid}`,
  `POST /{sid}/cancel`, `DELETE /{sid}`, `GET /{sid}/logs`, `GET /{sid}/result` (dates, a series per point, the
  points), `GET /{sid}/download?file=series.csv|points.csv|result.json`. Owner only, a completed run whose files
  are there (409 `not_finished`, `files_gone`) and that was made with WBM 26.10.0 or later (409 `code_unsupported`;
  the list carries `supported: {ok, reason}`, networkTools' `wbm_site_data` is not in older code); `POINT_SAMPLING_MAX_ACTIVE_PER_USER` (2, admin and staff exempt,
  429 `point_sampling_limit`), `POINT_SAMPLING_MAX_PER_RUN` (20), `POINT_SAMPLING_MAX_POINTS` (200). The points are
  typed or pasted: parameters, not an upload.
- **The run page** has a "Point sampling" section under Output (only for a completed run with files): the run's
  samplings, a drawer to start one (variable and resolution from the output inventory, period, snap distance,
  points), and for a finished one a points table, a chart and the downloads.
- **Not covered.** A published snapshot as the target (its output would have to be fetched from the bucket first),
  a published point dataset as the source of the points, a map click that picks a point.
- **The snap rule** (networkTools' own, read from its code): in a square of N cells each way around the point's cell,
  N = floor(snap_km / cell side in km), the cell with the largest upstream area. A corner is up to 1.4 times `snap_km`
  away, so a point can move further than the distance asked for.

### Downloading a run's output — a ZIP over SFTP

What is ticked in a stopped run's output on scratch comes down as one ZIP of at most 10 GiB,
read over SFTP and streamed
([ADR 0040](../decisions/0040-a-runs-output-on-scratch-downloads-as-a-zip-up-to-500-mb.md)).
It is [ADR 0036](../decisions/0036-a-folder-downloads-as-a-zip-up-to-500-mb.md)'s archive with
another source of bytes: the same writer (`tree_archive.py`, given a `connect` that yields a
reader for one entry), the same limit, the same three places per process (shared with the
published case), the same exact `Content-Length`, read-ahead and failed-stream behaviour.
The routes are in `web-gateway/backend/app/api/v1/run_files.py`, the listing and the SFTP
reader in `web-gateway/backend/app/services/run_files.py`, under the job:

| Route | Answers |
|---|---|
| `GET /api/v1/jobs/{job_id}/files?path=&cursor=` | one folder of the run's output: `{ id, path, folders: [{name, path}], files: [{name, path, size, lastModified}], nextCursor }`, folders first, 1000 entries a page, the cursor an offset |
| `GET /api/v1/jobs/{job_id}/files/folder?path=` | `{ path, files, bytes, limit_bytes, fits, complete }`: the folder at any depth, by a walk of at most 20 000 files and 60 s; past either, `fits: false, complete: false` |
| `POST /api/v1/jobs/{job_id}/files/archive` | the ZIP of the `names` in `folder` (a form or JSON, 1 to 1000 names, a folder's ending in `/`), named `<sim_id>-<name>.zip` for one entry, else `<sim_id>-<folder's name, or "files" at the root>.zip` |

- **The output directory** is `ANVIL_OUTPUT_BASE/<sim_id>/wbm_output/<sim_id>`, the directory
  the job's outcome record walks, built from the job's `sim_id` and never from the request or
  the job's `work_dir`. A path is checked as text by the published tree's rules (`422
  invalid_path`) and on Anvil: the folder's `realpath` must be the path asked for, so no part
  of it is a link. Only regular files and folders are listed; a link is never listed,
  followed or packed. A name or folder that is not there is `404 path_not_found`; no output
  directory is `404 output_missing`.
- **Who and which run.** The owner and holders of `JOB_VIEW_ANY` (staff and admins), as for
  the logs and the output routes; anyone else gets the 404 a missing job gets. The run has
  stopped (`COMPLETED`, `FAILED` or `CANCELLED`) and its files are on scratch: a draft that
  never ran is `404 output_missing`, a queued or running one `409 run_not_finished`, a
  purged one `410 output_purged`.
- **Limits and failures.** `413 selection_too_large` (with `bytes` and `limit_bytes`) before a
  byte is sent when the total is over 10 GiB or could not be totalled; `429 archive_busy`
  before Anvil is asked anything; `503 anvil_unreachable` (also when the login node's `python3`,
  `ANVIL_REMOTE_PYTHON`, is missing or older than 3.6, checked before the first byte) or
  `anvil_not_configured`. A read
  that fails once the response has begun (a file purged, replaced or longer than listed, a lost
  connection) ends the connection without a clean finish. Nothing is written on Anvil or in
  the backend.
- **The reads** use one SFTP channel on slurmly's one connection (`slurm.sftp_session`, private
  API like `stream_remote_file`), a channel for the listing and one for the stream. A file is
  read in 1 MiB pieces with two reads asked for at once: one at a time moved 1.0 MB/s from the
  local stack to Anvil and two moved 2.5 MB/s, what `ssh cat` carries on that link
  (measured 2026-10-25). Small files are read ahead by the writer.

The frontend passes the three routes through with the session's token
(`web-gateway/frontend/app/api/jobs/[id]/files/{,folder,archive}`, `web-gateway/frontend/lib/jobs/run-files-proxy.ts`). On the job page,
"Browse and download files" (`web-gateway/frontend/components/workspace/run-file-browser.tsx`) opens a browser of
the output directory that reuses the published files page's table, selection bar and
selection hook with the source `"run"`: the folder is kept in state, every row has a
checkbox, a ticked folder's size comes from `…/files/folder`, a selection over the limit is
marked before anyone clicks, and the bar offers no S3 command because there is none. The
backend's words are shown when the run is running, purged or has no output. It replaces the
flat file list built from the job's recorded manifest, which is capped at 5000 files.

## 6. What is absent, and not by oversight

Each row below was described as present in the v1.1 gateway overview that this
document replaces, or is what a reader of a typical FastAPI project would
assume. None of them is here:

| Expected | Reality |
|---|---|
| Celery workers | none. Submission is inline, status is polled (§5) |
| A Redis broker | `deploy/local/` starts one and `REDIS_URL` has a default, but **no code reads it**, and there is no Redis in either cluster manifest. It is a leftover |
| An S3 client in the backend | none, deliberately (§5) |
| MinIO | removed; see `ops/docs/reference/anvil-environment.md` (private) |
| MongoDB Atlas | self-hosted, in-cluster |
| Deck.gl / Plotly | not installed; Leaflet and two SVG components (§3) |
| A `/catalog/search` endpoint | the routes are `/repository/catalogue`, `/repository/mine` and, per kind, `/repository/datasets`, `/repository/model-inputs` |

## 7. Audit log

`web-gateway/backend/app/core/audit.py` appends to `audit_events`; admins and
staff read it at `GET /admin/audit-log`, newest first, optionally narrowed by
`category`, `actor_id` (a user id, or `system`) and a day range in the site's time
zone, `America/Indiana/Indianapolis` (`date_from`, `date_to`, both inclusive; the
console says so beside the date fields); the console's audit page and a user's
Recent activity card use them. `GET /admin/user-labels?ids=…` (`user:view:any`,
at most 100 ids) answers name and email for the users among a batch of ids, so
the admin simulation list and audit log show people rather than ids with one
query. Every event carries a category,
because the streams
have nothing in common: `auth` is low-volume and security-relevant (sign-in
success and failure, a throttled sign-in, registration, password reset and change,
role and status changes, SSO account creation and linking), `job` is operational (a
snapshot draft created as `simulation_derived` or `simulation_duplicated` (the event
ids keep the old word), `job_submitted`, `job_cancelled`, `job_status_changed` for
SLURM transitions, `job_continued`, `job_publish_submitted`, `job_published` and
`job_publish_failed`, `job_deleted`), `system` is an admin changing shared infrastructure
(`spool_cache_cleared`, with the counts; a dry run writes nothing), `content` is
an admin writing the Community page or the home feed (`community.workshop.create`, the
other `community.*` actions and `home.*`, listed in §4).

Job-status events are written **only at genuine transitions**. The sweep runs
on every background tick and every status-page load, so the audit call lives
in `slurm._move`, after a conditional write that changed the status. A poll
that finds nothing changed never reaches it. That placement is the only thing
keeping the log from filling with polling noise — preserve it if that code is
ever restructured. A delete writes `job_deleted` with the paths it removed. Editing a draft
writes nothing.

**Anvil's scratch, from the admin page.** Two admin-only routes
(`web-gateway/backend/app/api/v1/admin.py`, `web-gateway/backend/app/services/anvil_scratch.py`)
run one toolkit command on Anvil through `slurm.run_remote`, the same
`<ANVIL_OPENGHM_HOME>/bin/openghm … --config <ANVIL_OPENGHM_HOME>/gateway.toml`
a job uses, and return its JSON; the gateway keeps no copy of the cache's layout
(rule 4). `GET /api/v1/admin/anvil/scratch` (`system:view`) runs `spool status
--json`: the scratch quota in files and bytes, the cache per variant, the
unexpired leases, and `checked_at`. `POST /api/v1/admin/anvil/spool-cache/clear`
(`system:manage`, body `{"dry_run": false}`) runs `spool prune --all --json`,
which deletes every unit no running job holds, and writes a
`spool_cache_cleared` audit event unless it was a dry run. Both are asked of
Anvil on every call and send `retry_safe`: a status read and a second delete
are harmless. Errors are `{"code", "message"}`: 503 `anvil_not_configured`
(no toolkit home or no SSH credentials), 503 `anvil_unreachable`, and 502
`spool_status_failed` / `spool_clear_failed` (the toolkit exited non-zero, with
its stderr tail, or printed something that is not its JSON).

### The admin console

`/admin` is a sidebar over these pages
([authentication.md §5](authentication.md#5-accounts-and-who-manages-them) says who
gets in). Each reads one group of backend routes, and the backend decides again on
every call.

| Page | Shows | Routes (permission) |
|---|---|---|
| Overview | site counts, jobs and registrations per day, the status breakdown, the latest people and events | `GET /jobs/stats?user_id=*` and the three `GET /admin/metrics/…` routes (`job:view:any`, `user:view:any`), `GET /users`, `GET /admin/audit-log` |
| Users, one user | the directory with search and role and status filters; an account's facts, its role, status, run-permission and run-storage limit controls (with the user's usage), devices, recent jobs and activity | `GET /users`, `GET\|PATCH /users/{id}` and `/users/{id}/sessions` (`user:view:any`; the writes and the device list `user:manage`) |
| Simulations | every user's snapshot drafts, with status and owner filters | `GET /jobs?user_id=*` (`job:view:any`) |
| Audit log | events by category, actor and day range | `GET /admin/audit-log`, `GET /admin/user-labels` (`user:view:any`) |
| System | dependency health, which integrations are configured, runtime settings, Anvil scratch (below) | `GET /admin/system`, `GET /admin/anvil/scratch` (`system:view`), `POST /admin/anvil/spool-cache/clear` (`system:manage`) |
| Email | Resend's daily and monthly quota, a rich-text form (images, files) that sends one message to up to 50 addresses, and the sent messages (below) | everything under `/admin/email` (`email:manage`, admin and staff) |
| Home, Community | the CMS ([the home feed](#the-home-pages-latest-snapshots-news), [the Community page](#the-community-page)) | `/admin/home`, `/admin/community` (`content:manage`) |

`GET /admin/metrics/jobs` and `/registrations` take `days` (1 to 365, default 30),
`granularity` (`day` or `week`) and `tz`, an IANA zone for the bucket boundaries;
`/metrics/job-status` counts drafts by status, over `days` or all time, with every
status present at zero. `GET /admin/system` answers environment, version, uptime, a
MongoDB ping (2 s), whether Anvil answered the gateway the last time it used its SSH
connection and when (read from memory: the page does not connect),
whether CILogon's handoff secret, Resend and reCAPTCHA are set and whether mock auth
is on, and a few runtime settings; it never repeats an exception's text. `GET
/health` is the unauthenticated probe: `{status, environment}`.

The Email page (admin and staff, `email:manage`) asks Resend for its quota and sends one message to a list.
`GET /admin/email/usage` is Resend's `GET /usage` read at each call: used, limit and what
is left for the UTC day and the month, with the limit null where the plan has none (the
free plan has a daily cap of 100 and a monthly one of 3,000, and counts mail received as
well as sent; a paid plan has no daily cap). After a send the page shows the new count at
once and reads the quota again until Resend's count has caught up, since it can trail a
send by seconds.

`POST /admin/email/send` takes `to` (1 to 50 addresses), a `sender`, a one-line `subject`
and the message: `html` from the page's rich editor (up to 200,000 characters), or a
plain-text `body`. Each address gets its own copy. `layout` says how it is laid out:
`branded` (the default) is the layout of the account emails (a navy band, the subject as a
heading, a white card) without a greeting, a button or a footer, since the sender addresses
forward to a person; `plain` is only the message on a white page, with no band, heading or
card. The page remembers the choice from one message to the next and the history record
keeps it (`layout`; a record from before reads as `branded`). `POST /admin/email/preview`
takes `subject` (may be blank), `html` or `body`, `layout` and `attachments` (file ids), and returns the email as the
send would build it (`html` the whole document, `text` the plain-text part, images still
`cid:`), through the same function as the send, so what the page shows is what goes out. It
sends nothing, uses no quota and stores nothing (422 `message_empty` for a message with
nothing to show); the files are looked up as the send looks them up (the same 422s) and come
back described in `attachments`, the pictures in the text marked `inline`, so the list is what
would go. The page shows the email in a sandboxed frame at desktop or phone width, with a
plain-text tab and that file list. Pictures are read by the page and handed to the frame as
data, large ones shrunk for the preview only; the frame is made after they are in, because a
frame whose text is swapped while its dialog is still opening can stay blank.
`sender` is one of `EMAIL_SENDERS` (`admin@`, `info@`, `dev@` and `workshop@openghm.org`;
`GET /admin/email/senders` lists them, 422 `sender_not_allowed` for any other). The
`html` is never passed through: `app/services/email_html.py` rewrites it with an
allow-list (paragraphs, headings, lists, quotes, code, rules, bold, italic, underline,
strike, links to `http(s):` or `mailto:`, and images) and gives each tag the inline style
a mail client needs; scripts, remote or `data:` images and other markup are dropped, and a
plain-text alternative is built beside it (422 `message_empty` if nothing is left). The
editor keeps tables and colours out of a paste for the same reason.

Files go up first, one by one: `POST /admin/email/attachments` (multipart `file`, at most
10 MiB, 413 `attachment_too_large`; a type mail providers refuse, such as `.exe`, is 415
`attachment_type_not_allowed`) stores the bytes in the GridFS bucket `email_attachments`
with their facts in `admin_email_attachments`; `GET` returns them (images inline, anything
else as a download, always `nosniff`) and `DELETE` removes one that has not been sent. A
file never sent is removed after a day, at the next upload. The send names them in
`attachments` (at most 10, 10 MiB together, 422 `attachments_too_large` or
`attachment_not_found`); an image the `html` shows by the attachment route is sent inline
(`cid:`) and the rest as ordinary attachments. Resend's batch endpoint takes no
attachments, so a message with files goes one address at a time (about four a second, each
with its own idempotency key, one retry on a rate limit) where one without goes in a single
batch call. A message with files can end half done: the response is 200 with the addresses
reached and `failed` for the others (502 `email_send_failed` only if none went out), and
the page keeps the message and puts just the failed addresses back in To for a retry,
which may use the same files again.

The send reads the quota first and refuses the whole list, 409 `daily_quota_exceeded` or
`monthly_quota_exceeded`, when it would not fit; if Resend will not report the quota it
sends anyway and Resend enforces its own limit. Both routes answer 503
`email_not_configured` without `RESEND_API_KEY`, and 502 `email_usage_failed` or
`email_send_failed` with Resend's own words. A send is one `email_sent` audit event
(category system) naming the subject, the sender, the addresses, the file names and
Resend's ids, and one document in `admin_emails` holding the text and the sanitized HTML as
sent, who sent it, the attached files and one entry per address with Resend's message id
and the last event Resend reported for it. `GET /admin/email/history` lists them newest
first (`before`, `limit`) and `GET /admin/email/history/{id}` returns one with its message
and files; the page shows the HTML in a fully sandboxed frame. Both take `refresh`, which
asks Resend (`GET /emails`, newest first, up to 5 pages of 100, matched by message id) for
the status of recent messages that have not reached a final event (`delivered`, `bounced`,
`complained`, `failed`, `suppressed`, `canceled`, `opened`, `clicked`), and answer with the
stored status and `refresh_error` when Resend cannot be asked. `DELETE /admin/email/history/{id}`
(the trash button of a row; 204, 404 `not_found`) removes one message from the history with
its files, except a file another record also holds (a retry of a half-done send). It recalls
nothing, and the audit log keeps `email_sent` and gains `email_history_deleted`. Resend keeps only the
subject and last event; the message, the files and the sender are ours. `delivered` means
the receiving server accepted the mail: it is not proof that it reached an inbox (a
hotmail.com address was `delivered` and received nothing, see `ops/docs/reference/email.md`).

Account mail (verification, password reset, link confirmation, the registration notice)
does not go through these routes. `ACCOUNT_EMAIL_ENABLED=false`, which the local compose
file sets, logs each one instead of sending it ([local-development.md](local-development.md)).
The key must be allowed to read usage: Resend's changelog says to call it with a full-access
key, and whether the deployed key is one is not verified (open). A send with files and the
`cid:` images are tested against the real SDK on a stand-in HTTP layer (the request it builds
carries each file's exact bytes as base64, its type and, for a picture in the text, the
`content_id` the html's `cid:` points at); no real mail with an attachment has been sent, so
how Resend and a mail client present it is not verified (open).
