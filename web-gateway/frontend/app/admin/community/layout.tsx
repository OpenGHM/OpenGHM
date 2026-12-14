import { currentRole } from "@/lib/auth-guard";
import { AdminPage } from "@/components/admin/admin-page";
import { InlineError } from "@/components/admin/admin-states";

/**
 * Community content is written by admin and staff (Permission.CONTENT_MANAGE).
 * The nav hides these pages from users and guests, and this answers one who
 * types the address. Defense in depth, not the real gate; the backend refuses every request from anyone who
 * is neither admin nor staff.
 */
export default async function CommunityAdminLayout({ children }: { children: React.ReactNode }) {
  const role = await currentRole();
  if (role !== "admin" && role !== "staff") {
    return (
      <AdminPage title="Community" description="The Community page and everything on it.">
        <InlineError title="Only admins and staff can edit Community content.">
          Ask an admin or staff member to make the change.
        </InlineError>
      </AdminPage>
    );
  }
  return children;
}
