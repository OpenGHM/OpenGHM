"use client";

import { useState, type ReactNode } from "react";
import { FileOutput, RotateCcw, Trash2, Undo2 } from "lucide-react";
import { revealsDraftField } from "@/components/workspace/draft-field";
import { useSectionHelp } from "@/components/workspace/wizard-help-context";
import { ProcessSettingsDrawer } from "@/components/workspace/processes/process-settings-drawer";
import {
  hasProcessSettings,
  processNodes,
} from "@/components/workspace/processes/process-fields";
import type { ProcessCtx } from "@/components/workspace/processes/process-context";
import { cn } from "@/lib/utils";
import {
  forkPaths,
  forksIfChanged,
  withoutForks,
} from "@/lib/workspace/dataset-forks";
import {
  changedBelow,
  isSwitchedOn,
  pathsBelow,
  resetModule,
  resetPath,
  switchOffModule,
  type CustomParams,
  type ParamModule,
} from "@/lib/workspace/model-parameters";
import {
  firstSentence,
  ownDatasetField,
  processValue,
  type ProcessEntry,
} from "@/lib/workspace/process-list";

/** The id that names a process row's Edit button, for the drawer to give focus back to it. */
export const processRowId = (id: string): string => `process:${id}`;

const FOCUS =
  "outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50";

/**
 * The trash button of a process tile: switches it off. Greyed out while an output variable keeps it on (the backend
 * refuses the switch-off then), with the reason in a tooltip on hover: the process goes off by removing the output.
 */
export function ProcessTrash({
  name,
  reason,
  disabled,
  onClick,
}: {
  name: string;
  /** Why it cannot be switched off; null when it can. */
  reason: string | null;
  disabled?: boolean;
  onClick: () => void;
}) {
  const locked = reason !== null;
  return (
    <span className="group/trash relative mr-2.5 flex shrink-0 items-center self-center">
      <button
        type="button"
        aria-label={`Switch off ${name}`}
        disabled={disabled || locked}
        title={locked ? undefined : "Switch off"}
        className={cn(
          "grid h-8 w-10 place-items-center rounded-lg text-muted-foreground transition-colors motion-reduce:transition-none",
          FOCUS,
          locked
            ? "cursor-not-allowed bg-[#fafbfc] text-[#c3cdd4]"
            : "hover:bg-destructive/10 hover:text-destructive disabled:opacity-50",
        )}
        onClick={onClick}
      >
        <Trash2 aria-hidden="true" className="size-4" />
      </button>
      {locked && (
        <span
          role="tooltip"
          className="pointer-events-none absolute top-[calc(100%+10px)] right-0 z-10 hidden w-[250px] rounded-[10px] bg-foreground px-[11px] py-[9px] text-left text-[13px] leading-[1.45] font-medium text-white shadow-[0_8px_24px_rgba(16,40,58,0.18)] group-hover/trash:block"
        >
          <span
            aria-hidden="true"
            className="absolute -top-[5px] right-[21px] size-2.5 rotate-45 bg-foreground"
          />
          <span className="relative">{reason}</span>
        </span>
      )}
    </span>
  );
}

/** The names the badge spells out before "+N more"; the title has them all. */
const BADGE_NAMES = 2;

/** "From an output: streamAge": the badge that says why a process is on. A long list is cut to a few names and "+N more" (the title has them all), and the badge shrinks and truncates rather than widen the row. */
function OutputBadge({ names }: { names: readonly string[] }) {
  const shown = names.slice(0, BADGE_NAMES).join(", ");
  const rest = names.length - BADGE_NAMES;
  const full = names.join(", ");
  return (
    <span
      title={`From an output: ${full}`}
      className="mt-0.5 inline-flex max-w-full min-w-0 items-center gap-[5px] rounded-full bg-primary/[0.12] px-2 py-px text-[12px] font-[650] text-secondary-foreground"
    >
      <FileOutput aria-hidden="true" className="size-[11px] shrink-0" />
      <span className="truncate">
        From an output: {shown}
        {rest > 0 && ` +${rest} more`}
      </span>
    </span>
  );
}

const MAIN =
  "flex min-w-0 flex-1 items-center gap-2.5 rounded-l-xl py-[9px] pr-1.5 pl-3.5 text-left text-foreground";
const NAME = "truncate text-sm leading-snug font-semibold";
const SUB = "truncate text-[13.5px] leading-snug text-muted-foreground";

