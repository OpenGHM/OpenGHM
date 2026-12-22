"use client";

import Link from "next/link";
import { TableHead, TableRow } from "@/components/ui/table";
import {
  StackedBody,
  StackedCell,
  StackedHeader,
  StackedRow,
  StackedTable,
} from "@/components/admin/stacked-table";
import { EmptyState } from "@/components/admin/admin-states";
import { Badge } from "@/components/ui/badge";
import { TimeStamp } from "@/components/common/time-stamp";
import type { AdminUser } from "@/lib/admin/types";
import { DeleteUserControl, EditProfileControl, RoleControl, StatusControl } from "@/components/admin/user-admin-controls";

/** Organization and Joined are the lowest-priority columns: below 2xl, where the sidebar leaves the card about 900 px
 *  at a 1280 px window, they hide so Actions stays on screen instead of past a sideways scroll. Both stay on the
 *  user's page and in the phone's card. */
const LOW_PRIORITY_HIDDEN = "sm:max-2xl:hidden";
const ORG_HIDDEN = LOW_PRIORITY_HIDDEN;

/** Who may run a simulation (ADR 0024): admin and staff always, a guest never,
 *  a `user` only once an administrator has switched `can_run_simulations` on. */
function RunPermissionBadge({ user }: { user: AdminUser }) {
  if (user.role === "guest") return <span className="text-muted-foreground">Never</span>;
  const allowed = user.role === "admin" || user.role === "staff" || user.can_run_simulations;
  if (!allowed) return <Badge variant="outline">Awaiting approval</Badge>;
  // Permitted, yet a submit still answers email_not_verified until the address is verified.
  if (!user.email_verified) return <Badge variant="outline">Email not verified</Badge>;
  return <Badge variant="secondary">Allowed</Badge>;
}

function AdminUserRow({
  user,
  isSelf,
  canManage,
}: {
  user: AdminUser;
  isSelf: boolean;
  canManage: boolean;
}) {
  // Own row: role/active edits are blocked server-side too (self-target and
  // last-active-admin on PATCH /users/{user_id}) — disabling the controls
  // here just avoids a round-trip to learn that.
  const disabled = !canManage || isSelf;

  return (
    <StackedRow>
      <StackedCell className="font-medium">
        <Link
          href={`/admin/users/${user.id}`}
          className="inline-flex min-h-10 items-center text-base text-primary hover:underline sm:min-h-0 sm:text-sm"
        >
          {user.name}
        </Link>
      </StackedCell>
      <StackedCell className="[overflow-wrap:anywhere] max-sm:-mt-2 max-sm:pb-2 max-sm:text-sm max-sm:text-muted-foreground">
        {user.email}
      </StackedCell>
      <StackedCell label="Organization" className={ORG_HIDDEN}>{user.organization ?? "—"}</StackedCell>
      <StackedCell label="Role">
        <RoleControl
          user={user}
          disabled={disabled}
          ariaLabel={`Role for ${user.name}`}
          className="rounded-lg border border-input bg-card px-2 py-1 text-sm disabled:opacity-50 max-sm:min-h-10"
        />
      </StackedCell>
      <StackedCell label="Status">
        <StatusControl
          user={user}
          disabled={disabled}
          className="rounded-full border px-2.5 py-1 text-xs font-medium focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50 max-sm:min-h-10 max-sm:px-3"
        />
      </StackedCell>
      <StackedCell label="Can run">
        <RunPermissionBadge user={user} />
      </StackedCell>
      <StackedCell label="Verified">
        <Badge variant={user.email_verified ? "secondary" : "outline"}>
          {user.email_verified ? "Verified" : "Unverified"}
        </Badge>
      </StackedCell>
      <StackedCell label="Joined" className={`text-xs text-muted-foreground ${LOW_PRIORITY_HIDDEN}`}>
        {user.created_at ? <TimeStamp value={user.created_at} format="date" /> : "—"}
      </StackedCell>
      {canManage && (
        <StackedCell label="Actions">
          <div className="flex items-center gap-1.5">
            <EditProfileControl user={user} iconOnly />
            <DeleteUserControl user={user} disabled={isSelf} iconOnly />
          </div>
        </StackedCell>
      )}
    </StackedRow>
  );
}

export function UsersTable({
  users,
  currentUserId,
  canManage,
}: {
  users: AdminUser[];
  currentUserId: string;
  canManage: boolean;
}) {
  if (users.length === 0) {
    return (
      <EmptyState title="No users match these filters.">
        Change the search or the filters, or clear them.
      </EmptyState>
    );
  }

  return (
    <StackedTable>
      <StackedHeader>
        <TableRow>
          <TableHead>Name</TableHead>
          <TableHead>Email</TableHead>
          <TableHead className={ORG_HIDDEN}>Organization</TableHead>
          <TableHead>Role</TableHead>
          <TableHead>Status</TableHead>
          <TableHead>Can run</TableHead>
          <TableHead>Verified</TableHead>
          <TableHead className={LOW_PRIORITY_HIDDEN}>Joined</TableHead>
          {canManage && <TableHead>Actions</TableHead>}
        </TableRow>
      </StackedHeader>
      <StackedBody>
        {users.map((u) => (
          <AdminUserRow
            key={u.id}
            user={u}
            isSelf={u.id === currentUserId}
            canManage={canManage}
          />
        ))}
      </StackedBody>
    </StackedTable>
  );
}
