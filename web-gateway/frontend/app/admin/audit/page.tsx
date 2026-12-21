import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { AdminPage } from "@/components/admin/admin-page";
import { InlineError } from "@/components/admin/admin-states";
import { AuditLogTable } from "@/components/admin/audit-log-table";
import { Person } from "@/components/admin/person";
import { ServerPagination } from "@/components/shared/server-pagination";
import { fetchAuditLog, fetchUserLabels } from "@/lib/admin/actions";
import { auditHref, hasInvalidDay, parseDay } from "@/lib/admin/audit-href";
import { loadOrSignIn } from "@/lib/admin/load";
import { pathWithQuery } from "@/lib/auth-redirect";
import type { AuditFilters, AuditLogListResponse } from "@/lib/admin/types";
import { firstParam, parsePageNumber } from "@/lib/url-params";

export const metadata: Metadata = { title: "Audit log | OpenGHM Admin" };

const EMPTY_AUDIT: AuditLogListResponse = { items: [], total_count: 0, page: 1, total_pages: 1 };

export default async function AdminAuditPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const page = parsePageNumber(firstParam(params.page));
  const categoryParam = firstParam(params.category);
  const category =
    categoryParam === "auth" ||
    categoryParam === "job" ||
    categoryParam === "system" ||
    categoryParam === "content"
      ? categoryParam
      : undefined;
  const filters: AuditFilters = {
    category,
    actor_id: firstParam(params.actor_id)?.trim().slice(0, 128) || undefined,
    date_from: parseDay(firstParam(params.date_from)),
    date_to: parseDay(firstParam(params.date_to)),
  };

  // A day that is not a day would be ignored without a word: go to the address without it.
  if (hasInvalidDay(firstParam(params.date_from)) || hasInvalidDay(firstParam(params.date_to))) {
    redirect(auditHref("/admin/audit", filters, page));
  }
  const reversed = Boolean(filters.date_from && filters.date_to && filters.date_from > filters.date_to);

  const auditResult = await loadOrSignIn(pathWithQuery("/admin/audit", params), () =>
    fetchAuditLog(page, filters)
  );
  const auditLog = auditResult ?? EMPTY_AUDIT;
  // A page past the last one (a stale link, a narrower filter): go to the last page, as the jobs list does.
  if (auditResult !== null && auditLog.items.length === 0 && page > auditLog.total_pages) {
    redirect(auditHref("/admin/audit", filters, auditLog.total_pages));
  }
  // One call names every actor and every target that is a user, and the actor filtered to.
  const people = await fetchUserLabels([
    ...auditLog.items.flatMap((e) => [e.actor_id, ...(e.target_id ? [e.target_id] : [])]),
    ...(filters.actor_id ? [filters.actor_id] : []),
  ]);

  return (
    <AdminPage title="Audit log" description="Authentication, job and content activity across the site.">
      {filters.actor_id && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
          Events by <Person id={filters.actor_id} labels={people} className="text-foreground" />
          <Link
            href={auditHref("/admin/audit", { ...filters, actor_id: undefined })}
            className="inline-flex min-h-10 items-center text-primary hover:underline sm:min-h-0"
          >
            Clear
          </Link>
        </div>
      )}

      {reversed && (
        <p role="alert" className="text-sm text-status-failed">
          The date range is reversed: From ({filters.date_from}) is after To ({filters.date_to}), so nothing can match.
          Swap the two dates.
        </p>
      )}

      <Card>
        <CardHeader>
          <CardTitle>{auditResult === null ? "Events" : `${auditLog.total_count} events`}</CardTitle>
        </CardHeader>
        <CardContent>
          {auditResult === null ? (
            <InlineError title="Couldn't load the audit log." />
          ) : (
            <>
              <AuditLogTable entries={auditLog.items} filters={filters} people={people} basePath="/admin/audit" />
              <ServerPagination
                page={page}
                totalPages={auditLog.total_pages}
                basePath="/admin/audit"
                params={{ ...filters }}
              />
            </>
          )}
        </CardContent>
      </Card>
    </AdminPage>
  );
}
