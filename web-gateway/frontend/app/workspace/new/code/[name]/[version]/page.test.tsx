import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const { workspaceSession, previewCodeDraft, fetchMe, codeContext } = vi.hoisted(() => ({
  workspaceSession: vi.fn(),
  previewCodeDraft: vi.fn(),
  fetchMe: vi.fn(),
  codeContext: vi.fn(),
}));
vi.mock("@/lib/auth-guard", () => ({ workspaceSession }));
vi.mock("@/lib/jobs/actions", () => ({ previewCodeDraft }));
vi.mock("@/lib/account/actions", () => ({ fetchMe }));
vi.mock("@/lib/workspace/code-context", () => ({ codeContext }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("@/components/landing/header", () => ({ Header: () => <header /> }));
vi.mock("@/components/landing/footer", () => ({ Footer: () => <footer /> }));
vi.mock("@/components/workspace/draft-wizard", () => ({ DraftWizard: () => <div data-testid="wizard" /> }));

import NewDraftFromCodePage from "./page";

const open = (name: string, version: string) =>
  NewDraftFromCodePage({ params: Promise.resolve({ name, version }), searchParams: Promise.resolve({}) });

beforeEach(() => {
  workspaceSession.mockResolvedValue({ session: {} });
  fetchMe.mockResolvedValue(null);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("opening /workspace/new/code/<name>/<version>", () => {
  it("decodes the segments before it asks and before it prints them", async () => {
    previewCodeDraft.mockResolvedValue({
      ok: false,
      reason: "error",
      status: 422,
      code: "wbm_code_unknown",
      message: "WBM 26.10.0 is not a published code version.",
    });
    render(await open("wbm", "26.10.0%2Dr1"));
    expect(previewCodeDraft).toHaveBeenCalledWith("wbm", "26.10.0-r1");
    expect(screen.getByRole("alert")).toBeTruthy();
  });

  it("is the app's own not-found for a blank version or invalid percent-encoding, asking nothing", async () => {
    await expect(open("wbm", "%20")).rejects.toThrow("NEXT_NOT_FOUND");
    await expect(open("wbm", "%E0%A4%A")).rejects.toThrow("NEXT_NOT_FOUND");
    expect(previewCodeDraft).not.toHaveBeenCalled();
  });
});
