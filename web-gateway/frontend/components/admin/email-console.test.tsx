import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { EmailUsageResponse } from "@/lib/admin/types";

const { fetchEmailUsage, fetchEmailSenders, fetchEmailHistory, fetchEmailHistoryDetail, sendAdminEmail, deleteEmailAttachment, toast } =
  vi.hoisted(() => ({
    deleteEmailAttachment: vi.fn(),
    fetchEmailUsage: vi.fn(),
    fetchEmailSenders: vi.fn(),
    fetchEmailHistory: vi.fn(),
    fetchEmailHistoryDetail: vi.fn(),
    sendAdminEmail: vi.fn(),
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
  }));
vi.mock("@/lib/admin/actions", () => ({
  fetchEmailUsage,
  fetchEmailSenders,
  fetchEmailHistory,
  fetchEmailHistoryDetail,
  sendAdminEmail,
  deleteEmailAttachment,
}));
// jsdom cannot type into Tiptap; the editor has its own tests (email-editor.test.tsx). Here a plain
// textarea stands in for it, with buttons that report what the real one reports.
vi.mock("@/components/admin/email-editor", async () => {
  const React = await import("react");
  const EMPTY = { html: "", empty: true, uploading: false, attachmentIds: [], attachmentCount: 0, orphanIds: [] };
  return {
    EMPTY_MESSAGE: EMPTY,
    EmailMessage: ({ onChange, labelledBy }: { onChange: (v: unknown) => void; labelledBy?: string }) => {
      const [text, setText] = React.useState("");
      const [extra, setExtra] = React.useState({ attachmentIds: [] as string[], orphanIds: [] as string[], uploading: false });
      React.useEffect(() => {
        onChange({
          html: text.trim() ? `<p>${text}</p>` : "",
          empty: text.trim() === "",
          uploading: extra.uploading,
          attachmentIds: extra.attachmentIds,
          attachmentCount: extra.attachmentIds.length,
          orphanIds: extra.orphanIds,
        });
      }, [text, extra, onChange]);
      return (
        <div>
          <textarea aria-labelledby={labelledBy} value={text} onChange={(e) => setText(e.target.value)} />
          <button type="button" onClick={() => setExtra((e) => ({ ...e, attachmentIds: ["a1", "a2"] }))}>
            stub: two files
          </button>
          <button type="button" onClick={() => setExtra((e) => ({ ...e, uploading: !e.uploading }))}>
            stub: toggle upload
          </button>
          <button type="button" onClick={() => setExtra((e) => ({ ...e, orphanIds: ["gone"] }))}>
            stub: removed picture
          </button>
        </div>
      );
    },
  };
});
vi.mock("sonner", () => ({ toast }));

import { EmailConsole } from "@/components/admin/email-console";
import { parseRecipients } from "@/lib/admin/email-form";

const SENDERS = ["admin@openghm.org", "info@openghm.org", "dev@openghm.org", "workshop@openghm.org"];

beforeEach(() => {
  fetchEmailSenders.mockResolvedValue({ ok: true, data: { senders: SENDERS, default: SENDERS[0] } });
  fetchEmailHistory.mockResolvedValue({ ok: true, data: { items: [], has_more: false, refresh_error: null } });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function usage(daily = { used: 10, limit: 100 as number | null }, monthly = { used: 100, limit: 3000 }): EmailUsageResponse {
  const win = (w: { used: number; limit: number | null }, resets_at: string) => ({
    used: w.used,
    limit: w.limit,
    remaining: w.limit === null ? null : Math.max(w.limit - w.used, 0),
    sent: w.used - 2,
    received: 2,
    resets_at,
  });
  return {
    daily: win(daily, "2026-12-20T00:00:00Z"),
    monthly: win(monthly, "2027-01-01T00:00:00Z"),
    checked_at: "2026-12-19T12:00:00Z",
  };
}

const refused = (status: number, code: string, message = "Request failed") => ({
  ok: false as const,
  reason: "error" as const,
  status,
  code,
  message,
});

async function renderReady(data = usage()) {
  fetchEmailUsage.mockResolvedValue({ ok: true, data });
  render(<EmailConsole />);
  await screen.findByText("This month");
  await waitFor(() => expect((screen.getByLabelText("From") as HTMLSelectElement).value).toBe(SENDERS[0]));
}

function fill(to: string, subject = "Maintenance", body = "Down on Saturday.") {
  fireEvent.change(screen.getByLabelText("To"), { target: { value: to } });
  fireEvent.change(screen.getByLabelText("Subject"), { target: { value: subject } });
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: body } });
}

