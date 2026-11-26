import Link from "next/link";
import { Footer } from "@/components/landing/footer";
import { PageBody } from "@/components/layout/page-hero";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { PageHeader, draftBreadcrumb } from "@/components/workspace/page-header";
import { CircleAlert } from "lucide-react";

/**
 * What `/workspace/new/code/<name>/<version>` shows when a draft cannot start from that WBM code
 * version (ADR 0050): not listed, not current, or no container image pinned for it
 * (`wbm_code_unknown`, `wbm_code_not_current`, `wbm_code_no_container`, `wbm_code_manifest_unreadable`).
 * The card says what the backend said, which is already plain, and leads back to Start from.
 */
export function CodeNotStartable({ message }: { message: string }) {
  return (
    <div className="flex min-h-screen flex-col">
      <PageHeader breadcrumb={draftBreadcrumb("New snapshot")} title="New snapshot" />
      <PageBody className="flex-1">
        <section aria-labelledby="code-not-startable-title">
          <Card className="items-center gap-3.5 border-0 px-6 py-14 text-center shadow-raised sm:py-16">
            <span
              aria-hidden="true"
              className="grid size-[52px] place-items-center rounded-2xl bg-warning/10 text-warning [&_svg]:size-5"
            >
              <CircleAlert />
            </span>
            <h2 id="code-not-startable-title" className="text-xl font-[650] tracking-[-0.01em] text-foreground">
              A new snapshot cannot start from this WBM version
            </h2>
            <p role="alert" className="max-w-md text-sm text-muted-foreground text-pretty">
              {message}
            </p>
            <Button asChild size="lg" className="mt-2">
              <Link href="/workspace/new">Choose another start</Link>
            </Button>
          </Card>
        </section>
      </PageBody>
      <Footer />
    </div>
  );
}
