import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { getDataset, redirectToCanonicalId, redirectToOtherKindOrNotFound } from "@/lib/repository/detail-data";
import { PageBody } from "@/components/layout/page-hero";
import { Footer } from "@/components/landing/footer";
import { Button } from "@/components/ui/button";
import { DetailHero } from "@/components/repository/detail-hero";
import { TreeBrowser } from "@/components/repository/tree-browser";
import { ClampedName } from "@/components/common/clamped-name";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const dataset = await getDataset(id);
  return { title: dataset ? `Files of ${dataset.about.name} | OpenGHM` : "Snapshot not found | OpenGHM" };
}

export default async function DatasetFilesPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  const query = await searchParams;
  redirectToCanonicalId("snapshot", id, "/files", query);
  const dataset = await getDataset(id);
  if (!dataset) return redirectToOtherKindOrNotFound("snapshot", id, "/files", query);
  const { name } = dataset.about;

  return (
    <>
      <DetailHero
        kind="snapshot"
        name={name}
        breadcrumb={[{ label: name, href: `/repository/${id}` }, { label: "Files" }]}
        title={
          <ClampedName lines={3} title={`Files of ${name}`}>
            Files <span className="font-normal text-hero-foreground-muted">of {name}</span>
          </ClampedName>
        }
        actions={
          <Button variant="on-dark" size="xl" asChild>
            <Link href={`/repository/${id}`}>
              <ArrowLeft aria-hidden="true" />
              Back to snapshot
            </Link>
          </Button>
        }
      />

      <PageBody>
        <Suspense>
          <TreeBrowser kind="snapshot" id={id} name={name} />
        </Suspense>
      </PageBody>

      <Footer />
    </>
  );
}
