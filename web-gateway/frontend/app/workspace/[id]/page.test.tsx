import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { workspaceSession, getJob } = vi.hoisted(() => ({ workspaceSession: vi.fn(), getJob: vi.fn() }));
vi.mock("@/lib/auth-guard", () => ({ workspaceSession, currentRole: vi.fn() }));
vi.mock("@/lib/jobs/detail-data", () => ({ getJob }));
vi.mock("@/lib/account/actions", () => ({ fetchMe: vi.fn() }));
vi.mock("@/lib/repository/actions", () => ({ fetchDatasetById: vi.fn() }));
vi.mock("@/components/workspace/job-detail", () => ({ JobDetail: () => null }));
vi.mock("@/components/workspace/draft-wizard", () => ({ DraftWizard: () => null }));
vi.mock("@/components/workspace/sign-in-required", () => ({ SignInRequired: () => null }));
vi.mock("@/lib/workspace/code-context", () => ({ codeContext: vi.fn() }));
vi.mock("@/lib/jobs/actions", () => ({}));
vi.mock("@/components/workspace/foreign-draft", () => ({ ForeignDraft: () => null }));
vi.mock("@/lib/workspace/cancelled-by", () => ({ needsViewerEmail: () => false }));
vi.mock("@/lib/jobs/compute", () => ({ runsClimatology: vi.fn(), submitBlockedReason: vi.fn() }));
vi.mock("@/lib/workspace/draft-wizard", () => ({ parseAnchor: vi.fn(), recommendedComputeFor: vi.fn() }));
vi.mock("@/lib/jobs/display-name", () => ({ displayName: vi.fn() }));
vi.mock("@/lib/jobs/basis", () => ({ basisOf: vi.fn(), isCodeBasis: vi.fn() }));
vi.mock("@/components/landing/footer", () => ({ Footer: () => null }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  },
}));

import JobDetailPage from "./page";

const open = (id: string, query: Record<string, string> = {}) =>
  JobDetailPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve(query) });

beforeEach(() => workspaceSession.mockResolvedValue({ session: { user: { id: "u1" } } }));
afterEach(() => vi.clearAllMocks());

describe("opening /workspace/<id>", () => {
  it("sends an upper-case run id to the lower-case address, keeping the query", async () => {
    await expect(open("3D8B6756-7E81-4A17-A161-C80FBF2DEFFC", { step: "run" })).rejects.toThrow(
      "NEXT_REDIRECT /workspace/3d8b6756-7e81-4a17-a161-c80fbf2deffc?step=run"
    );
    expect(getJob).not.toHaveBeenCalled();
  });

  it("is the app's own not-found for invalid percent-encoding", async () => {
    await expect(open("%E0%A4%A")).rejects.toThrow("NEXT_NOT_FOUND");
    expect(getJob).not.toHaveBeenCalled();
  });
});
