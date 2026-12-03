"use client";

import Link from "next/link";
import { ArrowRight, Info, RotateCw } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { buttonVariants } from "@/components/ui/button";
import { DIALOG_BUTTON, DIALOG_CARD, DIALOG_TILE } from "@/components/workspace/leave-draft-dialog";
import { cn } from "@/lib/utils";

/**
 * Asked when "Run simulation" is pressed on a draft that the snapshot's published results already
 * answer: nothing is saved or submitted until the person says "Run anyway". `unchanged` is a draft
 * with no change from the snapshot (the same results); otherwise the published results cover the
 * settings (for example a shorter period). "Open the snapshot" is shown only when there is a page
 * to open. Controlled: Cancel, Escape and a click outside all call `onCancel`.
 */
export function NothingChangedDialog({
  open,
  unchanged,
  snapshotHref,
  onCancel,
  onRunAnyway,
  onCloseFocus,
}: {
  open: boolean;
  unchanged: boolean;
  snapshotHref: string | null;
  onCancel: () => void;
  onRunAnyway: () => void;
  /** Where focus goes when it closes: a dialog with no trigger of its own cannot return it by itself. */
  onCloseFocus?: () => void;
}) {
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
    >
      <AlertDialogContent
        className={DIALOG_CARD}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onCloseFocus?.();
        }}
      >
        <AlertDialogHeader className="gap-4">
          <span className={DIALOG_TILE} aria-hidden="true">
            <Info />
          </span>
          <AlertDialogTitle className="text-lg font-[650] tracking-[-0.01em]">
            {unchanged ? "Nothing has changed" : "These results are already published"}
          </AlertDialogTitle>
          <AlertDialogDescription className="text-sm leading-relaxed text-foreground/85">
            {unchanged
              ? "The results would be the same as the published snapshot. Do you still want to run the simulation?"
              : "The published results already cover these settings, so running it again only checks that they reproduce. It uses compute time on your allocation. Do you still want to run the simulation?"}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter className="mt-1 flex-row flex-wrap items-center gap-2.5 sm:justify-start">
          <AlertDialogCancel
            className={cn(buttonVariants(), DIALOG_BUTTON, "mt-0 border-transparent")}
          >
            Cancel
          </AlertDialogCancel>
          <AlertDialogAction
            // the action's own default is the primary button's white text, which an outline button must not keep
            className={cn(buttonVariants({ variant: "outline" }), "text-foreground", DIALOG_BUTTON)}
            onClick={(event) => {
              // Radix would close it and report that as a cancel; the card closes it.
              event.preventDefault();
              onRunAnyway();
            }}
          >
            <RotateCw aria-hidden="true" />
            Run anyway
          </AlertDialogAction>
          {snapshotHref && (
            <Link
              href={snapshotHref}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-[14px] px-1 text-sm font-semibold text-primary outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:ml-auto"
            >
              Open the snapshot
              <ArrowRight className="size-4" aria-hidden="true" />
            </Link>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