/** One tile: a green dot, the name over a line, and what follows (Reset, the trash). `main` is the part that opens it. */
function Tile({
  id,
  dataPath,
  changed,
  off,
  title,
  main,
  below,
  children,
}: {
  id: string;
  dataPath?: string;
  changed?: boolean;
  off?: boolean;
  title?: string;
  main: ReactNode;
  below?: ReactNode;
  children?: ReactNode;
}) {
  const helpProps = useSectionHelp("rivers");
  return (
    <li
      {...helpProps}
      data-setting-row={id}
      data-dataset-path={dataPath}
      data-changed={changed || undefined}
      title={title}
      className={cn(
        "flex flex-col rounded-xl border border-border bg-card",
        off &&
          "border-dashed bg-[repeating-linear-gradient(135deg,#fafbfc_0_8px,#f3f5f7_8px_16px)]",
      )}
    >
      <div className="flex min-h-[56px] items-stretch">
        {main}
        {children}
      </div>
      {below}
    </li>
  );
}

const Dot = ({ off }: { off?: boolean }) => (
  <span
    aria-hidden="true"
    className={cn(
      "size-2 shrink-0 rounded-full",
      off ? "bg-[#b7c4cc]" : "bg-success",
    )}
  />
);

/** The new `custom_params` after a process is taken out: what is set below it goes, and the copies of its datasets. */
function without(
  ctx: ProcessCtx,
  custom: CustomParams | null,
  mod: ParamModule,
) {
  const below = pathsBelow(mod);
  if (forkPaths(ctx.forks).some((path) => below.includes(path)))
    ctx.update(custom, withoutForks(ctx.forks, below));
  else ctx.update(custom);
}

/** What keeps a process on, as a sentence for the greyed trash. */
const lockReason = (names: readonly string[]): string =>
  `On because ${names.join(", ")} ${names.length === 1 ? "is an output" : "are outputs"}. Remove ${
    names.length === 1 ? "it" : "them"
  } in Outputs to switch this off.`;

/** A process the snapshot had on and the draft switched off: its tile stays, struck through, with Undo. */
function SwitchedOffRow({
  entry,
  ctx,
}: {
  entry: ProcessEntry;
  ctx: ProcessCtx;
}) {
  const mod = entry.mod as ParamModule;
  return (
    <Tile
      id={processRowId(entry.id)}
      dataPath={mod.path}
      off
      changed
      title="Its settings leave the init when the draft is saved."
      main={
        <div className={MAIN}>
          <Dot off />
          <div className="min-w-0">
            <p
              className={cn(
                NAME,
                "text-muted-foreground line-through decoration-[rgba(93,109,121,0.5)]",
              )}
            >
              {entry.name}
            </p>
            <p className={SUB}>Off · was on in the snapshot</p>
          </div>
        </div>
      }
    >
      <button
        type="button"
        aria-label={`Undo turning off ${entry.name}`}
        className={cn(
          "mr-3 inline-flex min-h-8 items-center gap-1.5 self-center rounded-full border border-border bg-card px-3 text-[13.5px] font-semibold text-primary",
          FOCUS,
        )}
        onClick={() => ctx.update(resetPath(ctx.custom, mod.path))}
      >
        <Undo2 aria-hidden="true" className="size-3.5" />
        Undo
      </button>
    </Tile>
  );
}

/** A process that an output variable turns on and the draft lists one for: no switch, no key of its own. */
function DerivedRow({ entry, ctx }: { entry: ProcessEntry; ctx: ProcessCtx }) {
  const names = entry.lockedBy;
  return (
    <Tile
      id={processRowId(entry.id)}
      main={
        <button
          type="button"
          aria-label="Go to Outputs"
          className={cn(MAIN, FOCUS, "hover:[&_p:first-child]:text-primary")}
          onClick={ctx.onChooseOutputs}
        >
          <Dot />
          <div className="min-w-0 flex-1">
            <p className={NAME}>{entry.name}</p>
            {entry.cancelled ? (
              <p className="mt-0.5 text-[13px] leading-snug text-warning">
                Not running: {entry.cancelled}, so WBM cancels it and drops {names.join(", ")}.
              </p>
            ) : (
              <OutputBadge names={names} />
            )}
          </div>
        </button>
      }
    >
      <ProcessTrash
        name={entry.name}
        reason={lockReason(names)}
        onClick={() => undefined}
      />
    </Tile>
  );
}

/**
 * A process that is on, as a row (ADR 0055): its name, the dataset it reads, a line on what it simulates, a "was" mark and
 * Reset once the draft changes something of it, a message from the backend, Edit (its drawer, when it has settings) and the
 * trash that switches it off. A process the draft switched on is taken out with the trash as a Reset; one the snapshot
 * has on is switched off (`""` on its key). While an output variable keeps it on the trash is greyed, with the reason.
 */
