"use client";

import { useEffect, useState } from "react";
import { describeProblem, type OutputProblem } from "@/lib/output/view";

export interface Loaded<T> {
  /** The last answer for any url; it stays while the next is on its way, so an image is not blanked between steps. */
  data: T | null;
  /** The url `data` was read for. */
  dataUrl: string | null;
  loading: boolean;
  problem: OutputProblem | null;
}

interface Internal<T> {
  url: string | null;
  data: T | null;
  dataUrl: string | null;
  problem: OutputProblem | null;
  done: boolean;
}

interface Answer {
  ok: boolean;
  status: number;
  body: unknown;
}

/** The request each url has on its way, and how many effects wait on it. */
const inflight = new Map<string, { promise: Promise<Answer>; controller: AbortController; waiting: number }>();

/**
 * One request per url at a time: an effect that runs twice at once (React's Strict Mode mounts,
 * cleans up and mounts again in development) joins the request already on its way instead of
 * starting a second. It is aborted when the last effect waiting on it has gone, so a url that was
 * left (the date changed, the card went away) stops costing the server anything.
 */
function join(url: string) {
  let entry = inflight.get(url);
  if (!entry) {
    const controller = new AbortController();
    const promise = fetch(url, { signal: controller.signal })
      .then(async (response): Promise<Answer> => {
        const body: unknown = await response.json().catch(() => null);
        return { ok: response.ok, status: response.status, body };
      })
      .finally(() => {
        if (inflight.get(url)?.promise === promise) inflight.delete(url);
      });
    entry = { promise, controller, waiting: 0 };
    inflight.set(url, entry);
  }
  entry.waiting += 1;
  const joined = entry;
  return {
    promise: joined.promise,
    leave: () => {
      joined.waiting -= 1;
      // A moment for a Strict Mode remount to join before the request is given up.
      setTimeout(() => {
        if (joined.waiting > 0) return;
        if (inflight.get(url) === joined) inflight.delete(url);
        joined.controller.abort();
      }, 0);
    },
  };
}

/**
 * GET `url` as JSON, or nothing for `null`. Each url has one request, and one
 * superseded (the url changed, or the card went away) is dropped, so a slow
 * answer for a date already left can never overwrite the one on screen.
 */
export function useOutputJson<T>(url: string | null, retry = 0): Loaded<T> {
  const [state, setState] = useState<Internal<T>>({ url: null, data: null, dataUrl: null, problem: null, done: true });

  useEffect(() => {
    if (url === null) return;
    let current = true;
    const { promise, leave } = join(url);
    (async () => {
      try {
        const { ok, status, body } = await promise;
        if (!current) return;
        if (ok && body !== null) {
          setState({ url, data: body as T, dataUrl: url, problem: null, done: true });
        } else {
          setState((s) => ({ url, data: s.data, dataUrl: s.dataUrl, problem: describeProblem(status, body), done: true }));
        }
      } catch (error) {
        if (!current || (error as { name?: string }).name === "AbortError") return;
        setState((s) => ({
          url,
          data: s.data,
          dataUrl: s.dataUrl,
          problem: { kind: "error", message: "The gateway could not be reached. Try again in a moment." },
          done: true,
        }));
      }
    })();
    return () => {
      current = false;
      leave();
    };
  }, [url, retry]);

  if (url === null) return { data: null, dataUrl: null, loading: false, problem: null };
  const current = state.url === url && state.done;
  return {
    data: state.data,
    dataUrl: state.dataUrl,
    loading: !current,
    problem: current ? state.problem : null,
  };
}
