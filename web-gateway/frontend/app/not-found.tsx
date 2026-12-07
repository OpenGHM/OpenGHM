import type { Metadata } from "next";
import Link from "next/link";
import { Footer } from "@/components/landing/footer";
import { Compass } from "lucide-react";
import { PageBody } from "@/components/layout/page-hero";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/workspace/page-header";
import { siteFeatures } from "@/lib/features";

export const metadata: Metadata = { title: "Page not found | OpenGHM" };

/** Any address the site has no page for. */
export default function NotFound() {
  // The repository's button goes while the Data Repository is off (lib/features.ts).
  const { repository } = siteFeatures();
  return (
    <div className="flex min-h-screen flex-col">
      <PageHeader eyebrow="404" title="Page not found" />
      <PageBody className="flex-1">
        <section aria-labelledby="not-found-title">
          <Card className="items-center gap-3.5 border-0 px-6 py-14 text-center shadow-raised sm:py-16">
            <span
              aria-hidden="true"
              className="grid size-[52px] place-items-center rounded-2xl bg-secondary text-primary [&_svg]:size-5"
            >
              <Compass />
            </span>
            <h2 id="not-found-title" className="text-xl font-[650] tracking-[-0.01em] text-foreground">
              There is nothing at this address
            </h2>
            <p className="max-w-md text-sm text-muted-foreground text-pretty">
              The link may be mistyped, or the page may have moved.
            </p>
            <div className="mt-2 flex flex-col justify-center gap-2 sm:flex-row">
              <Button asChild size="lg">
                <Link href="/">Go to the home page</Link>
              </Button>
              {repository && (
                <Button asChild size="lg" variant="outline">
                  <Link href="/repository">Browse the Data Repository</Link>
                </Button>
              )}
            </div>
          </Card>
        </section>
      </PageBody>
      <Footer />
    </div>
  );
}
