"use client";

import { useId, useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { useRevealRequest } from "@/components/workspace/settings-reveal";
import { cn } from "@/lib/utils";

/**
 * "More settings in this section" (ADR 0054): what the tree places in a section that is not one of its rows, kept
 * reachable behind one disclosure, drawn as the section drew everything before. It opens by itself while something in
 * it needs a look (a change, a message, an input still to choose) and when the page asks to bring one of its keys into
 * view (`useRevealRequest`, ADR 0056: the global search, "Continue" of the essentials); after that the person's own
 * click decides. Its content is not rendered while it is closed, so nothing hidden can be tabbed into.
 */
export function MoreSettings({
  attention,
  paths,
  children,
}: {
  /** Something inside has a change, a message or an input to choose. */
  attention: boolean;
  /** The init key paths drawn inside: a reveal request for one of them opens the disclosure. */
  paths: ReadonlySet<string>;
  children: ReactNode;
}) {
  const panelId = useId();
  const [chosen, setChosen] = useState<boolean | null>(null);
  const request = useRevealRequest();
  const wanted = request !== null && paths.has(request.path);
  const tick = wanted ? request.tick : null;
  // once per new request (adjusted while rendering, not in an effect): the person's own later click decides again
  const [answered, setAnswered] = useState<number | null>(null);
  if (tick !== null && tick !== answered) {
    setAnswered(tick);
    setChosen(true);
  }
  const open = chosen ?? attention;
  return (
    <div className="space-y-4">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setChosen(!open)}
        className="flex min-h-10 w-full items-center gap-1.5 rounded-xl px-2 text-left text-[13px] font-semibold text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:min-h-9"
      >
        <ChevronRight
          aria-hidden="true"
          className={cn("size-4 shrink-0 transition-transform motion-reduce:transition-none", open && "rotate-90")}
        />
        More settings in this section
      </button>
      {open && (
        <div id={panelId} className="space-y-4">
          {children}
        </div>
      )}
    </div>
  );
}
