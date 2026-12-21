"use client";

import { createContext, useContext, useEffect, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { SearchField } from "@/components/workspace/search-field";

interface SearchState {
  /** What the box says now. */
  query: string;
  setQuery: (query: string) => void;
  /** What the list on screen was searched for: the address's `?q=`. While the box says something else,
   *  the rows are the previous search's, and the table narrows them as you type. */
  applied: string;
}

/** Without a provider (a table rendered on its own) nothing is searched. */
const SearchContext = createContext<SearchState>({ query: "", setQuery: () => {}, applied: "" });

/** How long the box waits after a keystroke before it asks the backend. */
const SEARCH_PAUSE_MS = 350;

/**
 * Holds what the list's search box says, for the table to read, and asks for it. The search runs
 * on the backend over every page (`GET /jobs?q=`): after a pause the box puts its text in the
 * address as `?q=` (and starts again from page 1), and the page is rendered again from it. The
 * list's toolbar (a server-rendered row of tabs, with the box beside it) and its table are
 * siblings, so the text lives here, above both; the tabs are links that keep `?q=`.
 *
 * `applied` is the `?q=` the page was rendered for.
 */
export function DraftSearchProvider({ children, applied = "" }: { children: React.ReactNode; applied?: string }) {
  const [query, setQuery] = useState(applied);
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const asked = useRef(applied);

  // The address changed from outside (Back, a link, Clear search): the box follows it.
  useEffect(() => {
    if (applied === asked.current) return;
    asked.current = applied;
    setQuery(applied);
  }, [applied]);

  useEffect(() => {
    const wanted = query.trim();
    if (wanted === asked.current) return;
    const send = () => {
      asked.current = wanted;
      const params = new URLSearchParams(searchParams.toString());
      if (wanted) params.set("q", wanted);
      else params.delete("q");
      params.delete("page");
      const next = params.toString();
      router.replace(next ? `${pathname}?${next}` : pathname);
    };
    // Emptying the box goes back to the whole list at once.
    if (wanted === "") {
      send();
      return;
    }
    const timer = setTimeout(send, SEARCH_PAUSE_MS);
    return () => clearTimeout(timer);
    // searchParams is read when the timer fires; a change to it must not restart the pause.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  return <SearchContext.Provider value={{ query, setQuery, applied }}>{children}</SearchContext.Provider>;
}

export function useDraftSearch(): SearchState {
  return useContext(SearchContext);
}

/** The list's search box: looks through every snapshot draft by name. */
export function DraftSearchInput({ className }: { className?: string }) {
  const { query, setQuery } = useDraftSearch();
  return <SearchField value={query} onChange={setQuery} label="Search snapshot drafts by name" className={className} />;
}