describe("parseRecipients", () => {
  it("splits on commas, semicolons and whitespace, drops repeats in any case, and sorts out bad ones", () => {
    expect(parseRecipients("ada@example.org, Bo@Example.org;\nada@EXAMPLE.org  nope  c@x")).toEqual({
      valid: ["ada@example.org", "Bo@Example.org"],
      invalid: ["nope", "c@x"],
    });
  });
});

describe("the quota", () => {
  it("shows today's and this month's use, what is left, and when each resets", async () => {
    await renderReady();
    expect(screen.getByRole("progressbar", { name: "Today used" }).getAttribute("aria-valuetext")).toBe(
      "10 of 100 used · 90 left, 10%"
    );
    expect(screen.getByRole("progressbar", { name: "This month used" }).getAttribute("aria-valuetext")).toContain(
      "2,900 left"
    );
    expect(screen.getAllByText(/resets/)).toHaveLength(2);
  });

  it("says there is no limit on a plan without a daily cap", async () => {
    await renderReady(usage({ used: 500, limit: null }));
    expect(screen.getByText("500 used · no limit")).toBeTruthy();
    expect(screen.queryByRole("progressbar", { name: "Today used" })).toBeNull();
  });

  it("says why when Resend will not report it, and still lets a message be written", async () => {
    fetchEmailUsage.mockResolvedValue(refused(502, "email_usage_failed", "This API key is restricted to only send emails"));
    render(<EmailConsole />);
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("Resend wouldn't report the quota.")).toBeTruthy();
    expect(alert.textContent).toContain("restricted to only send emails");
    fill("ada@example.org");
    expect((screen.getByRole("button", { name: /Send…/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("says when there is no key", async () => {
    fetchEmailUsage.mockResolvedValue(refused(503, "email_not_configured"));
    render(<EmailConsole />);
    expect(await screen.findByText("Email isn't configured for this gateway.")).toBeTruthy();
  });

  it("reads the quota again on Refresh", async () => {
    await renderReady();
    fireEvent.click(screen.getByRole("button", { name: "Refresh the quota" }));
    await waitFor(() => expect(fetchEmailUsage).toHaveBeenCalledTimes(2));
  });
});

describe("the form", () => {
  it("cannot send until there is an address, a subject and a message", async () => {
    await renderReady();
    const send = screen.getByRole("button", { name: /Send…/ }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fill("ada@example.org");
    expect(send.disabled).toBe(false);
    fireEvent.change(screen.getByLabelText("Subject"), { target: { value: "  " } });
    expect(send.disabled).toBe(true);
  });

  it("names an address that is not one and blocks the send", async () => {
    await renderReady();
    fill("ada@example.org, nope");
    expect(screen.getByText("Not an email address: nope.")).toBeTruthy();
    expect((screen.getByRole("button", { name: /Send…/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("blocks a list longer than what the quota has left", async () => {
    await renderReady(usage({ used: 98, limit: 100 }));
    fill("a@x.org, b@x.org, c@x.org");
    expect(screen.getByText("3 addresses, but only 2 left in the quota.")).toBeTruthy();
    expect((screen.getByRole("button", { name: /Send…/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("blocks more than fifty addresses", async () => {
    await renderReady();
    fill(Array.from({ length: 51 }, (_, i) => `u${i}@x.org`).join(" "));
    expect(screen.getByText("At most 50 addresses at a time.")).toBeTruthy();
  });
});

describe("sending", () => {
  it("asks first, sends to the parsed list, then clears the form and reads the quota again", async () => {
    sendAdminEmail.mockResolvedValue({ ok: true, data: { sent: 2, recipients: [], ids: [] } });
    await renderReady();
    fill("ada@example.org, bo@example.org");
    fireEvent.click(screen.getByRole("button", { name: /Send…/ }));

    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("Send to 2 addresses?")).toBeTruthy();
    expect(dialog.textContent).toContain("uses 2 of the email quota");
    expect(dialog.textContent).toContain("ada@example.org, bo@example.org");
    expect(sendAdminEmail).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(sendAdminEmail).toHaveBeenCalledWith({
        to: ["ada@example.org", "bo@example.org"],
        sender: "admin@openghm.org",
        subject: "Maintenance",
        html: "<p>Down on Saturday.</p>",
        attachments: [],
      })
    );
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Email sent."));
    await waitFor(() => expect(fetchEmailUsage).toHaveBeenCalledTimes(2));
    expect((screen.getByLabelText("To") as HTMLTextAreaElement).value).toBe("");
    expect(screen.getByRole("status").textContent).toBe("Sent 2 emails.");
  });

  it("shows the new count at once and keeps reading until Resend has caught up", async () => {
    sendAdminEmail.mockResolvedValue({ ok: true, data: { sent: 2, recipients: [], ids: [] } });
    await renderReady();
    // Resend still says 10 on the first read after the send, then 12.
    fetchEmailUsage
      .mockResolvedValueOnce({ ok: true, data: usage() })
      .mockResolvedValue({ ok: true, data: usage({ used: 12, limit: 100 }, { used: 102, limit: 3000 }) });
    fill("ada@example.org, bo@example.org");
    fireEvent.click(screen.getByRole("button", { name: /Send…/ }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Send" }));

    // The stale read never puts the old number back.
    await waitFor(() => expect(fetchEmailUsage).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("progressbar", { name: "Today used" }).getAttribute("aria-valuetext")).toContain("88 left");
    // The next read is the caught-up one.
    await waitFor(() => expect(fetchEmailUsage).toHaveBeenCalledTimes(3), { timeout: 6000 });
    await waitFor(() =>
      expect(screen.getByRole("progressbar", { name: "This month used" }).getAttribute("aria-valuetext")).toContain("2,898 left")
    );
  }, 15000);

  it("sends the files that go along, and says how many in the confirmation", async () => {
    sendAdminEmail.mockResolvedValue({ ok: true, data: { sent: 1, recipients: [], ids: [], failed: [] } });
    await renderReady();
    fill("ada@example.org");
    fireEvent.click(screen.getByRole("button", { name: "stub: two files" }));
    fireEvent.click(screen.getByRole("button", { name: /Send…/ }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("with 2 files (images in the text included) in each email");
    fireEvent.click(within(dialog).getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(sendAdminEmail).toHaveBeenCalledWith(expect.objectContaining({ attachments: ["a1", "a2"] }))
    );
  });

  it("cannot send while a file is still going up", async () => {
    await renderReady();
    fill("ada@example.org");
    const send = screen.getByRole("button", { name: /Send…/ }) as HTMLButtonElement;
    expect(send.disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "stub: toggle upload" }));
    expect(send.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "stub: toggle upload" }));
    expect(send.disabled).toBe(false);
  });

  it("cannot send an empty message", async () => {
    await renderReady();
    fill("ada@example.org", "Maintenance", "   ");
    expect((screen.getByRole("button", { name: /Send…/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("drops the pictures taken out of the text once the message is out", async () => {
    sendAdminEmail.mockResolvedValue({ ok: true, data: { sent: 1, recipients: [], ids: [], failed: [] } });
    await renderReady();
    fill("ada@example.org");
    fireEvent.click(screen.getByRole("button", { name: "stub: removed picture" }));
    fireEvent.click(screen.getByRole("button", { name: /Send…/ }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Send" }));
    await waitFor(() => expect(deleteEmailAttachment).toHaveBeenCalledWith("gone"));
  });

  it("starts a fresh message after a send: the text, the files and the subject are cleared", async () => {
    sendAdminEmail.mockResolvedValue({ ok: true, data: { sent: 1, recipients: [], ids: [], failed: [] } });
    await renderReady();
    fill("ada@example.org");
    fireEvent.click(screen.getByRole("button", { name: "stub: two files" }));
    fireEvent.click(screen.getByRole("button", { name: /Send…/ }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Send" }));
    await waitFor(() => expect((screen.getByLabelText("Message") as HTMLTextAreaElement).value).toBe(""));
    expect((screen.getByLabelText("Subject") as HTMLInputElement).value).toBe("");
    expect((screen.getByRole("button", { name: /Send…/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("on a partial send names who was missed, puts them back in To, and keeps the message for the retry", async () => {
    sendAdminEmail.mockResolvedValue({
      ok: true,
      data: {
        sent: 1,
        recipients: ["ada@example.org"],
        ids: ["r1"],
        failed: [{ address: "bo@example.org", message: "Resend said no" }],
      },
    });
    await renderReady();
    fill("ada@example.org, bo@example.org");
    fireEvent.click(screen.getByRole("button", { name: /Send…/ }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Send" }));
    const alert = await screen.findByText("1 address did not get the message.");
    expect(alert.closest("[role=alert]")?.textContent).toContain("bo@example.org: Resend said no");
    expect((screen.getByLabelText("To") as HTMLTextAreaElement).value).toBe("bo@example.org");
    expect((screen.getByLabelText("Message") as HTMLTextAreaElement).value).toBe("Down on Saturday.");
    expect((screen.getByLabelText("Subject") as HTMLInputElement).value).toBe("Maintenance");
    expect((screen.getByRole("button", { name: /Send…/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("keeps the form and says why when the backend refuses", async () => {
    sendAdminEmail.mockResolvedValue(
      refused(409, "daily_quota_exceeded", "This would send 2 emails, and 1 of the daily quota of 100 is left.")
    );
    await renderReady();
    fill("ada@example.org, bo@example.org");
    fireEvent.click(screen.getByRole("button", { name: /Send…/ }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Send" }));
    await within(dialog).findByText(/1 of the daily quota of 100 is left/);
    expect((screen.getByLabelText("To") as HTMLTextAreaElement).value).toBe("ada@example.org, bo@example.org");
    expect(toast.success).not.toHaveBeenCalled();
  });
});

describe("the sender", () => {
  it("offers the four addresses, the first chosen", async () => {
    await renderReady();
    const select = screen.getByLabelText("From") as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.value)).toEqual(SENDERS);
    expect(select.value).toBe("admin@openghm.org");
  });

  it("sends from the address chosen and names it in the confirmation", async () => {
    sendAdminEmail.mockResolvedValue({
      ok: true,
      data: { sent: 1, sender: "workshop@openghm.org", recipients: [], ids: [], history_id: "h1" },
    });
    await renderReady();
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "workshop@openghm.org" } });
    fill("ada@example.org");
    fireEvent.click(screen.getByRole("button", { name: /Send…/ }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("from workshop@openghm.org");
    fireEvent.click(within(dialog).getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(sendAdminEmail).toHaveBeenCalledWith(expect.objectContaining({ sender: "workshop@openghm.org" }))
    );
  });

  it("cannot send while the list of senders is not loaded", async () => {
    fetchEmailSenders.mockResolvedValue({ ok: false, reason: "error", status: 502, message: "backend down" });
    fetchEmailUsage.mockResolvedValue({ ok: true, data: usage() });
    render(<EmailConsole />);
    await screen.findByText("This month");
    await screen.findByText("backend down");
    fill("ada@example.org");
    expect((screen.getByRole("button", { name: /Send…/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});

const ITEM = {
  id: "h1",
  sent_at: "2026-12-19T12:00:00Z",
  sender: "info@openghm.org",
  subject: "Maintenance on Saturday",
  actor_id: "u1",
  actor_name: "Ada Lovelace",
  actor_email: "ada@purdue.edu",
  recipient_count: 2,
  status_counts: { delivered: 1, bounced: 1 },
  status_checked_at: "2026-12-19T12:05:00Z",
  attachment_count: 0,
};

const DETAIL = {
  ...ITEM,
  body: "Down on Saturday.\n\nSorry.",
  html: null,
  attachments: [],
  recipients: [
    { address: "ada@example.org", resend_id: "r1", last_event: "delivered" },
    { address: "bo@example.org", resend_id: "r2", last_event: "bounced" },
  ],
};

describe("the history", () => {
  it("says so when nothing has been sent", async () => {
    await renderReady();
    expect(await screen.findByText("Nothing sent yet.")).toBeTruthy();
  });

  it("lists sent messages with their sender, count and delivery, reading stored first and then asking Resend", async () => {
    fetchEmailHistory.mockResolvedValue({ ok: true, data: { items: [ITEM], has_more: false, refresh_error: null } });
    await renderReady();
    const row = (await screen.findByRole("button", { name: "Maintenance on Saturday" })).closest("tr") as HTMLElement;
    expect(within(row).getByText("info@openghm.org")).toBeTruthy();
    expect(within(row).getByText("2 addresses")).toBeTruthy();
    expect(within(row).getByText("Delivered").textContent).toBe("Delivered1");
    expect(within(row).getByText("Bounced").textContent).toBe("Bounced1");
    await waitFor(() => expect(fetchEmailHistory).toHaveBeenCalledWith({ refresh: true }));
    expect(fetchEmailHistory.mock.calls[0]).toEqual([]);
  });

  it("opens the message, its text and each address's delivery, on click", async () => {
    fetchEmailHistory.mockResolvedValue({ ok: true, data: { items: [ITEM], has_more: false, refresh_error: null } });
    fetchEmailHistoryDetail.mockResolvedValue({ ok: true, data: DETAIL });
    await renderReady();
    fireEvent.click(await screen.findByRole("button", { name: "Maintenance on Saturday" }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText(/Down on Saturday\./)).toBeTruthy();
    const recipients = within(dialog).getByRole("region", { name: "Recipients" });
    expect(within(recipients).getByText("ada@example.org").parentElement?.textContent).toContain("Delivered");
    expect(within(recipients).getByText("bo@example.org").parentElement?.textContent).toContain("Bounced");
    expect(fetchEmailHistoryDetail).toHaveBeenCalledWith("h1", false);
    await waitFor(() => expect(fetchEmailHistoryDetail).toHaveBeenCalledWith("h1", true));
  });

  it("says which account sent the message, falling back to its email or id", async () => {
    fetchEmailHistory.mockResolvedValue({ ok: true, data: { items: [ITEM], has_more: false, refresh_error: null } });
    fetchEmailHistoryDetail.mockResolvedValue({ ok: true, data: DETAIL });
    await renderReady();
    fireEvent.click(await screen.findByRole("button", { name: "Maintenance on Saturday" }));
    const dialog = await screen.findByRole("dialog");
    const sentBy = (await within(dialog).findByText("Sent by")).nextElementSibling as HTMLElement;
    expect(sentBy.textContent).toBe("Ada Lovelace · ada@purdue.edu");
    cleanup();

    fetchEmailHistoryDetail.mockResolvedValue({
      ok: true,
      data: { ...DETAIL, actor_name: null, actor_email: null },
    });
    await renderReady();
    fireEvent.click(await screen.findByRole("button", { name: "Maintenance on Saturday" }));
    const again = await screen.findByRole("dialog");
    expect(((await within(again).findByText("Sent by")).nextElementSibling as HTMLElement).textContent).toBe("u1");
  });

  it("marks a message with files by a paperclip and how many", async () => {
    fetchEmailHistory.mockResolvedValue({
      ok: true,
      data: { items: [{ ...ITEM, attachment_count: 3 }], has_more: false, refresh_error: null },
    });
    await renderReady();
    const row = (await screen.findByRole("button", { name: "Maintenance on Saturday" })).closest("tr") as HTMLElement;
    expect(within(row).getByText("3 attachments")).toBeTruthy();
  });

  it("shows a rich message in a frame that can do nothing, with its pictures read in as data, and lists its files", async () => {
    const PIC = "0123456789abcdef01234567";
    const DOC = "0123456789abcdef01234568";
    // jsdom's FileReader reads jsdom's own Blob, so the answer is built by hand.
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, blob: async () => new Blob(["PNG"], { type: "image/png" }) });
    vi.stubGlobal("fetch", fetchMock);
    fetchEmailHistory.mockResolvedValue({
      ok: true,
      data: { items: [{ ...ITEM, attachment_count: 2 }], has_more: false, refresh_error: null },
    });
    fetchEmailHistoryDetail.mockResolvedValue({
      ok: true,
      data: {
        ...DETAIL,
        attachment_count: 2,
        html: `<p>See <b>this</b></p><img src="cid:${PIC}" alt="shot">`,
        attachments: [
          { id: PIC, filename: "shot.png", size: 2048, content_type: "image/png", inline: true },
          { id: DOC, filename: "report.pdf", size: 3 * 1024 * 1024, content_type: "application/pdf", inline: false },
        ],
      },
    });
    await renderReady();
    fireEvent.click(await screen.findByRole("button", { name: "Maintenance on Saturday" }));
    const dialog = await screen.findByRole("dialog");
    const frame = (await within(dialog).findByTitle("The message as it was sent")) as HTMLIFrameElement;
    // Fully sandboxed: the attribute is there and empty, so no allow-* flag lifts any part of it.
    expect(frame.getAttribute("sandbox")).toBe("");
    expect(frame.getAttribute("srcdoc")).toContain("<b>this</b>");
    expect(frame.getAttribute("srcdoc")).toContain("img-src data:");
    await waitFor(() => expect(frame.getAttribute("srcdoc")).toContain('src="data:image/png;base64,'));
    expect(frame.getAttribute("srcdoc")).not.toContain("cid:");
    expect(fetchMock).toHaveBeenCalledWith(`/api/admin/email/attachments/${PIC}`, { cache: "no-store" });
    // The plain text is the fallback only.
    expect(within(dialog).queryByText(/Down on Saturday\./)).toBeNull();

    const files = within(dialog).getByRole("region", { name: "Attachments" });
    expect(within(files).getByText(/shot\.png/).textContent).toContain("in the text");
    expect(within(files).getByText(/report\.pdf/).textContent).toContain("3.0 MB");
    const link = within(files).getByRole("link", { name: "Download report.pdf" });
    expect(link.getAttribute("href")).toBe(`/api/admin/email/attachments/${DOC}`);
    vi.unstubAllGlobals();
  });

  it("falls back to the plain text for a message stored without HTML, and lists no files", async () => {
    fetchEmailHistory.mockResolvedValue({ ok: true, data: { items: [ITEM], has_more: false, refresh_error: null } });
    fetchEmailHistoryDetail.mockResolvedValue({ ok: true, data: DETAIL });
    await renderReady();
    fireEvent.click(await screen.findByRole("button", { name: "Maintenance on Saturday" }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText(/Down on Saturday\./);
    expect(within(dialog).queryByTitle("The message as it was sent")).toBeNull();
    expect(within(dialog).queryByRole("region", { name: "Attachments" })).toBeNull();
  });

  it("says why delivery could not be checked, and still lists what is stored", async () => {
    fetchEmailHistory.mockResolvedValue({
      ok: true,
      data: { items: [ITEM], has_more: false, refresh_error: "This API key is restricted to only send emails" },
    });
    await renderReady();
    expect(await screen.findByText(/restricted to only send emails/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Maintenance on Saturday" })).toBeTruthy();
  });

  it("shows older messages from the last one's time", async () => {
    fetchEmailHistory.mockResolvedValue({ ok: true, data: { items: [ITEM], has_more: true, refresh_error: null } });
    await renderReady();
    await screen.findByRole("button", { name: "Maintenance on Saturday" });
    fetchEmailHistory.mockResolvedValue({
      ok: true,
      data: { items: [{ ...ITEM, id: "h0", subject: "Earlier note" }], has_more: false, refresh_error: null },
    });
    fireEvent.click(screen.getByRole("button", { name: "Show older" }));
    await screen.findByRole("button", { name: "Earlier note" });
    expect(fetchEmailHistory).toHaveBeenLastCalledWith({ before: "2026-12-19T12:00:00Z" });
  });

  it("reloads after a send", async () => {
    sendAdminEmail.mockResolvedValue({
      ok: true,
      data: { sent: 1, sender: SENDERS[0], recipients: [], ids: [], history_id: "h1" },
    });
    await renderReady();
    await waitFor(() => expect(fetchEmailHistory).toHaveBeenCalledTimes(2)); // stored, then Resend's
    fill("ada@example.org");
    fireEvent.click(screen.getByRole("button", { name: /Send…/ }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Send" }));
    await waitFor(() => expect(fetchEmailHistory).toHaveBeenCalledTimes(4));
  });
});
