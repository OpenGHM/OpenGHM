import { BACKEND_URL, getBackendAuth } from "@/lib/api-client";
import { proxyRefusal } from "@/lib/repository/output-proxy";
import { relay, UNREACHABLE } from "@/lib/repository/files-proxy";

/**
 * One file of a point sampling (`series.csv`, `points.csv` or `result.json`) as the backend streams it
 * (ADR 0060). The browser never calls FastAPI: the session's token goes with the call, only `file` is
 * passed on, and a refusal (404, 409 `not_done`, 503 ...) comes back unchanged, status and JSON.
 */
export const dynamic = "force-dynamic";

const FILES = new Set(["series.csv", "points.csv", "result.json"]);
const ID = /^[A-Za-z0-9._-]{1,80}$/;

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string; sid: string }> }
): Promise<Response> {
  const { id, sid } = await params;
  const file = new URL(request.url).searchParams.get("file") ?? "";
  if (!FILES.has(file)) return proxyRefusal(422, "invalid_file", "Ask for series.csv, points.csv or result.json.");
  if (!ID.test(sid)) return proxyRefusal(404, "point_sampling_not_found", "There is no such point sampling.");
  const { headers, authenticated } = await getBackendAuth();
  if (!authenticated) return proxyRefusal(401, "session_expired", "Your session has expired. Sign in again.");
  try {
    const url = `${BACKEND_URL}/api/v1/jobs/${encodeURIComponent(id)}/point-sampling/${encodeURIComponent(sid)}/download?${new URLSearchParams({ file })}`;
    const upstream = await fetch(url, { headers, cache: "no-store", signal: request.signal });
    return relay(upstream, true, null);
  } catch {
    return proxyRefusal(502, "gateway_unreachable", UNREACHABLE);
  }
}
