"use client";

/**
 * A switch: the checkbox is the switch itself, laid transparent over its own track (as in the
 * 0/1 flags of a field row), so it keeps its role, focus and label. The checkbox is 40 px tall
 * so it can be tapped; the track is 24.
 */
export function SwitchBox({
  checked,
  disabled,
  onChange,
  ...aria
}: {
  checked: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
  "aria-label"?: string;
}) {
  return (
    <span className="relative h-6 w-10 shrink-0">
      <input
        type="checkbox"
        role="switch"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="peer absolute -top-2 left-0 z-10 m-0 h-10 w-10 cursor-pointer opacity-0 disabled:cursor-not-allowed"
        {...aria}
      />
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 rounded-full bg-input transition-colors peer-checked:bg-primary peer-focus-visible:ring-[3px] peer-focus-visible:ring-ring/50 peer-disabled:opacity-50 peer-checked:[&>span]:translate-x-4"
      >
        <span className="absolute top-[3px] left-[3px] size-[18px] rounded-full bg-white shadow-xs transition-transform motion-reduce:transition-none" />
      </span>
    </span>
  );
}
