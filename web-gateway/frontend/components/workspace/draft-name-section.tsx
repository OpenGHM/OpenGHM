"use client";

import { atNameLimit, clampName, MAX_NAME_LENGTH } from "@/lib/workspace/draft-state";
import { useId, type ReactNode } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { draftField } from "@/components/workspace/draft-field";
import { DraftSection, FIELD_HINT, FIELD_INPUT, FIELD_LABEL, HelpArea } from "@/components/workspace/draft-section";
import type { DraftField } from "@/lib/workspace/draft-state";

/** Under an empty Name: a nudge, not a rule (`submitProblems` has none for the
 *  name). Without one the draft is called by the name the header and the list
 *  generate for it, which says nothing about what it is. */
export const NAME_NUDGE = "Add a name so you can find this snapshot draft later.";

/** Under a name that is as long as a name may be: what typed past it does. */
export const NAME_LIMIT_NOTE = `A name is at most ${MAX_NAME_LENGTH} characters; anything longer is cut off.`;

function Frame({ bare, children }: { bare: boolean; children: ReactNode }) {
  return bare ? (
    <HelpArea section="about" className="space-y-4">
      {children}
    </HelpArea>
  ) : (
    <DraftSection title="Name and description" help="about">
      {children}
    </DraftSection>
  );
}

/**
 * The name and the description of the draft: a name input (with `NAME_NUDGE` while it is empty) and an
 * optional description, each with what the server said about it. A card of its own, or `bare` (the Run
 * panel is the card).
 */
export function DraftNameSection({
  name,
  description,
  serverErrors = {},
  onNameChange,
  onDescriptionChange,
  bare = false,
}: {
  name: string;
  description: string;
  serverErrors?: Partial<Record<DraftField, string>>;
  onNameChange: (name: string) => void;
  onDescriptionChange: (description: string) => void;
  bare?: boolean;
}) {
  const id = useId();
  return (
    <Frame bare={bare}>
      <div className="space-y-[7px]">
        <Label htmlFor={`${id}-name`} className={FIELD_LABEL}>
          Name
        </Label>
        <Input
          id={`${id}-name`}
          value={name}
          placeholder="e.g. Global 2000–2009 baseline"
          autoComplete="off"
          {...draftField("name")}
          className={FIELD_INPUT}
          aria-describedby={[serverErrors.name ? `${id}-name-error` : null, name.trim() ? null : `${id}-name-hint`, atNameLimit(name) ? `${id}-name-limit` : null].filter(Boolean).join(" ") || undefined}
          aria-invalid={serverErrors.name ? true : undefined}
          onChange={(e) => onNameChange(clampName(e.target.value))}
        />
        {!name.trim() && (
          <p id={`${id}-name-hint`} className={FIELD_HINT}>
            {NAME_NUDGE}
          </p>
        )}
        {atNameLimit(name) && (
          <p id={`${id}-name-limit`} role="status" className={FIELD_HINT}>
            {NAME_LIMIT_NOTE}
          </p>
        )}
        {serverErrors.name && (
          <p id={`${id}-name-error`} className="text-[13px] text-destructive">
            {serverErrors.name}
          </p>
        )}
      </div>
      <div className="space-y-[7px]">
        <Label htmlFor={`${id}-description`} className={FIELD_LABEL}>
          Description <span className="font-normal text-muted-foreground">(optional)</span>
        </Label>
        <textarea
          id={`${id}-description`}
          value={description}
          rows={3}
          placeholder="What is this snapshot draft for?"
          {...draftField("description")}
          aria-describedby={serverErrors.description ? `${id}-description-error` : undefined}
          aria-invalid={serverErrors.description ? true : undefined}
          onChange={(e) => onDescriptionChange(e.target.value)}
          className="w-full resize-y rounded-lg border-[1.5px] border-input bg-card px-3.5 py-3 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-4 focus-visible:ring-primary/12 aria-invalid:border-destructive md:text-[14px]"
        />
        {serverErrors.description && (
          <p id={`${id}-description-error`} className="text-[13px] text-destructive">
            {serverErrors.description}
          </p>
        )}
      </div>
    </Frame>
  );
}
