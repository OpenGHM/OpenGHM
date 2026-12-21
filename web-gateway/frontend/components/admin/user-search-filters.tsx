"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { Search, X } from "lucide-react";
import { Input } from "@/components/ui/input";

const ROLE_TABS = [
  { label: "All roles", value: undefined },
  { label: "Admin", value: "admin" },
  { label: "Staff", value: "staff" },
  { label: "User", value: "user" },
  { label: "Guest", value: "guest" },
];

const STATUS_TABS = [
  { label: "All", value: undefined },
  { label: "Active", value: "true" },
  { label: "Deactivated", value: "false" },
];

export function UserSearchFilters({
  initialQuery,
  role,
  status,
  awaitingApproval = false,
}: {
  initialQuery?: string;
  role?: string;
  status?: string;
  awaitingApproval?: boolean;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [query, setQuery] = useState(initialQuery ?? "");
  const [isPending, startTransition] = useTransition();
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The address as it will be once the change already asked for lands. The search box's timer was made
  // by an earlier render, so reading `searchParams` there gives the address of that time: a filter
  // clicked while the timer ran was lost when the timer fired.
  const wantedRef = useRef(searchParams.toString());
  useEffect(() => {
    if (!isPending) wantedRef.current = searchParams.toString();
  }, [searchParams, isPending]);

  function pushParams(next: Record<string, string | undefined>) {
    const params = new URLSearchParams(wantedRef.current);
    for (const [key, value] of Object.entries(next)) {
      if (value) params.set(key, value);
      else params.delete(key);
    }
    params.delete("page");
    wantedRef.current = params.toString();
    startTransition(() => {
      router.replace(`/admin/users?${params.toString()}`);
    });
  }

  // The search the address last got from this box. An address that then says something else (Clear
  // filters, Back, a link) changed it from outside, and the box follows it; an address that says
  // what the box already pushed must not overwrite what is being typed since.
  const pushedQueryRef = useRef(initialQuery ?? "");
  useEffect(() => {
    const fromAddress = initialQuery ?? "";
    if (fromAddress === pushedQueryRef.current) return;
    pushedQueryRef.current = fromAddress;
    setQuery(fromAddress);
  }, [initialQuery]);

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      // The effect also runs on mount, and the box then holds what the address
      // already says. Replacing the URL with itself would still drop `page`:
      // reloading page 3, or coming Back from a user, landed on page 1.
      if (query.trim() === (initialQuery ?? "")) return;
      pushedQueryRef.current = query.trim();
      pushParams({ q: query.trim() || undefined });
    }, 300);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only re-run on query change; pushParams reads fresh searchParams each call, and the address only changes the query through this box.
  }, [query]);

  const hasFilters = Boolean(initialQuery || role || status || awaitingApproval);

  return (
    <div className="space-y-3">
      <div className="relative sm:max-w-sm">
        <Search
          className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden="true"
        />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search by name or email…"
          aria-label="Search users by name or email"
          className="pl-9 max-sm:h-10"
        />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {ROLE_TABS.map((tab) => (
          <FilterPill
            key={tab.label}
            label={tab.label}
            isActive={role === tab.value || (!role && tab.value === undefined)}
            onClick={() => pushParams({ role: tab.value })}
          />
        ))}
        <span className="mx-1 hidden h-4 w-px bg-border sm:block" aria-hidden="true" />
        {STATUS_TABS.map((tab) => (
          <FilterPill
            key={tab.label}
            label={tab.label}
            // "All" is every status: it is not what is shown while the list is narrowed to people awaiting approval.
            isActive={tab.value === undefined ? !status && !awaitingApproval : status === tab.value}
            onClick={() =>
              pushParams(tab.value === undefined ? { is_active: undefined, awaiting_approval: undefined } : { is_active: tab.value })
            }
          />
        ))}
        <span className="mx-1 hidden h-4 w-px bg-border sm:block" aria-hidden="true" />
        <FilterPill
          label="Awaiting approval"
          isActive={awaitingApproval}
          onClick={() => pushParams({ awaiting_approval: awaitingApproval ? undefined : "true" })}
        />
        {hasFilters && (
          <Link
            href="/admin/users"
            className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground max-sm:min-h-10 sm:ml-2"
          >
            <X className="size-3" aria-hidden="true" />
            Clear filters
          </Link>
        )}
      </div>
    </div>
  );
}

function FilterPill({
  label,
  isActive,
  onClick,
}: {
  label: string;
  isActive: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={isActive}
      className={`rounded-full px-3.5 py-1.5 text-[13px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 max-sm:min-h-10 max-sm:px-4 ${
        isActive
          ? "bg-primary text-primary-foreground shadow-sm"
          : "border bg-card text-muted-foreground hover:bg-secondary hover:text-secondary-foreground"
      }`}
    >
      {label}
    </button>
  );
}
