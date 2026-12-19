import type { Metadata } from "next";
import { currentRole } from "@/lib/auth-guard";
import { AdminPage } from "@/components/admin/admin-page";
import { InlineError } from "@/components/admin/admin-states";
import { EmailConsole } from "@/components/admin/email-console";

export const metadata: Metadata = { title: "Email | OpenGHM Admin" };

const DESCRIPTION = "Send a message from the gateway's address, and see how much of the Resend quota is left.";

export default async function AdminEmailPage() {
  // The backend answers only admin and staff (Permission.EMAIL_MANAGE); anyone
  // else who types the address would otherwise read "Couldn't load". Defence in
  // depth: not the real gate.
  const role = await currentRole();
  if (role !== "admin" && role !== "staff") {
    return (
      <AdminPage title="Email" description={DESCRIPTION}>
        <InlineError title="This page is for administrators and staff.">
          Ask an admin or a staff member to send the message.
        </InlineError>
      </AdminPage>
    );
  }
  return (
    <AdminPage title="Email" description={DESCRIPTION}>
      <EmailConsole />
    </AdminPage>
  );
}
