import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { publicSiteUrl } from "@/lib/public-url";
import { getDataset, getModelInput, redirectToCanonicalId, redirectToOtherKindOrNotFound } from "@/lib/repository/detail-data";
import { fetchDatasetLinks, fetchWbmCode } from "@/lib/repository/actions";
import { formatUtcLongDate } from "@/lib/repository/dates";
import { startsNewDraft } from "@/lib/repository/wbm-code";
import { PageBody } from "@/components/layout/page-hero";
import { Footer } from "@/components/landing/footer";
import { Button } from "@/components/ui/button";
import { ComingSoonChip } from "@/components/ui/coming-soon-chip";
import { WhenWorkspace } from "@/components/site-features";
import { CitationCard } from "@/components/repository/citation-card";
import { DatasetJsonLd } from "@/components/repository/dataset-json-ld";
import { BackToCatalogueLink } from "@/components/repository/back-to-catalogue-link";
import { DetailHero, HeroChip } from "@/components/repository/detail-hero";
import { modelInputsSummary, SnapshotModelInputs } from "@/components/repository/snapshot-model-inputs";
import { DetailSection } from "@/components/repository/detail-section";
import {
  ActiveProcessesSection,
  CreatorsSection,
  DescriptionSection,
  InfoSection,
  KeywordsSection,
  RelatedLinksSection,
  SpatialCoverageSection,
} from "@/components/repository/detail-parts";
import { DownloadSkeleton, SnapshotDownloadSection } from "@/components/repository/download-section";
import { OutputCard } from "@/components/output/output-card";
import { ExecutionCard } from "@/components/repository/execution-card";
import { OutputVariablesTable } from "@/components/repository/output-variables-table";
import { OutputSkeleton } from "@/components/output/output-skeleton";
import { newWizardPath } from "@/lib/workspace/draft-wizard";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const dataset = await getDataset(id);
  return { title: dataset ? `${dataset.about.name} | OpenGHM` : "Snapshot not found | OpenGHM" };
}

