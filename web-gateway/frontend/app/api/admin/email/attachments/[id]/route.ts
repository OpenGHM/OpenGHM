import { auth } from "@/lib/auth";
import { BACKEND_URL, getBackendAuth } from "@/lib/api-client";
import { signInRefusal } from "@/lib/repository/output-proxy";

/**
 * One staged or sent email attachment: `GET` streams its bytes (an image
 * shows in the editor and in the sent-message dialog, anything else is saved)
 * and `DELETE` drops a file that was staged and never sent. The browser never
 * calls FastAPI, so this route passes the admin's token and the backend's
 * answer through. Only what the backend said about the file is passed on:
 * its type, its disposition, its length, and its `Content-Security-Policy`
 * so a file opened on its own cannot run anything. An attachment's id is an
 * ObjectId; anything else is refused here.
 */

export const dynamic = "force-dynamic";

const FILE_ID = /^[0-9a-f]{24}$/;

function json(status: number, code: string, message: string): Response {
  return Response.json(
    { code, message },
    { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } }
  );
}

type Context = { params: Promise<{ id: string }> };

/** The checks both verbs share: a valid id, a session, an admin. Returns the backend headers, or the refusal. */
async function gate(context: Context): Promise<{ id: string; headers: Record<string, string> } | Response> {
  const { id } = await context.params;
  // Who is asking comes before whether the id is real: a visitor learns nothing about ids, only to sign in.
  const session = await auth();
  const { headers, authenticated, hadSession } = await getBackendAuth();
  if (!authenticated) return signInRefusal(hadSession);
  if (session?.user?.role !== "admin") {
    return json(403, "permission_required", "Only admins can read or remove email attachments.");
  }
  if (!FILE_ID.test(id)) return json(404, "not_found", "There is no such attachment.");
  return { id, headers };
}

export async function GET(request: Request, context: Context): Promise<Response> {
  const gated = await gate(context);
  if (gated instanceof Response) return gated;

  let upstream: Response;
  try {
    upstream = await fetch(`${BACKEND_URL}/api/v1/admin/email/attachments/${gated.id}`, {
      headers: gated.headers,
      cache: "no-store",
      signal: request.signal,
    });
  } catch {
    return json(502, "gateway_unreachable", "The gateway could not reach its backend. Try again in a moment.");
  }

  const out = new Headers();
  const contentType = upstream.headers.get("content-type");
  if (contentType) out.set("Content-Type", contentType);
  if (upstream.ok) {
    for (const name of ["content-disposition", "content-length", "content-security-policy"]) {
      const value = upstream.headers.get(name);
      if (value) out.set(name, value);
    }
  }
  // An admin's file: kept by nobody but the browser asking for it.
  out.set("Cache-Control", "private, no-store");
  out.set("X-Content-Type-Options", "nosniff");
  return new Response(upstream.body, { status: upstream.status, headers: out });
}

export async function DELETE(request: Request, context: Context): Promise<Response> {
  const gated = await gate(context);
  if (gated instanceof Response) return gated;

  let upstream: Response;
  try {
    upstream = await fetch(`${BACKEND_URL}/api/v1/admin/email/attachments/${gated.id}`, {
      method: "DELETE",
      headers: gated.headers,
      cache: "no-store",
      signal: request.signal,
    });
  } catch {
    return json(502, "gateway_unreachable", "The gateway could not reach its backend. Try again in a moment.");
  }
  const out = new Headers({ "Cache-Control": "no-store" });
  const contentType = upstream.headers.get("content-type");
  if (contentType) out.set("Content-Type", contentType);
  return new Response(upstream.status === 204 ? null : upstream.body, { status: upstream.status, headers: out });
}
