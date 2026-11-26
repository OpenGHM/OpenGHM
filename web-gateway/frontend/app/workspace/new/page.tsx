import type { Metadata } from "next";
import { pathWithQuery } from "@/lib/auth-redirect";
import { isUnauthorizedError, redirectToSignIn, workspaceSession } from "@/lib/auth-guard";
import { SignInRequired } from "@/components/workspace/sign-in-required";
import { Footer } from "@/components/landing/footer";
import { StartProgress } from "@/components/workspace/draft-progress";
import { PageBody } from "@/components/layout/page-hero";
import { PageHeader, draftBreadcrumb } from "@/components/workspace/page-header";
import { StartFrom } from "@/components/workspace/start-from";
import { WizardLayout } from "@/components/workspace/wizard-layout";
import { fetchJobs } from "@/lib/jobs/actions";
import { fetchModelInputIds, fetchSnapshots, fetchWbmCode } from "@/lib/repository/actions";
import { parsePickerFilters, toURLSearchParams } from "@/lib/repository/url-filters";
import type { CatalogueResponse } from "@/lib/repository/types";

export const metadata: Metadata = { title: "New snapshot | OpenGHM" };

/**
 * Step 1 of the draft wizard (ADR 0028): choose a model snapshot. The server
 * reads what the screen needs once: the picker's first result for the URL's
 * search and filters, and which snapshots the caller has based a recent
 * snapshot draft on (the first page of their snapshot drafts), for the "Used before"
 * mark.
 */
export default async function NewDraftPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const rawParams = await searchParams;
  const here = pathWithQuery("/workspace/new", rawParams);
  const access = await workspaceSession();
  if ("signedOut" in access) return <SignInRequired reason={access.signedOut} here={here} />;

  const filters = parsePickerFilters(toURLSearchParams(rawParams));

  // The picker's reads are best effort: it asks again on interaction (and has
  // a Retry), and the badge degrades to "Checking…" without the model-input ids.
  const snapshotsRead = fetchSnapshots(filters).catch((): CatalogueResponse | null => null);
  const modelInputIdsRead = fetchModelInputIds().catch(() => null);
  // The WBM versions a new snapshot can start from (ADR 0050); null when the list cannot be read.
  const codeRead = fetchWbmCode();

  let usedIds: string[] = [];
  try {
    const { items } = await fetchJobs(1);
    usedIds = [...new Set(items.flatMap((job) => (job.dataset_id ? [job.dataset_id] : [])))];
  } catch (error) {
    if (isUnauthorizedError(error)) redirectToSignIn(here);
    // Backend unavailable: nothing is marked as used.
  }

  const [data, modelInputIds, code] = await Promise.all([snapshotsRead, modelInputIdsRead, codeRead]);

  return (
    <div className="flex min-h-screen flex-col">
      <PageHeader
        breadcrumb={draftBreadcrumb("New snapshot")}
        title="New snapshot"
        meta="Start from a published model snapshot or from a WBM code version"
      >
        <StartProgress />
      </PageHeader>

      <PageBody className="flex-1">
        <WizardLayout step="start" facts={{}}>
          <StartFrom usedIds={usedIds} picker={{ filters, data, modelInputIds }} code={code} />
        </WizardLayout>
      </PageBody>
      <Footer />
    </div>
  );
}
