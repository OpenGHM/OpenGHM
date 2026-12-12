import type { Metadata } from "next";
import Link from "next/link";
import { Footer } from "@/components/landing/footer";
import { PageBody, PageHero } from "@/components/layout/page-hero";
import { Button } from "@/components/ui/button";

// Generic on purpose: it names no page, so the title of a restricted area is
// not given to someone who may not open it.
export const metadata: Metadata = { title: "Access denied | OpenGHM" };

/** Any `forbidden()` call (app/admin/layout.tsx): served with status 403. */
export default function Forbidden() {
  return (
    <div className="flex min-h-screen flex-col">
      <PageHero eyebrow="403" title="Access denied" />
      <PageBody className="flex-1">
        <section className="rounded-card bg-card px-6 py-14 text-center shadow-raised">
          <h2 className="text-xl font-[650] tracking-[-0.01em] text-foreground">
            You do not have access to this page
          </h2>
          <p className="mx-auto mt-2 max-w-md text-sm text-muted-foreground text-pretty">
            If you think you should have access, ask an administrator.
          </p>
          <Button asChild size="lg" className="mt-5">
            <Link href="/">Back to home</Link>
          </Button>
        </section>
      </PageBody>
      <Footer />
    </div>
  );
}
