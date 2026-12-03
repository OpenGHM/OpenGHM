"use client";

import type { ReactNode, Ref } from "react";
import { Lock, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { revealsDraftField } from "@/components/workspace/draft-field";
import { useSectionHelp } from "@/components/workspace/wizard-help-context";
import { cn } from "@/lib/utils";
import type { DraftField } from "@/lib/workspace/draft-state";
import type { HelpSection } from "@/lib/workspace/wizard-help";

const PILL = "rounded-full px-2 py-0.5 text-xs leading-none font-semibold";

/** The attribute that names a row's action button, for a drawer to give focus back to it when it closes. */
const ACTION_ATTRIBUTE = "data-setting-action";

/** The action button of the row `id` (the Edit, Change or Choose that opens a drawer), when it is on the page. */
export function findSettingAction(id: string): HTMLElement | null {
  return (
    Array.from(document.querySelectorAll<HTMLElement>(`[${ACTION_ATTRIBUTE}]`)).find(
      (el) => el.getAttribute(ACTION_ATTRIBUTE) === id
    ) ?? null
  );
}

/**
 * The card the rows of a settings section sit in (ADR 0054): a list, one row under the other, divided by thin lines.
 * `label` names the list for a screen reader.
 */
export function SettingsCard({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ul aria-label={label} className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-card">
      {children}
    </ul>
  );
}

/** What a settings card holds that is no row: the choice between the forms of a block, above the rows it decides. */
export function SettingsCardNote({ children }: { children: ReactNode }) {
  return <li className="px-5 py-3">{children}</li>;
}

/** A small label beside a title or in place of a value: Required, Locked, Changed. */
export function RowPill({ tone, children }: { tone: "required" | "locked" | "changed" | "was"; children: ReactNode }) {
  return (
    <span
      className={cn(
        PILL,
        tone === "required" && "bg-warning/10 text-warning",
        tone === "locked" && "inline-flex items-center gap-1 bg-muted text-muted-foreground",
        tone === "changed" && "bg-primary/10 text-primary",
        tone === "was" && "bg-primary/10 text-primary"
      )}
    >
      {children}
    </span>
  );
}

export interface RowAction {
  /** "Edit", "Change" or "Choose". */
  label: string;
  onClick: () => void;
  /** Whether the drawer it opens is open. */
  expanded?: boolean;
  /** The draft fields whose controls are inside the drawer: an Edit or Fix link that wants one presses this button. */
  reveals?: readonly DraftField[];
  /** Choose is the one thing to do on a row that has no value yet. */
  primary?: boolean;
}

/**
 * One setting of a draft (ADR 0054): its title, its value as a person reads it, a small line under it ("Daily ·
 * mm/day · covers 2000–2015"), and on the right the one button that opens its drawer. Around that, what the draft
 * knows of it:
 * - `was` is what the snapshot had, once the draft changed it (a chip), with a Reset that takes it back;
 * - `state` "required" puts the Required mark where the value goes (nothing is chosen yet, and the run needs it),
 *   "locked" says why it cannot be edited yet and has no button;
 * - `note`, `warning` and `error` are one line each under it, in muted, warning and destructive colour.
 * `children` sits under the lines (a coverage bar). The row keeps its focus ring on the button, not on itself.
 */
export function SettingRow({
  id,
  title,
  value,
  mono = false,
  meta,
  was,
  changed = false,
  struck = false,
  state = null,
  lockedReason,
  requiredHint,
  note,
  warning,
  error,
  action,
  actionRef,
  trailing,
  onReset,
  dataPath,
  help,
  children,
}: {
  /** Names the row's button for `findSettingAction`; the init key path or the row's own name. */
  id: string;
  title: string;
  value?: ReactNode;
  mono?: boolean;
  meta?: ReactNode;
  was?: string | null;
  changed?: boolean;
  /** The title is struck through: a process the draft switched off. */
  struck?: boolean;
  state?: "required" | "locked" | null;
  lockedReason?: string;
  requiredHint?: string | null;
  note?: string | null;
  warning?: string | null;
  error?: string | null;
  action?: RowAction | null;
  actionRef?: Ref<HTMLButtonElement>;
  /** Another control after the button (the trash of a process). */
  trailing?: ReactNode;
  /** Takes the row back to the snapshot's value; the button shows while the draft changed it. */
  onReset?: (() => void) | null;
  /** `data-dataset-path`, `data-param-path` or the like, for what looks a row up by its key. */
  dataPath?: string;
  /** What the wizard's help panel shows while focus or the pointer is on the row. */
  help?: HelpSection;
  children?: ReactNode;
}) {
  const name = `${title}`;
  const helpProps = useSectionHelp(help);
  return (
    <li {...helpProps} data-setting-row={id} data-dataset-path={dataPath} data-changed={changed || undefined} className="px-5 py-4">
      <div className="grid gap-x-4 gap-y-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
        <div className="min-w-0 space-y-1">
          <p
            className={cn(
              "flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] leading-snug font-semibold text-muted-foreground",
              struck && "line-through"
            )}
          >
            {title}
            {changed && !was && <RowPill tone="changed">Changed</RowPill>}
          </p>
          {state === "locked" ? (
            <p className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <RowPill tone="locked">
                <Lock aria-hidden="true" className="size-3" />
                Locked
              </RowPill>
            </p>
          ) : state === "required" ? (
            <p className="text-sm font-semibold text-foreground">
              <RowPill tone="required">Required</RowPill>
            </p>
          ) : (
            <p
              className={cn(
                "flex flex-wrap items-center gap-x-2 gap-y-1 text-sm leading-snug font-semibold break-words text-foreground",
                mono && "font-mono"
              )}
            >
              <span className="min-w-0 break-words">{value}</span>
              {was && <RowPill tone="was">was {was}</RowPill>}
            </p>
          )}
          {state === "locked" && lockedReason && <p className="text-xs leading-normal text-muted-foreground">{lockedReason}</p>}
          {state === "required" && requiredHint && <p className="text-xs leading-normal text-muted-foreground">{requiredHint}</p>}
          {state !== "locked" && state !== "required" && meta && (
            <p className="text-xs leading-normal break-words text-muted-foreground">{meta}</p>
          )}
          {children}
          {warning && <p className="text-xs font-medium text-warning">{warning}</p>}
          {note && (
            <p role="status" className="text-xs leading-normal text-muted-foreground">
              {note}
            </p>
          )}
          {error && <p className="text-xs text-destructive">{error}</p>}
        </div>
        {(action || onReset || trailing) && (
          <div className="flex items-center gap-1.5 sm:justify-end">
            {onReset && (
              <button
                type="button"
                aria-label={`Reset ${name}`}
                title="Back to the snapshot's value"
                onClick={onReset}
                className="inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-semibold text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 motion-reduce:transition-none sm:min-h-8"
              >
                <RotateCcw aria-hidden="true" className="size-3.5" />
                Reset
              </button>
            )}
            {action && (
              <Button
                ref={actionRef}
                type="button"
                variant={action.primary ? "default" : "outline"}
                size="sm"
                aria-label={`${action.label} ${name}`}
                aria-haspopup="dialog"
                aria-expanded={action.expanded ?? false}
                {...{ [ACTION_ATTRIBUTE]: id }}
                {...(action.reveals ? revealsDraftField(...action.reveals) : {})}
                className="min-h-10 sm:min-h-8"
                onClick={action.onClick}
              >
                {action.label}
              </Button>
            )}
            {trailing}
          </div>
        )}
      </div>
    </li>
  );
}
