import { fetchCodeVariables } from "@/lib/repository/actions";
import type { DraftContext } from "@/lib/workspace/draft-state";

/** The context of a draft that starts from a WBM code version (ADR 0050): no snapshot to read, so
 *  the dataset is null and its state `found` (there is nothing to be gone); `code` names the version
 *  and the output variables the repository publishes for it. */
export async function codeContext(name: string, version: string, title: string): Promise<DraftContext> {
  return {
    dataset: null,
    snapshotState: "found",
    code: { name, version, title, variables: await fetchCodeVariables(version) },
  };
}
