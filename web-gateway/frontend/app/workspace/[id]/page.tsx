import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { pathWithQuery } from "@/lib/auth-redirect";
import { currentRole, workspaceSession } from "@/lib/auth-guard";
import { SignInRequired } from "@/components/workspace/sign-in-required";
import { Footer } from "@/components/landing/footer";
import { DraftWizard } from "@/components/workspace/draft-wizard";
import { ForeignDraft } from "@/components/workspace/foreign-draft";
import { JobDetail } from "@/components/workspace/job-detail";
import { fetchMe } from "@/lib/account/actions";
import { needsViewerEmail } from "@/lib/workspace/cancelled-by";
import { displayName } from "@/lib/jobs/display-name";
import { getJob } from "@/lib/jobs/detail-data";
import { basisOf, isCodeBasis } from "@/lib/jobs/basis";
import { codeContext } from "@/lib/workspace/code-context";
import { runsClimatology, submitBlockedReason } from "@/lib/jobs/compute";
import { fetchDatasetById } from "@/lib/repository/actions";
import type { Dataset } from "@/lib/repository/types";
import type { DraftContext } from "@/lib/workspace/draft-state";
import { markedMonthly } from "@/lib/workspace/monthly-outputs";
import { canonicalId, decodeSegment } from "@/lib/workspace/route-param";
import { parseAnchor, recommendedComputeFor } from "@/lib/workspace/draft-wizard";

/** The tab's title: the snapshot draft's name, as the page calls it. A draft that
 *  cannot be read (not signed in, not found) gets the generic one; the page says why. */
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const id = decodeSegment((await params).id);
  const result = id === null ? null : await getJob(id).catch(() => null);
  return { title: result?.ok ? `${displayName(result.data)} | OpenGHM` : "Snapshot draft | OpenGHM" };
}

/**
 * A job of the signed-in user, as the backend has it. A DRAFT opens the draft
 * settings page (`?step=<tree group>` scrolls to a section, the top when absent); every other status
 * is the status page. The dev-only design preview (`app/dev/workspace/[state]`)
 * renders the same `JobDetail` for the statuses.
 */
export default async function JobDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const id = decodeSegment((await params).id);
  if (id === null) notFound();
  const query = await searchParams;
  // `3D8B…` names the same run as `3d8b…`: one address, the lower-case one.
  if (canonicalId(id) !== id) redirect(pathWithQuery(`/workspace/${canonicalId(id)}`, query));
  const here = pathWithQuery(`/workspace/${encodeURIComponent(id)}`, query);
  const access = await workspaceSession();
  if ("signedOut" in access) return <SignInRequired reason={access.signedOut} here={here} />;

  const result = await getJob(id);
  if (!result.ok) {
    if (result.reason === "session_expired") return <SignInRequired reason="expired" here={here} />;
    if (result.reason === "not_found") notFound();
    throw new Error(result.message);
  }
  const job = result.data;
  const owner = job.user_id === access.session.user.id;

  if (job.status === "DRAFT") {
    // An administrator or staff member can read another person's draft but not
    // change it: the editor would offer every action and fail each with a 404.
    if (!owner) return <ForeignDraft />;
    // The snapshot the draft starts from: null means it left the repository,
    // a throw means it could not be read just now. The wizard tells them
    // apart, because only the first can never be submitted.
    // A draft that starts from a WBM code version has no snapshot to read (ADR 0050).
    const basis = basisOf(job);
    let ctx: DraftContext;
    if (isCodeBasis(basis)) {
      ctx = await codeContext(basis.name, basis.version, job.dataset_title);
    } else {
      try {
        const dataset = await fetchDatasetById(basis.id);
        ctx = dataset ? { dataset, snapshotState: "found" } : { dataset: null, snapshotState: "gone" };
      } catch {
        ctx = { dataset: null, snapshotState: "unavailable" };
      }
    }
    // Who may submit (ADR 0024). A failed lookup leaves it to the backend's answer.
    const me = await fetchMe();
    return (
      <div className="flex min-h-screen flex-col">
          <DraftWizard
          key={job.id}
          job={job}
          ctx={ctx}
          blockedReason={submitBlockedReason(me)}
          initialStep={parseAnchor(query.step)}
        />
        <Footer />
      </div>
    );
  }

  // "You cancelled this" needs to know who is looking, also on a page opened
  // while the job is queued or running that is later cancelled live.
  const viewerEmail = needsViewerEmail(job.status) ? ((await fetchMe())?.email ?? null) : null;

  // The base snapshot, read once for two things: what the job asked for when it
  // chose no cores of its own, and for the walltime it asked for (the
  // recommendation; snapshots never change, so reading it now gives what the
  // submit read), and the `about` the
  // publish form fills from when the draft stores none. Null when it cannot be
  // read just now: the page then shows a dash, and the form starts as the draft
  // has it, rather than a guess.
  let base: Dataset | null = null;
  try {
    base = job.dataset_id ? await fetchDatasetById(job.dataset_id) : null;
  } catch {
    base = null;
  }
  const recommended = recommendedComputeFor(base);

  return (
    <div className="flex min-h-screen flex-col">
      <JobDetail
        job={job}
        viewerEmail={viewerEmail}
        recommended={recommended}
        postProcessing={runsClimatology(job.parameters.post_processing, base?.postProcessing)}
        baseAbout={base?.about ?? null}
        coverage={base?.simulation.temporalCoverage ?? null}
        snapshotMonthly={markedMonthly(base?.simulation.outputVariables ?? [])}
        access={{ owner, publisher: owner || (await currentRole()) === "admin" }}
      />
      <Footer />
    </div>
  );
}
