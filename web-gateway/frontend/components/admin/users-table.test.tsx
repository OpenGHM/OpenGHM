import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("@/components/admin/user-admin-controls", () => ({
  DeleteUserControl: () => null,
  EditProfileControl: () => null,
  RoleControl: () => null,
  StatusControl: () => null,
}));

import { UsersTable } from "@/components/admin/users-table";
import type { AdminUser } from "@/lib/admin/types";

afterEach(cleanup);

const user = (over: Partial<AdminUser> = {}): AdminUser =>
  ({
    id: "u1",
    name: "Ada Lovelace",
    email: "ada@example.org",
    organization: "Analytical Engines",
    role: "user",
    is_active: true,
    email_verified: true,
    can_run_simulations: true,
    created_at: "2026-10-01T00:00:00Z",
    ...over,
  }) as AdminUser;

describe("the Can run column", () => {
  it("says Allowed for a permitted, verified user", () => {
    render(<UsersTable users={[user()]} currentUserId="x" canManage />);
    expect(screen.getByText("Allowed")).toBeTruthy();
  });

  it("does not say Allowed for a permitted user whose email is unverified", () => {
    render(<UsersTable users={[user({ email_verified: false })]} currentUserId="x" canManage />);
    expect(screen.queryByText("Allowed")).toBeNull();
    expect(screen.getByText("Email not verified")).toBeTruthy();
  });

  it("keeps Awaiting approval for a user not yet permitted", () => {
    render(<UsersTable users={[user({ can_run_simulations: false, email_verified: false })]} currentUserId="x" canManage />);
    expect(screen.getByText("Awaiting approval")).toBeTruthy();
  });
});

describe("the columns below 2xl", () => {
  it("hides Organization and Joined between sm and 2xl, not Actions", () => {
    render(<UsersTable users={[user()]} currentUserId="x" canManage />);
    // at 1280 px the table scrolled sideways inside its card while either was shown
    expect(screen.getByRole("columnheader", { name: "Joined" }).className).toContain("sm:max-2xl:hidden");
    expect(screen.getByRole("columnheader", { name: "Organization" }).className).toContain("sm:max-2xl:hidden");
    expect(screen.getByRole("columnheader", { name: "Actions" }).className).not.toContain("hidden");
  });
});
