"use client";

import { Loader2, LogOut, Save } from "lucide-react";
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
import { cn } from "@/lib/utils";

/**
 * Asked when someone with unsaved settings leaves the draft wizard (a link, or
 * the browser's Back or Forward): save them and go on, drop them and go on, or
 * stay. For a snapshot draft
 * that is not stored yet, saving makes it a draft ("Save as draft"); for a
 * stored draft it saves the changes ("Save draft"). A controlled dialog that stays open while the save is in flight, like
 * the app's other confirmations.
 */
/** The dialogs of the wizard share one shape: a 580 px card, an icon tile, then title, text and a button row. */
export const DIALOG_CARD = "w-full max-w-[calc(100%-2rem)] gap-4 rounded-3xl p-[28px_30px] sm:max-w-[580px]";
export const DIALOG_TILE =
  "grid size-11 place-items-center rounded-[14px] bg-secondary text-primary [&_svg]:size-[22px]";
export const DIALOG_BUTTON = "min-h-11 rounded-[14px]";

export function LeaveDraftDialog({
  stored,
  open,
  saving,
  onSave,
  onDiscard,
  onKeep,
}: {
  /** The draft is stored already: its changes are what is unsaved. */
  stored: boolean;
  open: boolean;
  saving: boolean;
  onSave: () => void;
  onDiscard: () => void;
  onKeep: () => void;
}) {
  const saveLabel = stored ? "Save draft" : "Save as draft";
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !saving) onKeep();
      }}
    >
      <AlertDialogContent className={DIALOG_CARD}>
        <AlertDialogHeader className="gap-4">
          <span className={DIALOG_TILE} aria-hidden="true">
            <LogOut />
          </span>
          <AlertDialogTitle className="text-lg font-[650] tracking-[-0.01em]">Leave without saving?</AlertDialogTitle>
          <AlertDialogDescription className="text-sm leading-relaxed text-foreground/85">
            {stored
              ? "This draft has changes that are not saved. If you leave now, they are lost. Save the draft to keep them."
              : "This snapshot draft is not saved yet. If you leave now, the settings you chose are lost. Save it as a draft to keep them in My snapshot drafts."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter className="mt-1 flex-row flex-wrap gap-2.5 sm:justify-start">
          <AlertDialogCancel
            disabled={saving}
            className={cn(DIALOG_BUTTON, "mt-0")}
          >
            Keep editing
          </AlertDialogCancel>
          <AlertDialogAction
            disabled={saving}
            onClick={onDiscard}
            className={cn(
              buttonVariants({ variant: "outline" }),
              DIALOG_BUTTON,
              "border-destructive/30 text-destructive hover:bg-destructive/10 hover:text-destructive"
            )}
          >
            Discard changes
          </AlertDialogAction>
          <AlertDialogAction
            disabled={saving}
            className={cn(DIALOG_BUTTON, "sm:ml-auto")}
            onClick={(event) => {
              // Radix closes the dialog on Action; keep it open until the save
              // has answered.
              event.preventDefault();
              onSave();
            }}
          >
            {saving ? (
              <>
                <Loader2 className="motion-safe:animate-spin" aria-hidden="true" />
                Saving…
              </>
            ) : (
              <>
                <Save aria-hidden="true" />
                {saveLabel}
              </>
            )}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
