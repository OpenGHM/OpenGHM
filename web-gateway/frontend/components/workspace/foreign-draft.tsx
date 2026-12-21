import Link from "next/link";
import { Lock } from "lucide-react";
import { Footer } from "@/components/landing/footer";
import { PageBody } from "@/components/layout/page-hero";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/workspace/page-header";

/**
 * What an administrator or staff member sees at the address of someone else's
 * snapshot draft. The backend lets them read it (`job:view:any`) but only its
 * owner may change, test, submit, publish or delete it (a draft is private
 * work), so the editor would show every control and answer each with a 404
 * ("This snapshot draft was deleted"). The simulations list in the admin
 * console shows what a draft holds; this page says why it does not open here.
 */
export function ForeignDraft() {
  return (
    <div className="flex min-h-screen flex-col">
      <PageHeader eyebrow="Workspace" title="Snapshot draft" />
      <PageBody className="flex-1">
        <section aria-labelledby="foreign-draft-title">
          <Card className="items-center gap-3.5 border-0 px-6 py-14 text-center shadow-raised sm:py-16">
            <span
              aria-hidden="true"
              className="grid size-[52px] place-items-center rounded-2xl bg-secondary text-primary [&_svg]:size-5"
            >
              <Lock />
            </span>
            <h2 id="foreign-draft-title" className="text-[20px] font-[650] tracking-[-0.01em] text-foreground">
              This snapshot draft belongs to another user
            </h2>
            <p className="max-w-md text-sm text-muted-foreground text-pretty">
              A snapshot draft is its owner&apos;s private work. Only the person who made it can change, test, run
              or publish it.
            </p>
            <Button asChild size="lg" className="mt-2">
              <Link href="/admin/jobs">Back to the admin Simulations list</Link>
            </Button>
          </Card>
        </section>
      </PageBody>
      <Footer />
    </div>
  );
}
