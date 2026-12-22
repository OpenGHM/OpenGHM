import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { pathWithQuery } from "@/lib/auth-redirect";
import { isUnauthorizedError, redirectToSignIn, workspaceSession } from "@/lib/auth-guard";
import { SignInRequired } from "@/components/workspace/sign-in-required";
import { Footer } from "@/components/landing/footer";
import { PageBody } from "@/components/layout/page-hero";
import { PageHeader } from "@/components/workspace/page-header";
import { SnapshotChooser } from "@/components/workspace/snapshot-chooser";
import { WizardLayout } from "@/components/workspace/wizard-layout";
import { fetchJobs } from "@/lib/jobs/actions";
import { fetchModelInputIds, fetchSnapshots } from "@/lib/repository/actions";
import { parsePickerFilters, toURLSearchParams } from "@/lib/repository/url-filters";
import { clampedQuery } from "@/lib/workspace/clamp-page";
import type { CatalogueResponse } from "@/lib/repository/types";

export const metadata: Metadata = { title: "Choose a snapshot | OpenGHM" };

/**
 * "Build on a published snapshot" (ADR 0028): choose the model snapshot a new snapshot draft starts
 * from. The server reads what the screen needs once: the picker's first result for the URL's search
 * and filters, and which snapshots the caller has based a recent snapshot draft on (the first page
 * of their snapshot drafts), for the "Used before" mark.
 */
export default async function ChooseSnapshotPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const rawParams = await searchParams;
  const here = pathWithQuery("/workspace/new/snapshots", rawParams);
  const access = await workspaceSession();
  if ("signedOut" in access) return <SignInRequired reason={access.signedOut} here={here} />;

  const filters = parsePickerFilters(toURLSearchParams(rawParams));

  // The picker's reads are best effort: it asks again on interaction (and has
  // a Retry), and the badge degrades to "Checking…" without the model-input ids.
  const snapshotsRead = fetchSnapshots(filters).catch((): CatalogueResponse | null => null);
  const modelInputIdsRead = fetchModelInputIds().catch(() => null);

  let usedIds: string[] = [];
  try {
    const { items } = await fetchJobs(1);
    usedIds = [...new Set(items.flatMap((job) => (job.dataset_id ? [job.dataset_id] : [])))];
  } catch (error) {
    if (isUnauthorizedError(error)) redirectToSignIn(here);
    // Backend unavailable: nothing is marked as used.
  }

  const [data, modelInputIds] = await Promise.all([snapshotsRead, modelInputIdsRead]);

  // a page past the last one is the last page, not a count above "nothing published" with no pager
  const clamped = clampedQuery(rawParams, filters.page, data);
  if (clamped) redirect(pathWithQuery("/workspace/new/snapshots", clamped));

  return (
    <div className="flex min-h-screen flex-col">
      <PageHeader
        breadcrumb={[
          { label: "Snapshot drafts", href: "/workspace" },
          { label: "New snapshot", href: "/workspace/new" },
          { label: "Choose a snapshot" },
        ]}
        title="Choose a snapshot to build on"
        meta="Pick the published simulation closest to your question."
      >
        <Link
          href="/workspace/new"
          className="inline-flex min-h-10 w-fit items-center gap-1.5 rounded-full border border-white/20 bg-white/5 py-0 pr-3.5 pl-2.5 text-sm font-medium text-white transition-colors hover:bg-white/15"
        >
          <ChevronLeft aria-hidden="true" className="size-4" />
          Where to start
        </Link>
      </PageHeader>

      <PageBody className="flex-1">
        <WizardLayout step="start" facts={{}}>
          <SnapshotChooser usedIds={usedIds} picker={{ filters, data, modelInputIds }} />
        </WizardLayout>
      </PageBody>
      <Footer />
    </div>
  );
}
