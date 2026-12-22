"use client";

import { useRef, useState } from "react";
import { Pencil } from "lucide-react";
import { draftField } from "@/components/workspace/draft-field";
import { MAX_DESCRIPTION_LENGTH } from "@/lib/workspace/draft-state";

/**
 * The draft's description under its name in the band, edited in place like the name (`HeroName`): muted text with a
 * pencil, or an "Add a description" link while it is empty. Typing changes the draft's description; Cmd/Ctrl+Enter
 * or leaving the box keeps it, Escape puts back what it was when the box opened. Enter alone is a new line.
 */
export function HeroDescription({
  value,
  onChange,
  error = null,
}: {
  value: string;
  onChange: (description: string) => void;
  /** What the server said about the description it did not take; shown under it until it changes. */
  error?: string | null;
}) {
  const problem = error ? error.replace(/^Value error,\s*/, "") : null;
  return (
    <>
      <DescriptionBox value={value} onChange={onChange} />
      {problem && (
        <p role="alert" className="text-sm text-hero-error">
          {problem}
        </p>
      )}
    </>
  );
}

function DescriptionBox({ value, onChange }: { value: string; onChange: (description: string) => void }) {
  const [editing, setEditing] = useState(false);
  const before = useRef(value);
  const opener = useRef<HTMLButtonElement>(null);

  const open = () => {
    before.current = value;
    setEditing(true);
  };
  const finish = () => {
    setEditing(false);
    queueMicrotask(() => opener.current?.focus());
  };

  if (editing) {
    return (
      <textarea
        autoFocus
        rows={3}
        value={value}
        maxLength={MAX_DESCRIPTION_LENGTH}
        aria-label="Description of the snapshot draft"
        placeholder="What is this snapshot draft for?"
        {...draftField("description")}
        onFocus={(e) => e.currentTarget.setSelectionRange(e.currentTarget.value.length, e.currentTarget.value.length)}
        onChange={(e) => onChange(e.target.value)}
        onBlur={() => setEditing(false)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            finish();
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onChange(before.current);
            finish();
          }
        }}
        className="block w-full max-w-[760px] resize-y rounded-lg border border-white/30 bg-white/10 px-3 py-2 text-[14.5px] leading-snug text-white outline-none placeholder:text-hero-faint focus-visible:ring-2 focus-visible:ring-hero-eyebrow"
      />
    );
  }
  if (!value.trim()) {
    return (
      <button
        ref={opener}
        {...draftField("description")}
        type="button"
        onClick={open}
        className="inline-flex min-h-8 w-fit items-center gap-1.5 rounded-md text-[14.5px] text-white/70 underline-offset-2 outline-none hover:text-white hover:underline focus-visible:ring-2 focus-visible:ring-hero-eyebrow"
      >
        <Pencil className="size-3.5" aria-hidden="true" />
        Add a description
      </button>
    );
  }
  return (
    <div className="flex min-w-0 max-w-[760px] items-start gap-1.5">
      {/* Six lines at most: a description may be 10,000 characters, and a long one must not push the settings off the
          screen. The pencil opens all of it. */}
      <p className="line-clamp-6 min-w-0 py-1.5 text-[14.5px] leading-snug whitespace-pre-line text-white/70 [overflow-wrap:anywhere]">
        {value}
      </p>
      <button
        ref={opener}
        {...draftField("description")}
        type="button"
        aria-label="Edit description"
        title="Edit description"
        onClick={open}
        className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-white/70 outline-none hover:bg-white/10 hover:text-white focus-visible:ring-2 focus-visible:ring-hero-eyebrow"
      >
        <Pencil className="size-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}
