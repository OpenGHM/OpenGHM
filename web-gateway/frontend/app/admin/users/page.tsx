import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { currentRole } from "@/lib/auth-guard";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { AdminPage } from "@/components/admin/admin-page";
import { InlineError } from "@/components/admin/admin-states";
import { UsersTable } from "@/components/admin/users-table";
import { UserSearchFilters } from "@/components/admin/user-search-filters";
import { ServerPagination } from "@/components/shared/server-pagination";
import { fetchUsers } from "@/lib/admin/actions";
import { loadOrSignIn } from "@/lib/admin/load";
import { pathWithQuery } from "@/lib/auth-redirect";
import type { UserListResponse } from "@/lib/admin/types";
import { firstParam, parsePageNumber } from "@/lib/url-params";

export const metadata: Metadata = { title: "Users | OpenGHM Admin" };

const EMPTY_USERS: UserListResponse = { items: [], total_count: 0, page: 1, total_pages: 1 };

export default async function AdminUsersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await auth();
  const isAdmin = (await currentRole()) === "admin";

  const params = await searchParams;
  const page = parsePageNumber(firstParam(params.page));
  const roleParam = firstParam(params.role);
  const isActiveParam = firstParam(params.is_active);
  const awaitingParam = firstParam(params.awaiting_approval);
  const role =
    roleParam === "admin" || roleParam === "staff" || roleParam === "user" || roleParam === "guest"
      ? roleParam
      : undefined;
  const q = firstParam(params.q)?.replace(/\0/g, "").trim().slice(0, 100) || undefined;
  const isActive =
    isActiveParam === "true" ? true : isActiveParam === "false" ? false : undefined;
  const awaitingApproval = awaitingParam === "true";

  const usersResult = await loadOrSignIn(pathWithQuery("/admin/users", params), () =>
    fetchUsers(page, role, { q, is_active: isActive, awaiting_approval: awaitingApproval })
  );
  const users = usersResult ?? EMPTY_USERS;
  // A page past the last one (a stale link, the last row deleted): go to the last page, as the other lists do.
  if (usersResult !== null && users.items.length === 0 && page > users.total_pages) {
    redirect(
      pathWithQuery("/admin/users", {
        role,
        q,
        is_active: isActiveParam,
        awaiting_approval: awaitingApproval ? "true" : undefined,
        page: users.total_pages > 1 ? String(users.total_pages) : undefined,
      })
    );
  }

  return (
    <AdminPage
      title="Users"
      description={
        isAdmin
          ? "User directory — edit, change roles, deactivate or delete accounts."
          : "Read-only view — role and status changes require admin."
      }
    >
      <UserSearchFilters
        initialQuery={q}
        role={role}
        status={isActiveParam}
        awaitingApproval={awaitingApproval}
      />

      <Card>
        <CardHeader>
          <CardTitle>{usersResult === null ? "Users" : `${users.total_count} users`}</CardTitle>
        </CardHeader>
        <CardContent>
          {usersResult === null ? (
            <InlineError title="Couldn't load users." />
          ) : (
            <>
              <UsersTable
                users={users.items}
                currentUserId={session?.user.id ?? ""}
                canManage={isAdmin}
              />
              <ServerPagination
                page={page}
                totalPages={users.total_pages}
                basePath="/admin/users"
                params={{
                  role,
                  q,
                  is_active: isActiveParam,
                  awaiting_approval: awaitingApproval ? "true" : undefined,
                }}
              />
            </>
          )}
        </CardContent>
      </Card>
    </AdminPage>
  );
}
