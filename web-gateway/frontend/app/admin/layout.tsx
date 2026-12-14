import { auth } from "@/lib/auth";
import { forbidden, redirect } from "next/navigation";
import { AdminRoleProvider } from "@/components/admin/admin-nav";
import { AdminShell } from "@/components/admin/admin-shell";
import { signInPath } from "@/lib/auth-redirect";
import { currentRole } from "@/lib/auth-guard";

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await auth();
  if (!session) redirect(signInPath("/admin"));

  // Defense in depth, not the real gate — the backend enforces this on
  // every request below (Permission.USER_VIEW_ANY / USER_MANAGE / etc).
  // This only exists so a user/guest doesn't land on a page that would just
  // show them a wall of 403s: forbidden() answers 403 with app/forbidden.tsx,
  // which names no admin page.
  // The role the backend has now: the session's is the one from the last token
  // refresh, so a demoted account would keep a console that answers 403 throughout.
  const role = (await currentRole()) ?? session.user.role;
  if (role !== "admin" && role !== "staff") forbidden();

  // The frame (sidebar, phone top bar) lives here, so it stays mounted while
  // the pages inside it change and a loading.tsx only has to cover the page.
  // The console has no site header and no marketing footer.
  return (
    <AdminRoleProvider role={role} name={session.user.name} email={session.user.email}>
      <AdminShell>{children}</AdminShell>
    </AdminRoleProvider>
  );
}
