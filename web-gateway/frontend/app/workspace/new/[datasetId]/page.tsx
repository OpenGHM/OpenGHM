import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { pathWithQuery } from "@/lib/auth-redirect";
import { workspaceSession } from "@/lib/auth-guard";
import { SignInRequired } from "@/components/workspace/sign-in-required";
import { Footer } from "@/components/landing/footer";
import { CodeNotCurrent } from "@/components/workspace/code-not-current";
import { DraftWizard } from "@/components/workspace/draft-wizard";
import { fetchMe } from "@/lib/account/actions";
import { previewDraft } from "@/lib/jobs/actions";
import { submitBlockedReason } from "@/lib/jobs/compute";
import { fetchDatasetById } from "@/lib/repository/actions";
import type { Dataset } from "@/lib/repository/types";
import type { DraftContext } from "@/lib/workspace/draft-state";
import { canonicalId, decodeSegment } from "@/lib/workspace/route-param";
import { parseAnchor } from "@/lib/workspace/draft-wizard";

export const metadata: Metadata = { title: "New snapshot | OpenGHM" };

/**
 * A new snapshot draft, before it exists (ADR 0028): the draft wizard on a
 * snapshot's defaults, with nothing stored. The server reads the draft the
 * snapshot would give (`previewDraft`) and the snapshot itself; from there
 * everything the person chooses stays in the browser until "Save as draft" (or
 * Submit) creates the stored draft and opens it at `/workspace/<id>`.
 * `?step=<tree group>|review` scrolls to a section; a new snapshot draft opens at the top of its settings page (ADR 0053).
 */
export default async function NewDraftFromSnapshotPage({
  params,
  searchParams,
}: {
  params: Promise<{ datasetId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const datasetId = decodeSegment((await params).datasetId);
  if (datasetId === null) notFound();
  const query = await searchParams;
  if (canonicalId(datasetId) !== datasetId) redirect(pathWithQuery(`/workspace/new/${canonicalId(datasetId)}`, query));
  const here = pathWithQuery(`/workspace/new/${encodeURIComponent(datasetId)}`, query);
  const access = await workspaceSession();
  if ("signedOut" in access) return <SignInRequired reason={access.signedOut} here={here} />;

  const preview = await previewDraft(datasetId);
  if (!preview.ok) {
    if (preview.reason === "session_expired") return <SignInRequired reason="expired" here={here} />;
    if (preview.reason === "not_found") notFound();
    // Its WBM code is not current: the backend's own sentence, and the way back.
    if (preview.code === "wbm_code_not_current") {
      return <CodeNotCurrent datasetId={datasetId} message={preview.message} />;
    }
    throw new Error(preview.message);
  }

  // The snapshot the draft starts from. One that left the repository cannot
  // start anything (the preview answers 404 for it too); one that could not be
  // read just now leaves the checks that need it to the backend.
  let dataset: Dataset | null = null;
  let unavailable = false;
  try {
    dataset = await fetchDatasetById(datasetId);
  } catch {
    unavailable = true;
  }
  if (!unavailable && !dataset) notFound();
  const ctx: DraftContext = unavailable
    ? { dataset: null, snapshotState: "unavailable" }
    : { dataset, snapshotState: "found" };

  // Who may submit (ADR 0024). A failed lookup leaves it to the backend's answer.
  const me = await fetchMe();

  return (
    <div className="flex min-h-screen flex-col">
      <DraftWizard
        key={datasetId}
        job={preview.data}
        mode={{ kind: "new", datasetId }}
        ctx={ctx}
        blockedReason={submitBlockedReason(me)}
        initialStep={parseAnchor(query.step)}
      />
      <Footer />
    </div>
  );
}
