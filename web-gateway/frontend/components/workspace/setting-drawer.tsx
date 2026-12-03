"use client";

import { useState, type ReactNode } from "react";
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
import { useSectionHelp } from "@/components/workspace/wizard-help-context";
import type { HelpSection } from "@/lib/workspace/wizard-help";

/**
 * The drawer a setting is edited in (ADR 0054): a panel over the right edge with the section's name above the
 * setting's title, a scrolling body, and a footer that stays in view with Cancel and Apply. What is done in the body is
 * the caller's to hold until Apply: `onApply` is the only thing that changes the draft, and closing the drawer (Cancel,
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
  canApply = true,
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
  /** Apply has nothing to do until something is staged. */
  canApply?: boolean;
  onApply: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  const helpProps = useSectionHelp(help);
  // the button that opened it, taken now: a browser that does not focus a button on a click leaves nothing to return to
  const [opener] = useState(() => (returnTo ? findSettingAction(returnTo) : null));
  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        className="sm:max-w-xl"
        {...(description ? {} : { "aria-describedby": undefined })}
        onCloseAutoFocus={(event) => {
          if (opener?.isConnected) {
            event.preventDefault();
            opener.focus();
          }
        }}
      >
        <SheetHeader>
          {eyebrow && <p className="text-xs font-semibold tracking-wide text-primary uppercase">{eyebrow}</p>}
          <SheetTitle className="text-[18px] font-[650] tracking-[-0.02em]">{title}</SheetTitle>
          {subtitle && <code className="block font-mono text-xs break-all text-muted-foreground">{subtitle}</code>}
          {description && <SheetDescription>{description}</SheetDescription>}
        </SheetHeader>
        <SheetBody {...helpProps} className="space-y-4">{children}</SheetBody>
        <SheetFooter className="justify-end">
          <Button type="button" variant="outline" className="min-h-10" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            className="min-h-10"
            disabled={!canApply}
            onClick={() => {
              onApply();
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