export function ProcessRow({
  entry,
  ctx,
}: {
  entry: ProcessEntry;
  ctx: ProcessCtx;
}) {
  const [open, setOpen] = useState(false);
  if (entry.state === "switched_off")
    return <SwitchedOffRow entry={entry} ctx={ctx} />;
  if (!entry.mod) return <DerivedRow entry={entry} ctx={ctx} />;
  const mod = entry.mod;
  const id = processRowId(entry.id);
  const switchedOn = isSwitchedOn(mod, ctx.custom, ctx.opened);
  const own = switchedOn || mod.state === "on" ? ownDatasetField(mod) : null;
  const ownShown =
    own !== null && (switchedOn || mod.candidates?.[0]?.kind !== "block")
      ? own
      : null;
  const nodes = processNodes(
    mod,
    ctx.tree,
    ctx.custom,
    ctx.errors,
    ctx.coefficients,
  );
  const editable = hasProcessSettings(nodes, ownShown);
  const changedKeys = changedBelow(mod, ctx.custom, ctx.forks);
  const messages = pathsBelow(mod).flatMap((path) =>
    ctx.errors[path] ? [ctx.errors[path]] : [],
  );
  const lock = entry.lockedBy.length > 0 ? lockReason(entry.lockedBy) : null;
  const trash = () => {
    if (switchedOn) {
      ctx.setOpened(mod.path, false);
      without(ctx, resetModule(ctx.custom, mod), mod);
    } else {
      without(ctx, switchOffModule(ctx.custom, mod), mod);
    }
  };
  const canSwitchOff = switchedOn || mod.switch_off;
  const value =
    processValue(mod, ctx.custom) ?? (switchedOn ? "Switched on" : "On");
  const changed = !ctx.fromCode && (switchedOn || changedKeys.length > 0);
  const resettable = !ctx.fromCode && !switchedOn && changedKeys.length > 0;
  const text = (
    <>
      <Dot />
      <div className="min-w-0 flex-1">
        <p className={cn(NAME, "flex items-center gap-2")}>
          <span className="truncate">{entry.name}</span>
          {changed && (
            <span className="shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-[12px] leading-none font-semibold text-primary">
              Changed
            </span>
          )}
        </p>
        {lock ? (
          <OutputBadge names={entry.lockedBy} />
        ) : (
          <p className={SUB}>{value}</p>
        )}
      </div>
    </>
  );
  return (
    <>
      <Tile
        id={id}
        dataPath={mod.path}
        changed={changed}
        title={firstSentence(entry.doc) || undefined}
        main={
          editable ? (
            <button
              type="button"
              aria-label={`Edit ${entry.name}`}
              aria-haspopup="dialog"
              aria-expanded={open}
              data-setting-action={id}
              {...revealsDraftField("custom")}
              className={cn(
                MAIN,
                FOCUS,
                "hover:[&_p:first-child]:text-primary",
              )}
              onClick={() => setOpen(true)}
            >
              {text}
            </button>
          ) : (
            <div className={MAIN}>{text}</div>
          )
        }
        below={
          messages.length > 0 ? (
            <p className="px-3.5 pb-2.5 text-[13px] text-destructive">
              {messages.join(" ")}
            </p>
          ) : null
        }
      >
        {resettable && (
          <button
            type="button"
            aria-label={`Reset ${entry.name}`}
            title="Back to the snapshot's value"
            onClick={() => without(ctx, resetModule(ctx.custom, mod), mod)}
            className={cn(
              "mr-1 inline-flex min-h-8 shrink-0 items-center gap-1.5 self-center rounded-lg px-2 text-[13.5px] font-semibold text-muted-foreground hover:bg-muted hover:text-foreground",
              FOCUS,
            )}
          >
            <RotateCcw aria-hidden="true" className="size-3.5" />
            Reset
          </button>
        )}
        {canSwitchOff && (
          <ProcessTrash
            name={entry.name}
            reason={lock}
            disabled={ctx.disabled}
            onClick={trash}
          />
        )}
      </Tile>
      {open && (
        <ProcessSettingsDrawer
          mod={mod}
          nodes={nodes}
          own={ownShown}
          eyebrow="Processes"
          returnTo={id}
          ctx={{
            tree: ctx.tree,
            custom: ctx.custom,
            forks: ctx.forks,
            datasetId: ctx.datasetId,
            errors: ctx.errors,
          }}
          onApply={(custom, forks) =>
            ctx.update(custom, forksIfChanged(ctx.forks, forks))
          }
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
