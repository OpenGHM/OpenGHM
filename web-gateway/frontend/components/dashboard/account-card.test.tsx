import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const { toast, signOut, changePassword, updateMe, updateSession } = vi.hoisted(() => ({
  updateMe: vi.fn(),
  updateSession: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
  signOut: vi.fn(),
  changePassword: vi.fn(),
}));
vi.mock("sonner", () => ({ toast }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("next-auth/react", () => ({ signOut, useSession: () => ({ update: updateSession }) }));
vi.mock("@/lib/account/actions", () => ({ updateMe, changePassword }));
vi.mock("@/components/dashboard/sign-in-methods", () => ({ SignInMethods: () => null }));

import { AccountCard } from "@/components/dashboard/account-card";
import type { UserProfile } from "@/lib/account/types";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const profile: UserProfile = {
  id: "u1",
  email: "ada@purdue.edu",
  name: "Ada",
  role: "user",
  organization: null,
  email_verified: true,
  is_active: true,
  can_run_simulations: false,
  created_at: null,
  sso_provider: null,
  sso_email: null,
  has_password: true,
};

function openForm() {
  render(<AccountCard profile={profile} />);
  fireEvent.click(screen.getByRole("button", { name: "Change password" }));
}

describe("the change-password fields", () => {
  it("are one form, so Enter submits and a password manager sees the account", async () => {
    changePassword.mockResolvedValue({ ok: true });
    openForm();
    const form = screen.getByLabelText("Current password").closest("form");
    expect(form).not.toBeNull();
    expect(form!.querySelector('input[autocomplete="username"]')).not.toBeNull();
    fireEvent.change(screen.getByLabelText("Current password"), { target: { value: "old-password" } });
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "new-password-1" } });
    fireEvent.change(screen.getByLabelText("Confirm new password"), { target: { value: "new-password-1" } });
    fireEvent.submit(form!);
    await waitFor(() => expect(changePassword).toHaveBeenCalledWith("old-password", "new-password-1"));
  });

  it("refuse a mismatch without calling the backend", () => {
    openForm();
    fireEvent.change(screen.getByLabelText("Current password"), { target: { value: "old-password" } });
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "new-password-1" } });
    fireEvent.change(screen.getByLabelText("Confirm new password"), { target: { value: "other-password" } });
    fireEvent.submit(screen.getByLabelText("Current password").closest("form")!);
    expect(screen.getByText("Passwords do not match.")).toBeTruthy();
    expect(changePassword).not.toHaveBeenCalled();
  });

  it("sign the user out to the sign-in page with the changed-password notice", async () => {
    changePassword.mockResolvedValue({ ok: true });
    openForm();
    fireEvent.change(screen.getByLabelText("Current password"), { target: { value: "old-password" } });
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "new-password-1" } });
    fireEvent.change(screen.getByLabelText("Confirm new password"), { target: { value: "new-password-1" } });
    fireEvent.submit(screen.getByLabelText("Current password").closest("form")!);
    await waitFor(() => expect(signOut).toHaveBeenCalledWith({ callbackUrl: "/auth/signin?passwordChanged=1" }));
  });
});

describe("saving the profile", () => {
  it("hands the saved name to the session, so the header shows it without a reload", async () => {
    updateMe.mockResolvedValue({ ok: true });
    render(<AccountCard profile={profile} />);
    fireEvent.click(screen.getByRole("button", { name: /edit/i }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "  Ada Lovelace " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(updateSession).toHaveBeenCalledWith({ name: "Ada Lovelace" }));
  });

  it("does not touch the session when the save fails", async () => {
    updateMe.mockResolvedValue({ ok: false, message: "no" });
    render(<AccountCard profile={profile} />);
    fireEvent.click(screen.getByRole("button", { name: /edit/i }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Zed" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(updateSession).not.toHaveBeenCalled();
  });
});

describe("the profile edit form", () => {
  it("is cancelled by Escape, restoring what was there", () => {
    render(<AccountCard profile={profile} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit profile" }));
    const name = screen.getByLabelText("Name");
    fireEvent.change(name, { target: { value: "Grace" } });
    fireEvent.keyDown(name, { key: "Escape" });
    expect(screen.queryByLabelText("Name")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Edit profile" }));
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Ada");
  });

  it("puts the focus in the name field, so Escape works at once", () => {
    render(<AccountCard profile={profile} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit profile" }));
    expect(document.activeElement).toBe(screen.getByLabelText("Name"));
  });

  it("closes the password form with Escape, focus in its first field", () => {
    render(<AccountCard profile={{ ...profile, has_password: true }} />);
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));
    const current = screen.getByLabelText("Current password");
    expect(document.activeElement).toBe(current);
    fireEvent.change(current, { target: { value: "x" } });
    fireEvent.keyDown(current, { key: "Escape" });
    expect(screen.queryByLabelText("Current password")).toBeNull();
  });
});
