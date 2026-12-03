"use client";

import { useState } from "react";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SettingRow } from "@/components/workspace/setting-row";
import { ProcessSettingsDrawer } from "@/components/workspace/processes/process-settings-drawer";
import { hasProcessSettings, processNodes } from "@/components/workspace/processes/process-fields";
import type { ProcessCtx } from "@/components/workspace/processes/process-context";
import { cn } from "@/lib/utils";
import { forkPaths, forksIfChanged, withoutForks } from "@/lib/workspace/dataset-forks";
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
import { firstSentence, ownDatasetField, processValue, type ProcessEntry } from "@/lib/workspace/process-list";

/** The id that names a process row's Edit button, for the drawer to give focus back to it. */
export const processRowId = (id: string): string => `process:${id}`;

const BUTTON = "min-h-10 sm:min-h-8";

/**
 * The trash button of a process row: switches it off. Greyed out, with the reason beside it in the row, while an output
 * variable keeps it on (the backend refuses the switch-off then): the process goes off by removing the output.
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
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      aria-label={`Switch off ${name}`}
      disabled={disabled || reason !== null}
      title={reason ?? "Switch off"}
      className={cn(BUTTON, "px-2.5")}
      onClick={onClick}
    >
      <Trash2 aria-hidden="true" className="size-4" />
    </Button>
  );
}

/** The new `custom_params` after a process is taken out: what is set below it goes, and the copies of its datasets. */
function without(ctx: ProcessCtx, custom: CustomParams | null, mod: ParamModule) {
  const below = pathsBelow(mod);
  if (forkPaths(ctx.forks).some((path) => below.includes(path))) ctx.update(custom, withoutForks(ctx.forks, below));
  else ctx.update(custom);
}

/** What keeps a process on, as a sentence for the greyed trash. */
const lockReason = (names: readonly string[]): string =>
  `On because ${names.join(", ")} ${names.length === 1 ? "is an output" : "are outputs"}. Remove ${
    names.length === 1 ? "it" : "them"
  } in Outputs to switch this off.`;

/** A process the snapshot had on and the draft switched off: its row stays, struck through, with Undo. */
function SwitchedOffRow({ entry, ctx }: { entry: ProcessEntry; ctx: ProcessCtx }) {
  const mod = entry.mod as ParamModule;
  return (
    <SettingRow
      id={processRowId(entry.id)}
      dataPath={mod.path}
      help="rivers"
      title={entry.name}
      struck
      value="Off"
      meta="Was on in the snapshot. Its settings leave the init when the draft is saved."
      changed
      trailing={
        <Button type="button" variant="outline" size="sm" className={BUTTON} onClick={() => ctx.update(resetPath(ctx.custom, mod.path))}>
          Undo
        </Button>
      }
    />
  );
}

/** A process that an output variable turns on and the draft lists one for: no switch, no key of its own. */
function DerivedRow({ entry, ctx }: { entry: ProcessEntry; ctx: ProcessCtx }) {
  const names = entry.lockedBy;
  return (
    <SettingRow
      id={processRowId(entry.id)}
      help="rivers"
      title={entry.name}
      value="On"
      meta={`On because ${names.join(", ")} ${names.length === 1 ? "is an output" : "are outputs"}`}
      note={`Remove ${names.length === 1 ? "it" : "them"} in Outputs to switch this off.`}
      trailing={<ProcessTrash name={entry.name} reason={lockReason(names)} onClick={() => undefined} />}
    >
      <Button type="button" variant="ghost" size="sm" className={cn(BUTTON, "-ml-2.5")} onClick={ctx.onChooseOutputs}>
        Go to Outputs
      </Button>
    </SettingRow>
  );
}

/**
 * A process that is on, as a row (ADR 0055): its name, the dataset it reads, a line on what it simulates, a "was" mark and
 * Reset once the draft changes something of it, a message from the backend, Edit (its drawer, when it has settings) and the
 * trash that switches it off. A process the draft switched on is taken out with the trash as a Reset; one the snapshot
 * has on is switched off (`""` on its key). While an output variable keeps it on the trash is greyed, with the reason.
 */
export function ProcessRow({ entry, ctx }: { entry: ProcessEntry; ctx: ProcessCtx }) {
  const [open, setOpen] = useState(false);
  if (entry.state === "switched_off") return <SwitchedOffRow entry={entry} ctx={ctx} />;
  if (!entry.mod) return <DerivedRow entry={entry} ctx={ctx} />;
  const mod = entry.mod;
  const id = processRowId(entry.id);
  const switchedOn = isSwitchedOn(mod, ctx.custom, ctx.opened);
  const own = switchedOn || mod.state === "on" ? ownDatasetField(mod) : null;
  const ownShown = own !== null && (switchedOn || mod.candidates?.[0]?.kind !== "block") ? own : null;
  const nodes = processNodes(mod, ctx.tree, ctx.custom, ctx.errors, ctx.coefficients);
  const editable = hasProcessSettings(nodes, ownShown);
  const changedKeys = changedBelow(mod, ctx.custom, ctx.forks);
  const messages = pathsBelow(mod).flatMap((path) => (ctx.errors[path] ? [ctx.errors[path]] : []));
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
  return (
    <>
      <SettingRow
        id={id}
        dataPath={mod.path}
        help="rivers"
        title={entry.name}
        value={processValue(mod, ctx.custom) ?? (switchedOn ? "Switched on" : "On")}
        meta={firstSentence(entry.doc)}
        changed={!ctx.fromCode && (switchedOn || changedKeys.length > 0)}
        error={messages.length > 0 ? messages.join(" ") : null}
        note={lock}
        action={editable ? { label: "Edit", onClick: () => setOpen(true), expanded: open, reveals: ["custom"] } : null}
        onReset={!ctx.fromCode && !switchedOn && changedKeys.length > 0 ? () => without(ctx, resetModule(ctx.custom, mod), mod) : null}
        trailing={
          canSwitchOff ? <ProcessTrash name={entry.name} reason={lock} disabled={ctx.disabled} onClick={trash} /> : null
        }
      />
      {open && (
        <ProcessSettingsDrawer
          mod={mod}
          nodes={nodes}
          own={ownShown}
          eyebrow="Processes"
          returnTo={id}
          ctx={{ tree: ctx.tree, custom: ctx.custom, forks: ctx.forks, datasetId: ctx.datasetId, errors: ctx.errors }}
          onApply={(custom, forks) => ctx.update(custom, forksIfChanged(ctx.forks, forks))}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
