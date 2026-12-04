"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ScratchStartCard, SnapshotStartCard, type StartExample } from "@/components/workspace/start-cards";
import type { WbmCodeResponse } from "@/lib/repository/types";
import { codeOptions } from "@/lib/workspace/code-start";
import { FIRST_STEP, newCodeStepHref } from "@/lib/workspace/draft-wizard";

/** Where the snapshot chooser lives: the first of the two ways in. */
export const SNAPSHOT_CHOOSER_PATH = "/workspace/new/snapshots";

/**
 * The start screen of a new snapshot draft (`/workspace/new`): two ways in, side by side, and a way
 * back to the person's own work.
 *
 * - "Build on a published snapshot" (recommended) opens the snapshot chooser
 *   (`SNAPSHOT_CHOOSER_PATH`, ADR 0028): the settings page of the snapshot they pick starts as it was
 *   published.
 * - "Start from scratch" (ADR 0050) starts a draft with no snapshot behind it on the WBM version
 *   chosen in the card (the latest one that can start a draft, unless they pick another), also
 *   opening the settings page (`/workspace/new/code/wbm/<version>`).
 *
 * Nothing is created or saved by either: the draft exists only in the browser until "Save as draft" or
 * Submit. Copying a snapshot draft is done from its own page, so this screen only links to the list.
 */
export function StartFrom({
  examples = [],
  code = null,
}: {
  /** A few published snapshots, for the first card's picture; empty when they could not be read. */
  examples?: readonly StartExample[];
  /** `GET /wbm-code` as the server read it; null when it could not be read. */
  code?: WbmCodeResponse | null;
}) {
  const router = useRouter();
  // Pending until the next page has rendered (it reads the draft's defaults first), so a second
  // click cannot start a second navigation.
  const [pending, startTransition] = useTransition();
  const [attempt, setAttempt] = useState<"snapshot" | "scratch" | null>(null);
  const options = useMemo(() => codeOptions(code), [code]);

  const open = (kind: "snapshot" | "scratch", href: string) => {
    if (pending) return;
    setAttempt(kind);
    startTransition(() => router.push(href));
  };

  return (
    <div className="space-y-5">
      <div className="grid gap-5 md:grid-cols-2">
        <SnapshotStartCard
          examples={examples}
          opening={pending && attempt === "snapshot"}
          disabled={pending}
          onStart={() => open("snapshot", SNAPSHOT_CHOOSER_PATH)}
        />
        <ScratchStartCard
          options={options}
          readable={code?.readable === true}
          opening={pending && attempt === "scratch"}
          disabled={pending}
          onStart={(version) => open("scratch", newCodeStepHref("wbm", version, FIRST_STEP))}
        />
      </div>
    </div>
  );
}
