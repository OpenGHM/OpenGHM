import { auth } from "@/lib/auth";
import { AdminPage } from "@/components/admin/admin-page";
import { InlineError } from "@/components/admin/admin-states";

/**
 * The home page's content is written by admin and staff (Permission.CONTENT_MANAGE).
 * The nav hides these pages from users and guests, and this answers one
 * who types the address. Defense in
 * depth, not the real gate; the backend refuses every request from anyone who
 * is neither admin nor staff.
 */
export default async function HomeAdminLayout({ children }: { children: React.ReactNode }) {
  const session = await auth();
  if (session?.user.role !== "admin" && session?.user.role !== "staff") {
    return (
      <AdminPage title="Home" description="What the home page shows.">
        <InlineError title="Only admins and staff can edit the home page.">
          Ask an admin or staff member to make the change.
        </InlineError>
      </AdminPage>
    );
  }
  return children;
}
