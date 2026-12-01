import { ArrowLeft, ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * The wizard's bar along the bottom of a step: Back, which step this is ("Model,
 * step 4 of 6"), whether the draft is saved, the Save button and Next. A step
 * can be long, and its strip and buttons are far from where a person is reading,
 * so these stay in reach.
 *
 * It is `sticky` at the end of the page rather than fixed: it keeps to the
 * bottom of the window while the step is longer than the window and sits in its
 * own place, above the footer, once the step ends, so it never covers content.
 * It has Back only where there is a step before (the first step has none) and
 * Next only where there is one after (Review has none; it submits).
 * `nextBlock` is the visible reason Next is off.
 */
export function WizardBar({
  label,
  position,
  status,
  save,
  onBack,
  onNext,
  disabled = false,
  nextBlock = null,
}: {
  /** The step's name. */
  label: string;
  /** "step 4 of 6". */
  position: string;
  /** Where saving stands: `SaveStatus` or `NewDraftStatus`, on a light surface. */
  status: React.ReactNode;
  /** The Save button, from the wizard (it owns what Save does). */
  save: React.ReactNode;
  onBack?: () => void;
  onNext?: () => void;
  /** A submit is under way: Back is off. */
  disabled?: boolean;
  /** Why Next is off, when it is. */
  nextBlock?: string | null;
}) {
  return (
    <div role="region" aria-label="Steps and saving" className="sticky bottom-0 z-30 border-t bg-card text-card-foreground">
      <div className="mx-auto flex w-full max-w-[1360px] flex-col gap-1 px-4 py-2.5 sm:px-7">
        {nextBlock && (
          <p id="draft-next-blocked" className="text-xs text-destructive sm:text-right">
            {nextBlock}
          </p>
        )}
        <div className="flex items-center gap-3">
          {onBack && (
            <Button type="button" variant="outline" disabled={disabled} onClick={onBack} className="min-h-10 max-sm:px-2.5">
              <ArrowLeft aria-hidden="true" />
              <span className="sr-only sm:not-sr-only">Back</span>
            </Button>
          )}
          <div className="min-w-0 flex-1 leading-tight">
            <p title={`${label}, ${position}`} className="truncate text-sm font-semibold text-foreground">
              {label}, {position}
            </p>
            {status}
          </div>
          {save}
          {onNext && (
            <Button
              type="button"
              disabled={nextBlock !== null}
              aria-describedby={nextBlock ? "draft-next-blocked" : undefined}
              onClick={onNext}
              className="min-h-10"
            >
              Next
              <ArrowRight aria-hidden="true" />
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
