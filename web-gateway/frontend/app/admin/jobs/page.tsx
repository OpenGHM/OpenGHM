import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Card, CardContent } from "@/components/ui/card";
import { AdminPage } from "@/components/admin/admin-page";
import { InlineError } from "@/components/admin/admin-states";
import { AdminJobsTable } from "@/components/admin/admin-jobs-table";
import { Person } from "@/components/admin/person";
import { ServerPagination } from "@/components/shared/server-pagination";
import { fetchUserLabels } from "@/lib/admin/actions";
import { loadOrSignIn } from "@/lib/admin/load";
import { pathWithQuery } from "@/lib/auth-redirect";
import { fetchJobs } from "@/lib/jobs/actions";
import { STATUS_TABS, adminJobsHref, parseStatusFilter } from "@/lib/jobs/filters";
import type { JobListResponse } from "@/lib/jobs/types";
import { firstParam, parsePageNumber } from "@/lib/url-params";

export const metadata: Metadata = { title: "Simulations | OpenGHM Admin" };

const EMPTY_JOBS: JobListResponse = { items: [], total_count: 0, page: 1, total_pages: 1 };

export default async function AdminJobsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const page = parsePageNumber(firstParam(params.page));
  // An unknown status would answer 422 and blank the list.
  const statusFilter = parseStatusFilter(firstParam(params.status));
  const userId = firstParam(params.user_id) || undefined;

  const jobsResult = await loadOrSignIn(pathWithQuery("/admin/jobs", params), () =>
    fetchJobs(page, statusFilter, userId || "*")
  );
  const jobData = jobsResult ?? EMPTY_JOBS;
  // A page past the last one (a stale link, the last row deleted): go to the last page, as the workspace list does.
  if (jobsResult !== null && jobData.items.length === 0 && page > jobData.total_pages) {
    redirect(adminJobsHref(statusFilter, userId, jobData.total_pages));
  }
  // One call names every owner on the page, and the filtered user too.
  const owners = await fetchUserLabels([...jobData.items.map((j) => j.user_id), ...(userId ? [userId] : [])]);

  return (
    <AdminPage title="Simulations" description="Snapshot drafts and their simulations across every user.">
      {userId && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
          Filtered to user <Person id={userId} labels={owners} className="text-foreground" />
          <Link href="/admin/jobs" className="inline-flex min-h-10 items-center text-primary hover:underline sm:min-h-0">
            Clear
          </Link>
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        {STATUS_TABS.map((tab) => {
          const isActive = statusFilter === tab.value || (!statusFilter && tab.value === undefined);
          const href = adminJobsHref(tab.value, userId);
          return (
            <Link
              key={tab.label}
              href={href}
              aria-current={isActive ? "page" : undefined}
              className={`inline-flex items-center rounded-full px-4 py-1.5 text-[13px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 max-sm:min-h-10 ${
                isActive
                  ? "bg-primary text-primary-foreground shadow-sm"
                  : "border bg-card text-muted-foreground hover:bg-secondary hover:text-secondary-foreground"
              }`}
            >
              {tab.label}
            </Link>
          );
        })}
      </div>

      <Card>
        <CardContent className="space-y-4 pt-6">
          {jobsResult !== null && (
            <h2 className="text-base font-semibold text-foreground">
              {jobData.total_count} {jobData.total_count === 1 ? "simulation" : "simulations"}
            </h2>
          )}
          {jobsResult === null ? (
            <InlineError title="Couldn't load simulations." />
          ) : (
            <>
              <AdminJobsTable jobs={jobData.items} owners={owners} />
              <ServerPagination
                page={page}
                totalPages={jobData.total_pages}
                basePath="/admin/jobs"
                params={{ status: statusFilter, user_id: userId }}
              />
            </>
          )}
        </CardContent>
      </Card>
    </AdminPage>
  );
}
