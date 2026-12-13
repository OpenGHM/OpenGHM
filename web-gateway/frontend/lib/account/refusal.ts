/**
 * The sentence for what the backend refused, from an Axios error. FastAPI's
 * `detail` is a string for a refusal a route raises itself, and a list of
 * `{ loc, msg }` when the request body failed validation (422): rendering that
 * list as React text throws, which took the whole profile page down for a name
 * of 101 characters.
 */
export function refusalMessage(error: unknown, fallback: string): string {
  const detail = (error as { response?: { data?: { detail?: unknown } } } | null)?.response?.data
    ?.detail;
  if (typeof detail === "string" && detail.trim()) return detail;
  if (Array.isArray(detail)) {
    for (const item of detail) {
      const { msg, loc } = (item ?? {}) as { msg?: unknown; loc?: unknown };
      if (typeof msg !== "string" || !msg.trim()) continue;
      const field = Array.isArray(loc) ? loc[loc.length - 1] : undefined;
      const sentence = msg.trim().replace(/^./, (c) => c.toUpperCase());
      const named =
        typeof field === "string" && !sentence.toLowerCase().startsWith(field.toLowerCase())
          ? `${field.charAt(0).toUpperCase()}${field.slice(1)}: ${msg.trim()}`
          : sentence;
      return /[.!?]$/.test(named) ? named : `${named}.`;
    }
  }
  const message = (detail as { message?: unknown } | null)?.message;
  if (typeof message === "string" && message.trim()) return message;
  return fallback;
}