export default async function DatasetDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  const query = await searchParams;
  redirectToCanonicalId("snapshot", id, "", query);
  const dataset = await getDataset(id);
  if (!dataset) return redirectToOtherKindOrNotFound("snapshot", id, "", query);

  const { about, simulation, uses, runtime } = dataset;
  // The snapshot links its model inputs by id. Show each one's catalogue name and
  // category, and link to its page, when the catalogue holds it; a lookup failure
  // only costs the name, never the page.
  const modelInputs = await Promise.all(
    uses.modelInputs.map(async ({ id: inputId }) => ({
      id: inputId,
      found: await getModelInput(inputId).catch(() => null),
    }))
  );
  // Why a withdrawn version was withdrawn comes from the published list of code
  // versions; a page that cannot read it still says it was withdrawn.
  const codeReason =
    dataset.codeState === "withdrawn"
      ? ((await fetchWbmCode())?.versions.find((v) => v.version === uses.modelCode.version)?.reason ?? null)
      : null;
  const temporalLabel = `${simulation.temporalCoverage.start} – ${simulation.temporalCoverage.end}`;
  const resolutionLabel = `${simulation.resolution.value} ${simulation.resolution.unit}`;

  return (
    <>
      <DatasetJsonLd dataset={dataset} />
      <DetailHero
        kind="snapshot"
        name={about.name}
        tags={about.tags}
        breadcrumb={[{ label: about.name }]}
        timeline={simulation.temporalCoverage}
        chips={
          <>
            <HeroChip label="Coverage">{temporalLabel}</HeroChip>
            <HeroChip label="Resolution">{resolutionLabel}</HeroChip>
          </>
        }
        actions={
          <>
            <Button variant="on-dark" size="xl" asChild>
              <BackToCatalogueLink>
                <ArrowLeft aria-hidden="true" />
                Back to Data Repository
              </BackToCatalogueLink>
            </Button>
            <WhenWorkspace
              off={
                <Button
                  variant="on-dark"
                  size="xl"
                  disabled
                  className="h-auto flex-col items-start justify-center gap-px py-2 disabled:opacity-100"
                >
                  <span className="flex items-center gap-2 text-[11.5px] font-normal text-white/60">
                    Start a new snapshot draft from it
                    <ComingSoonChip tone="dark" />
                  </span>
                  <span className="opacity-60">Run this snapshot</span>
                </Button>
              }
            >
              {startsNewDraft(dataset.codeState) ? (
                <Button
                  size="xl"
                  asChild
                  className="h-auto flex-col items-start justify-center gap-px py-2 shadow-float"
                >
                  <Link href={newWizardPath(dataset.id)}>
                    <span className="text-[11.5px] font-normal text-white/80">
                      Start a new snapshot draft from it
                    </span>
                    Run this snapshot →
                  </Link>
                </Button>
              ) : (
                // Its WBM code is not current: the server refuses a new snapshot draft from it.
                <Button
                  variant="on-dark"
                  size="xl"
                  disabled
                  className="h-auto flex-col items-start justify-center gap-px py-2 disabled:opacity-100"
                >
                  <span className="text-[11.5px] font-normal text-white/60">
                    Its WBM code is not current; see Code, Container &amp; Execution
                  </span>
                  <span className="opacity-60">Run this snapshot</span>
                </Button>
              )}
            </WhenWorkspace>
          </>
        }
      />

      <PageBody>
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
          {/* Left column */}
          <div className="flex min-w-0 flex-col gap-4">
            <DescriptionSection description={about.description} />

            <SpatialCoverageSection
              north={simulation.spatialCoverage.northlimit}
              south={simulation.spatialCoverage.southlimit}
              east={simulation.spatialCoverage.eastlimit}
              west={simulation.spatialCoverage.westlimit}
              projection={simulation.spatialCoverage.projection}
            />

            <SnapshotModelInputs inputs={modelInputs} />

            {/* The output on a map: read on Anvil by the toolkit (ADR 0033); the URL query holds the view */}
            <div id="output" className="scroll-mt-24">
              <Suspense fallback={<OutputSkeleton />}>
                <SnapshotOutputCard id={dataset.id} />
              </Suspense>
            </div>

            {simulation.outputVariables.length > 0 && (
              <DetailSection
                title="Output Variables"
                aside={
                  <span className="font-mono text-xs text-muted-foreground">
                    {simulation.outputVariables.length} configured
                  </span>
                }
              >
                <p className="text-[13.5px] leading-relaxed text-pretty text-muted-foreground">
                  The variables this run was configured to write. The output files can hold more: a variable written
                  per mask, such as dischMsk, appears there once for each mask (dischMsk_1, dischMsk_4, …).
                </p>
                <OutputVariablesTable variables={simulation.outputVariables} />
              </DetailSection>
            )}

            {simulation.activeProcesses.length > 0 && (
              <ActiveProcessesSection processes={simulation.activeProcesses} />
            )}

            {about.relatedLink && about.relatedLink.length > 0 && (
              <RelatedLinksSection links={about.relatedLink} />
            )}

            {/* Citation — the catalogue card's Cite link lands here */}
            <div id="cite" className="scroll-mt-24">
              <CitationCard dataset={dataset} path={`/repository/${id}`} siteUrl={publicSiteUrl()} />
            </div>

            {/* Download — links from the backend, bytes from Anvil S3; streamed in */}
            <div id="download" className="scroll-mt-24">
              <Suspense fallback={<DownloadSkeleton />}>
                <SnapshotDownloadSection dataset={dataset} />
              </Suspense>
            </div>
          </div>

          {/* Right column */}
          <aside className="flex min-w-0 flex-col gap-4">
            <InfoSection
              title="Snapshot info"
              rows={[
                { label: "License", value: about.license, href: dataset.licenseUrl },
                {
                  label: "Generated At",
                  value: formatUtcLongDate(dataset.generatedAt),
                },
                {
                  label: "Model inputs",
                  value: modelInputsSummary(modelInputs),
                  internalHref: "#model-inputs",
                  clamp: 3 as const,
                },
                {
                  label: "Suggested for a new run",
                  value: `${simulation.recommendedCompute.cores} cores · ${simulation.recommendedCompute.walltime}`,
                  mono: true,
                },
                { label: "Run init", value: simulation.init, mono: true },
              ]}
            />

            {/* Code, Container & Execution — uses/runtime, not shown by the legacy UI at all */}
            <ExecutionCard uses={uses} runtime={runtime} codeState={dataset.codeState} codeReason={codeReason} />

            {about.keywords.length > 0 && <KeywordsSection keywords={about.keywords} />}

            {about.creator.length > 0 && <CreatorsSection creators={about.creator} />}
          </aside>
        </div>
      </PageBody>

      <Footer />
    </>
  );
}

/**
 * The Output card of a published snapshot, told where its output is in S3 (the tree's URL and its
 * runs), so that "Download NetCDF" can hand over a file that is already published instead of
 * cutting one. Without the links (they could not be read) it cuts every download.
 */
async function SnapshotOutputCard({ id }: { id: string }) {
  const links = await fetchDatasetLinks(id).catch(() => null);
  const runs = links ? [...new Set(links.output.map((f) => f.run))] : [];
  return (
    <OutputCard
      source={{ kind: "dataset", id }}
      published={links && runs.length > 0 ? { treeUrl: links.treeUrl, runs } : undefined}
    />
  );
}
