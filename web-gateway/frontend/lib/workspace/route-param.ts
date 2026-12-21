/**
 * Reading a dynamic route segment. Next hands a segment over still percent-encoded
 * (`%20`, not a space), so a page that prints it or looks it up decodes it first, and a
 * segment that is not valid encoding is a page that does not exist.
 */

/** The decoded segment, or null when it is not valid percent-encoding (`%E0%A4%A`). */
export function decodeSegment(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256 = /^[0-9a-f]{64}$/i;

/**
 * An id that is case-insensitive by nature, in the one case the gateway stores it: a job's id
 * is a UUID and a snapshot's is a SHA-256 hex digest, both written in lower case, and
 * `3D8B…` names the same thing as `3d8b…`. Anything else (a slug, a code version) is
 * returned unchanged: its case may matter.
 */
export function canonicalId(id: string): string {
  return UUID.test(id) || SHA256.test(id) ? id.toLowerCase() : id;
}
