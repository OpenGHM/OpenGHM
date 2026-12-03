"use client";

import { useEffect, useState } from "react";
import { initPreview } from "@/lib/jobs/actions";
import type { InitPreview, JobParameters } from "@/lib/jobs/types";

/**
 * What the Init file tab knows about the draft on screen (`initPreview`, ADR 0056).
 *
 * - `none`: not asked: the tab is not showing.
 * - `loading`: asked, not answered yet.
 * - `ready`: the init as it will run, as a line diff against the snapshot's.
 * - `error`: it could not be shown (the backend, the network, a session that ended, a draft the backend refuses,
 *   or an init that cannot be read). `message` is the backend's when it gave one. Never a reason to stop a submit.
 */
export type InitPreviewState =
  | { status: "none" }
  | { status: "loading" }
  | { status: "ready"; preview: InitPreview }
  | { status: "error"; message: string | null };

type Settled = Extract<InitPreviewState, { status: "ready" | "error" }>;

/** How long a draft waits after its last change before the preview is asked: a number being typed must not
 *  send a request for each digit. */
const DEBOUNCE_MS = 400;

/**
 * Asks the backend for the init of the draft's parameters while `enabled` (the Init file tab is showing), one request
 * per distinct question: what was answered for the parameters on screen is kept for the wizard's life, so coming back
 * to the tab does not ask again, and a change of any setting does. An answer that arrives after the question changed is
 * dropped. A failed ask is asked again the next time the tab shows. For a draft that starts from a WBM code version
 * `datasetId` is its basis ref (lib/jobs/basis.ts) and every line is added.
 */
export function useInitPreview({
  datasetId,
  parameters,
  modelInputIds = null,
  enabled,
}: {
  datasetId: string;
  parameters: JobParameters;
  /** The draft's own list of model inputs; null is the snapshot's. */
  modelInputIds?: string[] | null;
  enabled: boolean;
}): InitPreviewState {
  const key = JSON.stringify({ datasetId, parameters, modelInputIds });
  const [settled, setSettled] = useState<{ key: string; state: Settled } | null>(null);

  useEffect(() => {
    if (!enabled) return;
    if (settled && settled.key === key && settled.state.status === "ready") return;
    let live = true;
    const asked = JSON.parse(key) as { datasetId: string; parameters: JobParameters; modelInputIds: string[] | null };
    const finish = (state: Settled) => {
      if (live) setSettled({ key, state });
    };
    const timer = setTimeout(async () => {
      try {
        const result = await initPreview(asked.datasetId, asked.parameters, asked.modelInputIds);
        if (result.ok) finish({ status: "ready", preview: result.data });
        else finish({ status: "error", message: result.reason === "error" ? result.message : null });
      } catch {
        finish({ status: "error", message: null });
      }
    }, DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // `settled` is read to skip a question already answered; it must not restart the request it is the result of.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, key]);

  if (!enabled) return { status: "none" };
  if (settled && settled.key === key) return settled.state;
  // What was last shown stays up while the next answer comes, so the file does not blink away on each change.
  if (settled?.state.status === "ready") return settled.state;
  return { status: "loading" };
}
