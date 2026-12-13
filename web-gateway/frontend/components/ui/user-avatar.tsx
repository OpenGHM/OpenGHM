const COLORS = [
  "bg-violet-500",
  "bg-blue-500",
  "bg-emerald-500",
  "bg-rose-500",
  "bg-amber-500",
  "bg-cyan-500",
  "bg-fuchsia-500",
];

/** The first letters of the first two words of a name. Whole characters, not UTF-16 units, so an
 *  emoji or a rare ideograph is not cut into half a surrogate pair; blank words (two spaces in a row)
 *  do not use up one of the two places. */
export function initialsOf(display: string): string {
  return display
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => Array.from(w)[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();
}

export function UserAvatar({
  name,
  email,
  className = "h-7 w-7 text-xs",
  tone = "varied",
}: {
  name?: string | null;
  email?: string | null;
  className?: string;
  /** `varied` picks a colour per user; `brand` is always the primary colour (the header). */
  tone?: "varied" | "brand";
}) {
  const display = name ?? email ?? "?";
  const initials = initialsOf(display);

  const bg = tone === "brand" ? "bg-primary" : COLORS[display.charCodeAt(0) % COLORS.length];

  return (
    <span
      className={`inline-flex items-center justify-center rounded-full font-semibold text-white ${bg} ${className}`}
    >
      {initials}
    </span>
  );
}
