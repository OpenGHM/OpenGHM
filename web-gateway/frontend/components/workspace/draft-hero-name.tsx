"use client";

import { useId, useRef, useState } from "react";
import { Pencil } from "lucide-react";
import { NAME_NUDGE } from "@/components/workspace/draft-name-section";
import { draftField } from "@/components/workspace/draft-field";

/**
 * The draft's name in the band, as the title: a pencil beside it turns it into a box (ADR 0056). Typing changes the
 * draft's name as the Run panel's Name field does (the two show one value); Enter or leaving the box keeps it, Escape
 * puts back what the name was when the box opened. An empty name is allowed, with the same nudge the Run panel gives,
 * and the band then shows the name the list generates (`shown`).
 */
export function HeroName({
  shown,
  value,
  onChange,
}: {
  /** What the band calls the draft: the name, or the one generated for an unnamed draft. */
  shown: string;
  /** The name as it is typed (empty for an unnamed draft). */
  value: string;
  onChange: (name: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const before = useRef(value);
  const pencil = useRef<HTMLButtonElement>(null);
  const hintId = useId();

  const finish = () => {
    setEditing(false);
    // the box is gone: focus goes back to the pencil that opened it
    queueMicrotask(() => pencil.current?.focus());
  };

  if (editing) {
    return (
      <span className="block min-w-0">
        <input
          autoFocus
          value={value}
          aria-label="Name of the snapshot draft"
          aria-describedby={value.trim() ? undefined : hintId}
          placeholder="Name this snapshot draft"
          autoComplete="off"
          {...draftField("name")}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => onChange(e.target.value)}
          onBlur={() => setEditing(false)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              finish();
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              onChange(before.current);
              finish();
            }
          }}
          className="w-full min-w-0 rounded-lg border border-white/30 bg-white/10 px-3 py-1 text-[length:inherit] leading-[inherit] font-[inherit] tracking-[inherit] text-white outline-none placeholder:text-hero-faint focus-visible:ring-2 focus-visible:ring-hero-eyebrow"
        />
        {!value.trim() && (
          <span id={hintId} className="mt-1 block text-sm font-normal tracking-normal text-hero-foreground-muted">
            {NAME_NUDGE}
          </span>
        )}
      </span>
    );
  }
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span title={shown} className="min-w-0 truncate">
        {shown}
      </span>
      <button
        ref={pencil}
        type="button"
        aria-label="Rename"
        title="Rename"
        onClick={() => {
          before.current = value;
          setEditing(true);
        }}
        className="inline-flex size-10 shrink-0 items-center justify-center rounded-lg text-hero-foreground-muted outline-none hover:bg-white/10 hover:text-white focus-visible:ring-2 focus-visible:ring-hero-eyebrow sm:size-9"
      >
        <Pencil className="size-4" aria-hidden="true" />
      </button>
    </span>
  );
}
