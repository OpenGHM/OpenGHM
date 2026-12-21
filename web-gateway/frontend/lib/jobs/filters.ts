import type { JobStatsResponse } from "@/lib/jobs/types";

/** One tab of the snapshot draft list. The filter is the backend's `status`
 *  query (`GET /jobs`), so a tab is a link, not client state. */
export interface StatusTab {
  label: string;
  /** The `?status=` value; undefined is the unfiltered list. */
  value: string | undefined;
  /** Which `/jobs/stats` field counts this tab. */
  count: keyof JobStatsResponse;
  /** The empty state: what is missing, and what to do about it. */
  empty: { title: string; hint: string };
}

export const STATUS_TABS: StatusTab[] = [
  {
    label: "All",
    value: undefined,
    count: "total",
    empty: {
      title: "No snapshot drafts yet",
      hint: "Select a model snapshot to start your first snapshot draft.",
    },
  },
  {
    label: "Editing",
    value: "DRAFT",
    count: "draft",
    empty: {
      title: "Nothing being edited",
      hint: "Snapshot drafts you are still editing are listed here. Start one from a model snapshot.",
    },
  },
  {
    label: "Active",
    value: "active",
    count: "running",
    empty: {
      title: "Nothing running",
      hint: "Submitted snapshot drafts wait and run here. Submit one, or start a new snapshot.",
    },
  },
  {
    label: "Completed",
    value: "COMPLETED",
    count: "completed",
    empty: {
      title: "Nothing has finished yet",
      hint: "Snapshot drafts whose simulation finished are listed here, with their results.",
    },
  },
  {
    label: "Failed",
    value: "FAILED",
    count: "failed",
    empty: {
      title: "No failed simulations",
      hint: "None of your simulations has failed.",
    },
  },
  {
    label: "Cancelled",
    value: "CANCELLED",
    count: "cancelled",
    empty: {
      title: "No cancelled simulations",
      hint: "Snapshot drafts whose simulation you cancel are listed here.",
    },
  },
];

/** The tab a `?status=` value selects. The backend reads the value
 *  case-insensitively, so this does too; an unknown value selects none. */
export function tabForStatus(status: string | undefined): StatusTab | undefined {
  const wanted = status?.toUpperCase();
  return STATUS_TABS.find((tab) => tab.value?.toUpperCase() === wanted);
}

/** Every `?status=` the backend accepts (`GET /jobs`): a job status, or `ACTIVE`
 *  for the ones still waiting or running. Anything else it answers 422. */
const KNOWN_STATUSES = [
  "ACTIVE",
  "DRAFT",
  "PENDING",
  "SUBMITTED",
  "RUNNING",
  "COMPLETING",
  "COMPLETED",
  "FAILED",
  "CANCELLED",
];

/** The `?status=` value as a filter the backend accepts, else undefined (the
 *  whole list). A hand-edited or stale link (`?status=bogus`) would otherwise
 *  reach the backend, answer 422 and blank the list under an error card. */
export function parseStatusFilter(value: string | undefined): string | undefined {
  const wanted = value?.trim().toUpperCase();
  return wanted && KNOWN_STATUSES.includes(wanted) ? value!.trim() : undefined;
}

/** The rows per page the list offers; the backend takes 1 to 100. */
export const PAGE_SIZES = [10, 25, 50] as const;
export const DEFAULT_PAGE_SIZE = 10;

/** What `GET /jobs?sort=` orders by: when a draft last changed, or when it was made. */
export type ListSort = "updated" | "created";
export const DEFAULT_SORT: ListSort = "updated";

/** How the list is laid out, apart from its filter and page. Both are in the
 *  URL, so a page and its order can be linked to or reloaded. */
export interface ListView {
  size?: number;
  sort?: ListSort;
  /** What the search box asked for; the backend looks through every page for it. */
  q?: string;
}

/** The longest search the backend takes (`GET /jobs?q=`). */
export const MAX_SEARCH_LENGTH = 200;

/** The `?q=` value as a search: trimmed, undefined when empty. */
export function parseSearch(value: string | undefined): string | undefined {
  const wanted = value?.trim().slice(0, MAX_SEARCH_LENGTH);
  return wanted || undefined;
}

/** The `?size=` value as a page size: one of `PAGE_SIZES`, else the default. */
export function parsePageSize(value: string | undefined): number {
  const wanted = Number(value);
  return PAGE_SIZES.find((size) => size === wanted) ?? DEFAULT_PAGE_SIZE;
}

/** The `?sort=` value as an order: a known one, else the default. */
export function parseSort(value: string | undefined): ListSort {
  return value === "created" ? "created" : DEFAULT_SORT;
}

/** The list's URL for a tab, a page and a view; a first page, the default page
 *  size and the default order leave no param. */
export function listHref(status: string | undefined, page = 1, view: ListView = {}): string {
  const params = new URLSearchParams();
  if (status) params.set("status", status);
  if (page > 1) params.set("page", String(page));
  if (view.size && view.size !== DEFAULT_PAGE_SIZE) params.set("size", String(view.size));
  if (view.sort && view.sort !== DEFAULT_SORT) params.set("sort", view.sort);
  if (view.q) params.set("q", view.q);
  const query = params.toString();
  return query ? `/workspace?${query}` : "/workspace";
}

/** The admin simulations list at `page`, keeping the status and the user it is filtered to; page 1 has no `page` param. */
export function adminJobsHref(status: string | undefined, userId: string | undefined, page = 1): string {
  const search = new URLSearchParams();
  if (status) search.set("status", status);
  if (userId) search.set("user_id", userId);
  if (page > 1) search.set("page", String(page));
  return search.size > 0 ? `/admin/jobs?${search.toString()}` : "/admin/jobs";
}
