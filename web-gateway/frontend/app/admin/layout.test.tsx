import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const { auth, redirect, forbidden } = vi.hoisted(() => ({
  auth: vi.fn(),
  forbidden: vi.fn(() => {
    throw new Error("forbidden");
  }),
  redirect: vi.fn((to: string) => {
    throw new Error(`redirect:${to}`);
  }),
}));
vi.mock("@/lib/auth", () => ({ auth }));
vi.mock("next/navigation", () => ({ redirect, forbidden }));
vi.mock("@/components/landing/header", () => ({ Header: () => null }));
vi.mock("@/components/landing/footer", () => ({ Footer: () => null }));
vi.mock("@/components/admin/admin-nav", () => ({
  AdminRoleProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/admin/admin-shell", () => ({
  AdminShell: ({ children }: { children: React.ReactNode }) => <div data-testid="shell">{children}</div>,
}));

import AdminLayout from "@/app/admin/layout";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function renderLayout() {
  render(await AdminLayout({ children: <p>inside</p> }));
}

describe("the admin layout", () => {
  it("sends a signed-out visitor to sign in, and back to the console", async () => {
    auth.mockResolvedValue(null);
    await expect(renderLayout()).rejects.toThrow("redirect:/auth/signin?callbackUrl=%2Fadmin");
  });

  it("answers 403 (forbidden) to a signed-in user without the role, and renders nothing of the console", async () => {
    auth.mockResolvedValue({ user: { role: "user", name: "Ada", email: "ada@example.org" } });
    await expect(renderLayout()).rejects.toThrow("forbidden");
    expect(forbidden).toHaveBeenCalledOnce();
    expect(redirect).not.toHaveBeenCalled();
  });

  it.each(["admin", "staff"])("shows the console to %s", async (role) => {
    auth.mockResolvedValue({ user: { role, name: "Ada", email: "ada@example.org" } });
    await renderLayout();
    expect(screen.getByText("inside")).toBeTruthy();
  });
});
