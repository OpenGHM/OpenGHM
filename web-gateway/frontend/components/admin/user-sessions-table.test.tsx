import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("@/components/admin/sign-out-dialog", () => ({
  SignOutDialog: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import { UserSessionsTable } from "@/components/admin/user-sessions-table";

afterEach(cleanup);

const session = (id: string) => ({
  id,
  user_agent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/120.0 Safari/537.36",
  created_at: "2026-12-15T00:00:00Z",
  last_used_at: "2026-12-15T00:00:00Z",
  current: false,
});

describe("the sessions card", () => {
  it("shows the new list when the page is refreshed with fewer sessions", () => {
    const view = render(<UserSessionsTable userId="u1" sessions={[session("a"), session("b"), session("c")]} />);
    expect(screen.getByText("Sessions (3)")).toBeTruthy();
    // Deactivating the account signs every device out; the refreshed page brings an empty list.
    view.rerender(<UserSessionsTable userId="u1" sessions={[]} />);
    expect(screen.getByText("Sessions (0)")).toBeTruthy();
    expect(screen.getByText("No active sessions.")).toBeTruthy();
  });
});
