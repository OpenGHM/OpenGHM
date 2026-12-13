"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

const FOCUSABLE = 'a[href], button, input, select, textarea, summary, [tabindex]:not([tabindex="-1"])';

/**
 * Scrolls its children sideways and shows a fade on each edge that has more
 * behind it, so a clipped table or command line says it can be moved. A `Table`
 * inside keeps its own scroll container; the fades follow that one.
 *
 * A scroller with nothing focusable in it cannot be moved from the keyboard
 * (Safari, older Chrome), so while it overflows it becomes a focusable region
 * named `label`; the arrow keys then scroll it.
 */
export function ScrollX({
  className,
  scrollerClassName,
  fadeClassName = "from-background",
  label = "Scrollable content",
  children,
}: {
  className?: string;
  scrollerClassName?: string;
  /** The `from-*` colour the fade starts from: the surface behind the content. */
  fadeClassName?: string;
  /** What a screen reader calls the scroller when it is focusable. */
  label?: string;
  children: React.ReactNode;
}) {
  const root = React.useRef<HTMLDivElement>(null);
  const own = React.useRef<HTMLDivElement>(null);
  const [edges, setEdges] = React.useState({ start: false, end: false });

  React.useEffect(() => {
    const el = root.current?.querySelector<HTMLElement>('[data-slot="table-container"]') ?? own.current;
    if (!el) return;
    const update = () => {
      setEdges({
        start: el.scrollLeft > 1,
        end: el.scrollLeft + el.clientWidth < el.scrollWidth - 1,
      });
      const needsFocus = el.scrollWidth > el.clientWidth + 1 && !el.querySelector(FOCUSABLE);
      if (needsFocus) {
        el.tabIndex = 0;
        el.setAttribute("role", "region");
        el.setAttribute("aria-label", label);
        el.dataset.scrollFocus = "";
      } else if (el.dataset.scrollFocus !== undefined) {
        el.removeAttribute("tabindex");
        el.removeAttribute("role");
        el.removeAttribute("aria-label");
        delete el.dataset.scrollFocus;
      }
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    ro?.observe(el);
    if (el.firstElementChild) ro?.observe(el.firstElementChild);
    return () => {
      el.removeEventListener("scroll", update);
      ro?.disconnect();
    };
  }, [label]);

  const fade = "pointer-events-none absolute inset-y-0 w-8 from-0% to-100% to-transparent";
  return (
    <div ref={root} className={cn("relative min-w-0", className)}>
      <div ref={own} className={cn("overflow-x-auto", scrollerClassName)}>
        {children}
      </div>
      {edges.start && (
        <span aria-hidden="true" data-scroll-fade="start" className={cn(fade, "left-0 bg-gradient-to-r", fadeClassName)} />
      )}
      {edges.end && (
        <span aria-hidden="true" data-scroll-fade="end" className={cn(fade, "right-0 bg-gradient-to-l", fadeClassName)} />
      )}
    </div>
  );
}
