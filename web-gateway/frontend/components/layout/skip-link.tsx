"use client";

import { usePathname } from "next/navigation";

/**
 * "Skip to content", the first stop of the keyboard on every page that is not
 * the admin console (which has its own, in its shell). Pages build their own
 * `<main>`, so the link finds the page's first one and moves focus to it
 * rather than pointing at an id every page would have to set.
 */
export function SkipLink() {
  const pathname = usePathname();
  if (pathname === "/admin" || pathname?.startsWith("/admin/")) return null;
  return (
    <a
      href="#main"
      onClick={(event) => {
        const main = document.querySelector<HTMLElement>("main");
        if (!main) return;
        event.preventDefault();
        main.setAttribute("tabindex", "-1");
        main.focus();
        main.scrollIntoView();
      }}
      className="sr-only z-[60] rounded-lg bg-card px-4 py-2.5 text-sm font-medium text-foreground shadow-float focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      Skip to content
    </a>
  );
}
