"use client";

import { useState, type KeyboardEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { findSettingAction } from "@/components/workspace/setting-row";
import { cn } from "@/lib/utils";
import { useSectionHelp } from "@/components/workspace/wizard-help-context";
import type { HelpSection } from "@/lib/workspace/wizard-help";

/** Inputs whose Enter belongs to something else than "apply": a checkbox, a button-like input. A radio is not one: Enter
 *  does nothing there (the arrows move, Space chooses), so in a list of choices it applies, as in a form. */
const NOT_A_TEXT_ENTRY = new Set(["checkbox", "button", "submit", "reset", "file", "range", "color", "image"]);

/** Whether an Enter in this key event is the person finishing a value typed in a plain input or settled on a radio: not in a textarea, a
 *  select, a button or a combobox, not while an input method is composing, not one another handler already took. */
export function isApplyingEnter(event: Pick<KeyboardEvent, "key" | "defaultPrevented" | "target" | "nativeEvent">): boolean {
  if (event.key !== "Enter" || event.defaultPrevented || event.nativeEvent?.isComposing) return false;
  const target = event.target;
  if (!(target instanceof HTMLInputElement)) return false;
  if (NOT_A_TEXT_ENTRY.has(target.type)) return false;
  return target.getAttribute("role") !== "combobox" && !target.hasAttribute("aria-autocomplete");
}

/**
 * The drawer a setting is edited in (ADR 0054): a panel over the right edge with the section's name above the
 * setting's title, a scrolling body, and a footer that stays in view with Cancel and Apply. What is done in the body is
 * the caller's to hold until Apply: `onApply` is the only thing that changes the draft, and Enter in an input does what Apply does while it is allowed; closing the drawer (Cancel,
 * the close button, Escape, a click outside) discards. Apply closes it too. It is a dialog (focus is kept inside, and
 * goes back to the row's button when it closes: `returnTo` names the row, `findSettingAction`).
 *
 * The caller mounts it while it is open, so what it stages starts from the draft each time.
 */
export function SettingDrawer({
  eyebrow,
  title,
  subtitle,
  description,
  returnTo,
  help,
  applyLabel = "Apply",
  className,
  canApply = true,
  whyNot,
  onApply,
  onClose,
  children,
}: {
  /** The section it belongs to ("Climate"). */
  eyebrow?: string;
  title: string;
  /** The init key, in small mono type, under the title. */
  subtitle?: string;
  description?: ReactNode;
  returnTo?: string;
  /** What the wizard's help panel shows while focus is in the drawer. */
  help?: HelpSection;
  applyLabel?: string;
  /** Classes for the panel, e.g. a wider one. */
  className?: string;
  /** Apply has nothing to do until something is staged. */
  canApply?: boolean;
  /** Why Apply is off when something staged cannot be applied: said in the footer beside the buttons, so a disabled Apply
   *  is never silent. Nothing is said while Apply is on. */
  whyNot?: string | null;
  /** Returns false to keep the drawer open (what was staged cannot be applied yet and the body says why). */
  onApply: () => unknown;
  onClose: () => void;
  children: ReactNode;
}) {
  const helpProps = useSectionHelp(help);
  // the button that opened it, taken now: a browser that does not focus a button on a click leaves nothing to return to
  const [opener] = useState(() => (returnTo ? findSettingAction(returnTo) : null));
  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        className={cn("sm:max-w-[620px]", className)}
        {...(description ? {} : { "aria-describedby": undefined })}
        onKeyDown={(event) => {
          // Enter in a value's input is Apply, when Apply is allowed (as in a form)
          if (!isApplyingEnter(event)) return;
          event.preventDefault();
          if (!canApply) return;
          if (onApply() === false) return;
          onClose();
        }}
        onOpenAutoFocus={(event) => {
          // a drawer of radio choices opens on the one in force, so the arrow keys move from it (the first radio would wrap)
          const checked = (event.currentTarget as HTMLElement | null)?.querySelector<HTMLInputElement>('input[type="radio"]:checked');
          if (!checked) return;
          event.preventDefault();
          checked.focus();
        }}
        onCloseAutoFocus={(event) => {
          if (opener?.isConnected) {
            event.preventDefault();
            opener.focus();
          }
        }}
      >
        <SheetHeader className="gap-1 px-7 pt-6 pb-[18px] sm:px-7 sm:pt-6 sm:pb-[18px]">
          {eyebrow && <p className="font-mono text-[13px] tracking-[0.06em] text-primary uppercase">{eyebrow}</p>}
          <SheetTitle className="text-[24px] leading-[1.25] font-bold tracking-[-0.02em]">{title}</SheetTitle>
          {subtitle && <code className="block font-mono text-[12.5px] break-all text-muted-foreground">{subtitle}</code>}
          {description && <SheetDescription>{description}</SheetDescription>}
        </SheetHeader>
        <SheetBody {...helpProps} className="space-y-4 px-7 py-[22px] sm:px-7">{children}</SheetBody>
        <SheetFooter className="items-center justify-end gap-2.5 px-7 py-4 sm:px-7">
          {!canApply && whyNot && (
            <p role="status" className="mr-auto min-w-0 text-[13.5px] leading-snug text-muted-foreground">
              {whyNot}
            </p>
          )}
          <Button type="button" variant="outline" className="min-h-10 rounded-2xl px-4 text-[14.5px] font-semibold" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            className="min-h-10 rounded-2xl px-4 text-[14.5px] font-semibold"
            disabled={!canApply}
            onClick={() => {
              if (onApply() === false) return;
              onClose();
            }}
          >
            {applyLabel}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
