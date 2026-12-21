import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { pathWithQuery } from "@/lib/auth-redirect";
import { workspaceSession } from "@/lib/auth-guard";
import { SignInRequired } from "@/components/workspace/sign-in-required";
import { Footer } from "@/components/landing/footer";
import { CodeNotStartable } from "@/components/workspace/code-not-startable";
import { DraftWizard } from "@/components/workspace/draft-wizard";
import { fetchMe } from "@/lib/account/actions";
import { previewCodeDraft } from "@/lib/jobs/actions";
import { basisRef } from "@/lib/jobs/basis";
import { submitBlockedReason } from "@/lib/jobs/compute";
import { codeContext } from "@/lib/workspace/code-context";
import { decodeSegment } from "@/lib/workspace/route-param";
import { newCodeWizardPath, parseAnchor } from "@/lib/workspace/draft-wizard";

export const metadata: Metadata = { title: "New snapshot | OpenGHM" };

/**
 * A new snapshot draft that starts from a WBM code version and nothing else, before it exists
 * (ADR 0050): the settings page of an empty draft, with nothing stored. The server
 * reads the draft the version would give (`previewCodeDraft`); from there everything the person
 * chooses stays in the browser until "Save as draft" (or Submit) creates the stored draft and
 * opens it at `/workspace/<id>`. `?step=<tree group>` scrolls to a section, the top when absent (a retired step name opens the one that took over). A
 * version a draft cannot start from (not current, no container image pinned, not listed) is
 * refused by the backend with a sentence, shown here with the way back.
 */
export default async function NewDraftFromCodePage({
  params,
  searchParams,
}: {
  params: Promise<{ name: string; version: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await params;
  const name = decodeSegment(raw.name);
  const version = decodeSegment(raw.version);
  if (name === null || version === null || name.trim() === "" || version.trim() === "") notFound();
  const query = await searchParams;
  const here = pathWithQuery(newCodeWizardPath(name, version), query);
  const access = await workspaceSession();
  if ("signedOut" in access) return <SignInRequired reason={access.signedOut} here={here} />;

  const preview = await previewCodeDraft(name, version);
  if (!preview.ok) {
    if (preview.reason === "session_expired") return <SignInRequired reason="expired" here={here} />;
    if (preview.reason === "not_found") notFound();
    if (preview.code?.startsWith("wbm_code_")) return <CodeNotStartable message={preview.message} />;
    throw new Error(preview.message);
  }

  const ctx = await codeContext(name, version, preview.data.dataset_title);
  // Who may submit (ADR 0024). A failed lookup leaves it to the backend's answer.
  const me = await fetchMe();

  return (
    <div className="flex min-h-screen flex-col">
      <DraftWizard
        key={basisRef({ kind: "code", name, version })}
        job={preview.data}
        mode={{ kind: "new", datasetId: basisRef({ kind: "code", name, version }) }}
        ctx={ctx}
        blockedReason={submitBlockedReason(me)}
        initialStep={parseAnchor(query.step)}
      />
      <Footer />
    </div>
  );
}
