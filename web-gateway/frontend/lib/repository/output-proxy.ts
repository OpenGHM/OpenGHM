/** Shared by the output proxy routes under `app/api/repository/datasets/[id]/output`. */

/** A snapshot id is a SHA-256 in hex. Anything else is not one, and the backend is not asked. */
export const SNAPSHOT_ID = /^[0-9a-f]{64}$/;

/** A model input's id has the same form. */
export const MODEL_INPUT_ID = SNAPSHOT_ID;

/** The 401 of a proxy route with no usable token: "sign in" for a visitor who never signed in, "expired" for a dead session. */
export function signInRefusal(hadSession: boolean): Response {
  return hadSession
    ? proxyRefusal(401, "session_expired", "Your session has expired. Sign in again.")
    : proxyRefusal(401, "not_signed_in", "Sign in to see this.");
}

export function proxyRefusal(status: number, code: string, message: string): Response {
  return Response.json({ code, message }, { status, headers: { "Cache-Control": "no-store" } });
}
