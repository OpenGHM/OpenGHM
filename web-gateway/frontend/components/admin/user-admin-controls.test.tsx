import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const { updateUser, deleteUser, toast, refresh, push } = vi.hoisted(() => ({
  updateUser: vi.fn(),
  deleteUser: vi.fn(),
  push: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
  refresh: vi.fn(),
}));
vi.mock("@/lib/admin/actions", () => ({ updateUser, deleteUser }));
vi.mock("sonner", () => ({ toast }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, push }) }));

import {
  DeleteUserControl,
  describeUserStorage,
  EditProfileControl,
  EmailVerifiedControl,
  RoleControl,
  RunPermissionControl,
  StatusControl,
  StorageLimitControl,
} from "@/components/admin/user-admin-controls";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const ada = { id: "u1", name: "Ada Lovelace", role: "user" as const, is_active: true };

function renderRole() {
  render(<RoleControl user={ada} disabled={false} ariaLabel="Role" />);
  const select = screen.getByLabelText("Role") as HTMLSelectElement;
  return select;
}

describe("the role dropdown", () => {
  it("names the roles in words and still sends the role itself", () => {
    const select = renderRole();
    const options = Array.from(select.options);
    expect(options.map((o) => o.textContent)).toEqual(["Admin", "Staff", "User", "Guest"]);
    expect(options.map((o) => o.value)).toEqual(["admin", "staff", "user", "guest"]);
  });
});

