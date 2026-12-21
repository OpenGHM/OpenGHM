import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  auth: vi.fn(),
  redirect: vi.fn((to: string) => {
    throw new Error(`redirect:${to}`);
  }),
}));
vi.mock("@/lib/auth", () => ({ auth: m.auth }));
vi.mock("next/navigation", () => ({ redirect: m.redirect }));
vi.mock("@/app/auth/signin/signin-form", () => ({ SignInForm: () => null }));
vi.mock("@/app/auth/register/register-form", () => ({ RegisterForm: () => null }));

import { redirectIfSignedIn } from "@/lib/signed-in-redirect";
import SignInPage from "@/app/auth/signin/page";
import RegisterPage from "@/app/auth/register/page";

beforeEach(() => vi.clearAllMocks());

describe("sign-in and register for someone already signed in", () => {
  it("sends them to the workspace, or to a same-origin callbackUrl", async () => {
    m.auth.mockResolvedValue({ user: { id: "u1" } });
    await expect(redirectIfSignedIn(undefined)).rejects.toThrow("redirect:/workspace");
    await expect(redirectIfSignedIn("/community")).rejects.toThrow("redirect:/community");
    await expect(redirectIfSignedIn("https://evil.example/")).rejects.toThrow("redirect:/workspace");
    await expect(redirectIfSignedIn("//evil.example/")).rejects.toThrow("redirect:/workspace");
  });

  it("leaves a signed-out visitor, and a session that cannot refresh, on the page", async () => {
    m.auth.mockResolvedValue(null);
    await expect(redirectIfSignedIn("/community")).resolves.toBeUndefined();
    m.auth.mockResolvedValue({ user: { id: "u1" }, error: "RefreshAccessTokenError" });
    await expect(redirectIfSignedIn(undefined)).resolves.toBeUndefined();
    expect(m.redirect).not.toHaveBeenCalled();
  });

  it("is applied by both pages", async () => {
    m.auth.mockResolvedValue({ user: { id: "u1" } });
    await expect(SignInPage({ searchParams: Promise.resolve({ callbackUrl: "/workspace/x" }) })).rejects.toThrow(
      "redirect:/workspace/x"
    );
    await expect(RegisterPage({ searchParams: Promise.resolve({}) })).rejects.toThrow("redirect:/workspace");
  });
});
