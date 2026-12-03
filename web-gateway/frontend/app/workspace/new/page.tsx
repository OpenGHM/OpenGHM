import type { Metadata } from "next";
import { pathWithQuery } from "@/lib/auth-redirect";
import { workspaceSession } from "@/lib/auth-guard";
import { SignInRequired } from "@/components/workspace/sign-in-required";
import { Footer } from "@/components/landing/footer";
import { PageBody } from "@/components/layout/page-hero";
import { PageHeader, draftBreadcrumb } from "@/components/workspace/page-header";
import { StartFrom } from "@/components/workspace/start-from";
import type { StartExample } from "@/components/workspace/start-cards";
import { snapshotBox } from "@/components/workspace/snapshot-facts";
import { fetchSnapshots, fetchWbmCode } from "@/lib/repository/actions";
import { splitByCodeState } from "@/lib/repository/wbm-code";
import { parsePickerFilters } from "@/lib/repository/url-filters";

export const metadata: Metadata = { title: "New snapshot | OpenGHM" };

/** The first card's picture: a few published snapshots a new draft can start from, read once and best effort. */
async function readExamples(): Promise<StartExample[]> {
  try {
    const { items } = await fetchSnapshots(parsePickerFilters(new URLSearchParams()));
    const snapshots = items.filter((item) => item.kind === "snapshot");
    return splitByCodeState(snapshots)
      .offered.slice(0, 3)
      .map((d) => ({ id: d.id, title: d.about.name, box: snapshotBox(d) }));
  } catch {
    return [];
  }
}

/**
 * The start of a new snapshot draft (ADR 0028, ADR 0050): build on a published snapshot, which opens
 * the chooser (`/workspace/new/snapshots`), or start from scratch on a WBM version. The server reads
 * the WBM versions a draft can start from and a few snapshots to show; both are best effort (the card
 * says when the versions could not be read).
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

  // null when the list of WBM versions cannot be read.
  const [examples, code] = await Promise.all([readExamples(), fetchWbmCode()]);

  return (
    <div className="flex min-h-screen flex-col">
      <PageHeader
        breadcrumb={draftBreadcrumb("New snapshot")}
        title="How do you want to start?"
        meta="Nothing is created until you save it or run it."
      />

      <PageBody className="flex-1">
        <StartFrom examples={examples} code={code} />
      </PageBody>
      <Footer />
    </div>
  );
}
