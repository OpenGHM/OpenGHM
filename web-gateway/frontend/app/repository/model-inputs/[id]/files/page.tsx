import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { getModelInput, redirectToCanonicalId, redirectToOtherKindOrNotFound } from "@/lib/repository/detail-data";
import { PageBody } from "@/components/layout/page-hero";
import { Footer } from "@/components/landing/footer";
import { Button } from "@/components/ui/button";
import { DetailHero } from "@/components/repository/detail-hero";
import { TreeBrowser } from "@/components/repository/tree-browser";
import { ClampedName } from "@/components/common/clamped-name";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const modelInput = await getModelInput(id);
  return { title: modelInput ? `Files of ${modelInput.about.name} | OpenGHM` : "Model input not found | OpenGHM" };
}

export default async function ModelInputFilesPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  const query = await searchParams;
  redirectToCanonicalId("model-input", id, "/files", query);
  const modelInput = await getModelInput(id);
  if (!modelInput) return redirectToOtherKindOrNotFound("model-input", id, "/files", query);
  const { name } = modelInput.about;

  return (
    <>
      <DetailHero
        kind="model-input"
        name={name}
        breadcrumb={[{ label: name, href: `/repository/model-inputs/${id}` }, { label: "Files" }]}
        title={
          <ClampedName lines={3} title={`Files of ${name}`}>
            Files <span className="font-normal text-hero-foreground-muted">of {name}</span>
          </ClampedName>
        }
        actions={
          <Button variant="on-dark" size="xl" asChild>
            <Link href={`/repository/model-inputs/${id}`}>
              <ArrowLeft aria-hidden="true" />
              Back to model input
            </Link>
          </Button>
        }
      />

      <PageBody>
        <Suspense>
          <TreeBrowser kind="model_input" id={id} name={name} />
        </Suspense>
      </PageBody>

      <Footer />
    </>
  );
}
