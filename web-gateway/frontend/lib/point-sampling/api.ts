"use server";

import { getApiClient } from "@/lib/api-client";
import { describeFailure } from "@/lib/action-failure";
import type { ActionResult, JobLogChunk } from "@/lib/jobs/types";
import type {
  PointSampling,
  PointSamplingList,
  PointSamplingRequest,
  PointSamplingResult,
} from "@/lib/point-sampling/types";

type ApiClient = Awaited<ReturnType<typeof getApiClient>>;

/** Starting, cancelling and deleting open an SSH session to Anvil before they answer (as the jobs' own do). */
const ANVIL_ACTION_TIMEOUT_MS = 60_000;
/** The result is read from Anvil over SFTP. */
const RESULT_TIMEOUT_MS = 30_000;

const base = (jobId: string) => `/api/v1/jobs/${encodeURIComponent(jobId)}/point-sampling`;

async function run<T>(call: (client: ApiClient) => Promise<T>, timeoutMs?: number): Promise<ActionResult<T>> {
  try {
    const client = await getApiClient({ timeoutMs });
    return { ok: true, data: await call(client) };
  } catch (error: unknown) {
    return describeFailure(error, [404]);
  }
}

/** Start a point sampling of a finished run (ADR 0060). 202 with the new record, state `sampling`. */
export async function startPointSampling(jobId: string, request: PointSamplingRequest): Promise<ActionResult<PointSampling>> {
  return run(async (client) => (await client.post<PointSampling>(base(jobId), request)).data, ANVIL_ACTION_TIMEOUT_MS);
}

/** The run's samplings, newest first. */
export async function listPointSamplings(jobId: string): Promise<ActionResult<PointSamplingList>> {
  return run(async (client) => (await client.get<PointSamplingList>(base(jobId))).data);
}

export async function cancelPointSampling(jobId: string, id: string): Promise<ActionResult<PointSampling>> {
  return run(
    async (client) => (await client.post<PointSampling>(`${base(jobId)}/${encodeURIComponent(id)}/cancel`)).data,
    ANVIL_ACTION_TIMEOUT_MS
  );
}

/** Delete a finished sampling: its record and its folder on Anvil. */
export async function deletePointSampling(jobId: string, id: string): Promise<ActionResult<null>> {
  return run(async (client) => {
    await client.delete(`${base(jobId)}/${encodeURIComponent(id)}`);
    return null;
  }, ANVIL_ACTION_TIMEOUT_MS);
}

/** One chunk of a sampling's stdout or stderr; the same chunk contract as a run's log. */
export async function fetchPointSamplingLog(
  jobId: string,
  id: string,
  stream: "stdout" | "stderr",
  offset?: number,
  limit?: number
): Promise<ActionResult<JobLogChunk>> {
  const params: Record<string, string | number> = { stream };
  if (offset !== undefined) params.offset = offset;
  if (limit !== undefined) params.limit = limit;
  return run(
    async (client) => (await client.get<JobLogChunk>(`${base(jobId)}/${encodeURIComponent(id)}/logs`, { params })).data
  );
}

/** A finished sampling's series, for the chart. */
export async function fetchPointSamplingResult(jobId: string, id: string): Promise<ActionResult<PointSamplingResult>> {
  return run(
    async (client) => (await client.get<PointSamplingResult>(`${base(jobId)}/${encodeURIComponent(id)}/result`)).data,
    RESULT_TIMEOUT_MS
  );
}