describe("changing a role", () => {
  it("applies nothing until it is confirmed, and names the old and the new role", async () => {
    const select = renderRole();
    fireEvent.change(select, { target: { value: "staff" } });
    expect(await screen.findByText("Change Ada Lovelace's role to staff?")).toBeTruthy();
    expect(screen.getByText(/changes from user to staff/)).toBeTruthy();
    expect(screen.getByText(/also see everyone's snapshot drafts and cancel them, but can't change accounts/)).toBeTruthy();
    expect(updateUser).not.toHaveBeenCalled();
  });

  it("calls the action on confirm, then refreshes", async () => {
    updateUser.mockResolvedValue({ ok: true });
    const select = renderRole();
    fireEvent.change(select, { target: { value: "admin" } });
    fireEvent.click(await screen.findByRole("button", { name: "Change role" }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(updateUser).toHaveBeenCalledWith("u1", { role: "admin" });
    expect(toast.success).toHaveBeenCalledWith("Ada Lovelace's role is now admin.");
    // Until the refreshed page brings the new role, the select keeps the choice.
    expect(select.value).toBe("admin");
  });

  it("does not bring a confirmed choice back when the role later changes back", async () => {
    updateUser.mockResolvedValue({ ok: true });
    const view = render(<RoleControl user={ada} disabled={false} ariaLabel="Role" />);
    const select = screen.getByLabelText("Role") as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "guest" } });
    fireEvent.click(await screen.findByRole("button", { name: "Change role" }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    view.rerender(<RoleControl user={{ ...ada, role: "guest" }} disabled={false} ariaLabel="Role" />);
    expect(select.value).toBe("guest");
    // Another administrator sets the role back to user.
    view.rerender(<RoleControl user={ada} disabled={false} ariaLabel="Role" />);
    expect(select.value).toBe("user");
  });

  it("puts the select back on the old role when the dialog is cancelled", async () => {
    const select = renderRole();
    fireEvent.change(select, { target: { value: "guest" } });
    expect(select.value).toBe("guest");
    fireEvent.click(await screen.findByRole("button", { name: "Keep current role" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(select.value).toBe("user");
    expect(updateUser).not.toHaveBeenCalled();
  });

  it("puts the select back when the dialog is dismissed with Escape", async () => {
    const select = renderRole();
    fireEvent.change(select, { target: { value: "guest" } });
    fireEvent.keyDown(await screen.findByRole("alertdialog"), { key: "Escape" });
    await waitFor(() => expect(select.value).toBe("user"));
  });

  it("stays open while pending", async () => {
    let answer: (value: unknown) => void = () => {};
    updateUser.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const select = renderRole();
    fireEvent.change(select, { target: { value: "staff" } });
    fireEvent.click(await screen.findByRole("button", { name: "Change role" }));
    await screen.findByRole("button", { name: "Changing…" });
    expect((screen.getByRole("button", { name: "Keep current role" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    answer({ ok: true });
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it("shows the backend's reason inline and in a toast, and stays open", async () => {
    updateUser.mockResolvedValue({ ok: false, message: "Cannot remove the last active admin." });
    const select = renderRole();
    fireEvent.change(select, { target: { value: "staff" } });
    fireEvent.click(await screen.findByRole("button", { name: "Change role" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Cannot remove the last active admin.");
    expect(toast.error).toHaveBeenCalledWith("Cannot remove the last active admin.");
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe("deactivating and reactivating", () => {
  it("says what deactivating does, and applies nothing until confirmed", async () => {
    render(<StatusControl user={ada} disabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Active" }));
    expect(await screen.findByText("Deactivate Ada Lovelace?")).toBeTruthy();
    expect(
      screen.getByText("They are signed out of every device and can't sign in until the account is reactivated.")
    ).toBeTruthy();
    expect(updateUser).not.toHaveBeenCalled();
  });

  it("deactivates on confirm", async () => {
    updateUser.mockResolvedValue({ ok: true });
    render(<StatusControl user={ada} disabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Active" }));
    fireEvent.click(await screen.findByRole("button", { name: "Deactivate account" }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(updateUser).toHaveBeenCalledWith("u1", { is_active: false });
    expect(toast.success).toHaveBeenCalledWith("Ada Lovelace deactivated.");
  });

  it("says reactivating lets them sign in again", async () => {
    updateUser.mockResolvedValue({ ok: true });
    render(<StatusControl user={{ ...ada, is_active: false }} disabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Deactivated" }));
    expect(await screen.findByText("Reactivate Ada Lovelace?")).toBeTruthy();
    expect(screen.getByText(/They can sign in again/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reactivate account" }));
    await waitFor(() => expect(updateUser).toHaveBeenCalledWith("u1", { is_active: true }));
  });

  it("keeps the account as it was on cancel", async () => {
    render(<StatusControl user={ada} disabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Active" }));
    fireEvent.click(await screen.findByRole("button", { name: "Keep active" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(updateUser).not.toHaveBeenCalled();
  });

  it("stays open while pending, and shows a failure inline and as a toast", async () => {
    let answer: (value: unknown) => void = () => {};
    updateUser.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    render(<StatusControl user={ada} disabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Active" }));
    fireEvent.click(await screen.findByRole("button", { name: "Deactivate account" }));
    await screen.findByRole("button", { name: "Deactivating…" });
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
    expect(screen.getByRole("alertdialog")).toBeTruthy();

    answer({ ok: false });
    expect((await screen.findByRole("alert")).textContent).toMatch(/Couldn't change the account/);
    expect(toast.error).toHaveBeenCalled();
    expect(screen.getByRole("alertdialog")).toBeTruthy();
  });

  it("is disabled where the caller says so", () => {
    render(<StatusControl user={ada} disabled />);
    expect((screen.getByRole("button", { name: "Active" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("the run-permission switch", () => {
  function renderSwitch(checked: boolean, disabled = false) {
    render(
      <>
        <span id="run-label">Can run simulations</span>
        <RunPermissionControl user={ada} checked={checked} disabled={disabled} labelledBy="run-label" />
      </>
    );
    return screen.getByRole("switch", { name: "Can run simulations" }) as HTMLButtonElement;
  }

  it("says what granting does, and applies nothing until confirmed", async () => {
    const sw = renderSwitch(false);
    fireEvent.click(sw);
    expect(await screen.findByText("Let Ada Lovelace run simulations?")).toBeTruthy();
    expect(screen.getByText(/each one they run spends the shared compute allocation/)).toBeTruthy();
    expect(updateUser).not.toHaveBeenCalled();
    expect(sw.getAttribute("aria-checked")).toBe("false");
  });

  it("grants on confirm, then refreshes", async () => {
    updateUser.mockResolvedValue({ ok: true });
    const sw = renderSwitch(false);
    fireEvent.click(sw);
    fireEvent.click(await screen.findByRole("button", { name: "Allow running" }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(updateUser).toHaveBeenCalledWith("u1", { can_run_simulations: true });
    expect(toast.success).toHaveBeenCalledWith("Ada Lovelace can now run simulations.");
    // Until the refreshed page brings the new value, the switch keeps it.
    expect(sw.getAttribute("aria-checked")).toBe("true");
  });

  it("does not bring a spent grant back when the permission later reads off again (a role change to guest)", async () => {
    updateUser.mockResolvedValue({ ok: true });
    const view = render(
      <>
        <span id="run-label">Can run simulations</span>
        <RunPermissionControl user={ada} checked={false} disabled={false} labelledBy="run-label" />
      </>
    );
    fireEvent.click(screen.getByRole("switch", { name: "Can run simulations" }));
    fireEvent.click(await screen.findByRole("button", { name: "Allow running" }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    // The refreshed page brings the grant ...
    view.rerender(
      <>
        <span id="run-label">Can run simulations</span>
        <RunPermissionControl user={ada} checked={true} disabled={false} labelledBy="run-label" />
      </>
    );
    // ... and a later refresh reads the user as unable to run again (now a guest).
    view.rerender(
      <>
        <span id="run-label">Can run simulations</span>
        <RunPermissionControl user={ada} checked={false} disabled={true} labelledBy="run-label" />
      </>
    );
    expect(screen.getByRole("switch", { name: "Can run simulations" }).getAttribute("aria-checked")).toBe("false");
  });

  it("says what revoking does to jobs already submitted", async () => {
    const sw = renderSwitch(true);
    fireEvent.click(sw);
    expect(await screen.findByText("Stop Ada Lovelace from running simulations?")).toBeTruthy();
    expect(screen.getByText(/can't run new simulations/)).toBeTruthy();
    expect(screen.getByText(/Simulations already submitted keep running\./)).toBeTruthy();
    expect(updateUser).not.toHaveBeenCalled();
  });

  it("revokes on confirm", async () => {
    updateUser.mockResolvedValue({ ok: true });
    const sw = renderSwitch(true);
    fireEvent.click(sw);
    fireEvent.click(await screen.findByRole("button", { name: "Stop running" }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(updateUser).toHaveBeenCalledWith("u1", { can_run_simulations: false });
    expect(toast.success).toHaveBeenCalledWith("Ada Lovelace can no longer run simulations.");
    expect(sw.getAttribute("aria-checked")).toBe("false");
  });

  it("leaves the switch where it was on cancel", async () => {
    const sw = renderSwitch(true);
    fireEvent.click(sw);
    fireEvent.click(await screen.findByRole("button", { name: "Keep allowed" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(sw.getAttribute("aria-checked")).toBe("true");
    expect(updateUser).not.toHaveBeenCalled();
  });

  it("stays open while pending, and shows a failure inline and as a toast", async () => {
    let answer: (value: unknown) => void = () => {};
    updateUser.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const sw = renderSwitch(false);
    fireEvent.click(sw);
    fireEvent.click(await screen.findByRole("button", { name: "Allow running" }));
    await screen.findByRole("button", { name: "Allowing…" });
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
    expect(screen.getByRole("alertdialog")).toBeTruthy();

    answer({ ok: false, message: "User not found" });
    expect((await screen.findByRole("alert")).textContent).toBe("User not found");
    expect(toast.error).toHaveBeenCalledWith("User not found");
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    expect(sw.getAttribute("aria-checked")).toBe("false");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("is disabled where the caller says so", () => {
    expect(renderSwitch(true, true).disabled).toBe(true);
  });
});

describe("marking an email verified", () => {
  const alice = { id: "u2", name: "Alice", email: "alice@example.org" };

  it("says what it does, and applies nothing until confirmed", async () => {
    render(<EmailVerifiedControl user={alice} />);
    fireEvent.click(screen.getByRole("button", { name: "Mark verified" }));
    expect(await screen.findByText("Mark Alice's email as verified?")).toBeTruthy();
    expect(screen.getByText(/only if you know alice@example.org belongs to them/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Leave unverified" }));
    expect(updateUser).not.toHaveBeenCalled();
  });

  it("marks it on confirm, then refreshes", async () => {
    updateUser.mockResolvedValue({ ok: true });
    render(<EmailVerifiedControl user={alice} />);
    fireEvent.click(screen.getByRole("button", { name: "Mark verified" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Mark verified" }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(updateUser).toHaveBeenCalledWith("u2", { email_verified: true });
    expect(toast.success).toHaveBeenCalledWith("Alice's email is now verified.");
  });
});

describe("editing a profile", () => {
  const user = {
    id: "u1",
    name: "Ada Lovelace",
    email: "ada@example.org",
    organization: "Analytical Engines",
  };

  it("sends only what changed and refreshes", async () => {
    updateUser.mockResolvedValue({ ok: true });
    render(<EditProfileControl user={user} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit Ada Lovelace's profile" }));
    const save = screen.getByRole("button", { name: "Save changes" });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Ada King" } });
    fireEvent.click(save);
    await waitFor(() => expect(updateUser).toHaveBeenCalledWith("u1", { name: "Ada King" }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it("sends a changed email address", async () => {
    updateUser.mockResolvedValue({ ok: true });
    render(<EditProfileControl user={user} iconOnly />);
    fireEvent.click(screen.getByRole("button", { name: "Edit Ada Lovelace's profile" }));
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "Ada@New.org" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(updateUser).toHaveBeenCalledWith("u1", { email: "Ada@New.org" }));
  });

  it("keeps the dialog open and shows the reason when the backend refuses", async () => {
    updateUser.mockResolvedValue({ ok: false, message: "The name cannot be empty." });
    render(<EditProfileControl user={user} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit Ada Lovelace's profile" }));
    fireEvent.change(screen.getByLabelText("Organization"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "The name cannot be empty.");
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe("deleting an account", () => {
  const user = { id: "u1", name: "Ada Lovelace", email: "ada@example.org" };

  it("asks first, deletes on confirm and goes back to the list", async () => {
    deleteUser.mockResolvedValue({ ok: true });
    render(<DeleteUserControl user={user} disabled={false} redirectTo="/admin/users" />);
    fireEvent.click(screen.getByRole("button", { name: "Delete Ada Lovelace's account" }));
    expect(deleteUser).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete account" }));
    await waitFor(() => expect(deleteUser).toHaveBeenCalledWith("u1"));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/admin/users"));
  });

  it("shows the backend's reason and stays open when it is refused", async () => {
    deleteUser.mockResolvedValue({ ok: false, message: "Cannot delete the last active admin." });
    render(<DeleteUserControl user={user} disabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Delete Ada Lovelace's account" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete account" }));
    expect(await within(screen.getByRole("alertdialog")).findByText("Cannot delete the last active admin.")).toBeTruthy();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("is disabled for your own account", () => {
    render(<DeleteUserControl user={user} disabled />);
    expect((screen.getByRole("button", { name: "Delete Ada Lovelace's account" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("the run storage limit", () => {
  const user = { id: "u1", name: "Ada Lovelace", storage_quota_bytes: null, storage_quota_files: null };

  it("sends decimal bytes and the file count", async () => {
    updateUser.mockResolvedValue({ ok: true });
    render(<StorageLimitControl user={user} disabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit Ada Lovelace's run storage limit" }));
    fireEvent.change(await screen.findByLabelText("Storage limit (GB)"), { target: { value: "2500" } });
    fireEvent.change(screen.getByLabelText("File limit"), { target: { value: "50000" } });
    fireEvent.click(screen.getByRole("button", { name: "Save limit" }));
    await waitFor(() => expect(updateUser).toHaveBeenCalledWith("u1", { storage_quota_bytes: 2.5e12, storage_quota_files: 50000 }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it("sends null for an empty field, the default", async () => {
    updateUser.mockResolvedValue({ ok: true });
    render(<StorageLimitControl user={{ ...user, storage_quota_bytes: 3e12 }} disabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: /run storage limit/ }));
    const gb = (await screen.findByLabelText("Storage limit (GB)")) as HTMLInputElement;
    expect(gb.value).toBe("3000");
    fireEvent.change(gb, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save limit" }));
    await waitFor(() => expect(updateUser).toHaveBeenCalledWith("u1", { storage_quota_bytes: null, storage_quota_files: null }));
  });

  it("goes back to the default for both with one button", async () => {
    updateUser.mockResolvedValue({ ok: true });
    render(<StorageLimitControl user={{ ...user, storage_quota_bytes: 3e12, storage_quota_files: 9 }} disabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: /run storage limit/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Use the default" }));
    await waitFor(() => expect(updateUser).toHaveBeenCalledWith("u1", { storage_quota_bytes: null, storage_quota_files: null }));
  });

  it("refuses text that is not a number, and is off for your own account", async () => {
    render(<StorageLimitControl user={user} disabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: /run storage limit/ }));
    fireEvent.change(await screen.findByLabelText("Storage limit (GB)"), { target: { value: "lots" } });
    expect(screen.getByText(/Use whole numbers/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Save limit" }) as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    render(<StorageLimitControl user={user} disabled />);
    expect((screen.getByRole("button", { name: /run storage limit/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("clears the last error once a field is edited", async () => {
    updateUser.mockResolvedValue({ ok: false, message: "The limit was refused." });
    render(<StorageLimitControl user={user} disabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: /run storage limit/ }));
    fireEvent.change(await screen.findByLabelText("Storage limit (GB)"), { target: { value: "5" } });
    fireEvent.click(screen.getByRole("button", { name: "Save limit" }));
    expect(await screen.findByText("The limit was refused.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("File limit"), { target: { value: "7" } });
    expect(screen.queryByText("The limit was refused.")).toBeNull();
  });

  it("words the usage against the limit in force", () => {
    expect(describeUserStorage({ used_bytes: 312e9, used_files: 1100, quota_bytes: 1e12, quota_files: 10000, exempt: false })).toBe(
      "312 GB of 1 TB used (1,100 of 10,000 files)"
    );
  });
});
