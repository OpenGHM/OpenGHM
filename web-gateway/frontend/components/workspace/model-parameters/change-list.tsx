import type { ChangedEntry } from "@/lib/workspace/model-parameters";

/** The key, small and quiet under the line; where the stored value is a container path it opens to show it. */
function Key({ change }: { change: ChangedEntry }) {
  const raw = change.kind !== "switched_on" && change.value.includes("/") ? change.value : null;
  const key = <code className="font-mono text-[13px] break-all text-muted-foreground">{change.path}</code>;
  if (raw === null) return <p>{key}</p>;
  return (
    <details className="text-[13px] text-muted-foreground">
      <summary className="w-fit cursor-pointer rounded-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">{key}</summary>
      <code className="mt-0.5 block font-mono break-all">= {raw}</code>
    </details>
  );
}

/**
 * The list of a draft's parameter changes (`describeChanges`), one entry each. It leads with what a
 * person reads: the tree's label and the readable value ("switched off", an option's label, "2.5 mm"),
 * and for a chosen dataset its name and model input, with "was: <the snapshot's dataset>" under it
 * only when the snapshot had one. The init key is under that, small; where the stored value is a
 * path, the key opens to show it. A module switched on and a dataset the
 * run copies have no value of their own: they show what was done ("switched on", "copy of
 * <original>, Var_Scale 1.1"). Without the tree an entry has no label and leads with its key and raw value.
 *
 * Used by the Review step, the submit confirmation and the job page's Run details, so the three
 * cannot drift. Each keeps its own count line and frame around it.
 */
export function ChangeList({ changes }: { changes: readonly ChangedEntry[] }) {
  return (
    <ul className="mt-1 space-y-2">
      {changes.map((change) => {
        const treeless = change.label === null;
        return (
          <li key={`${change.kind}:${change.path}`} className="min-w-0 text-[14px] font-normal">
            {treeless ? (
              <code className="font-mono text-[13px] break-all text-muted-foreground">
                {change.path}
                {change.kind === "change" && ` = ${change.value === "" ? "''" : change.value}`}
                {change.kind !== "change" && ` · ${change.shown}`}
              </code>
            ) : (
              <>
                <p className="[overflow-wrap:anywhere]">
                  <span className="mr-1.5">{change.label}</span>
                  <span className="text-muted-foreground">
                    · {change.choice ? change.choice.now : change.shown}
                    {change.choice?.input && ` (${change.choice.input})`}
                  </span>
                </p>
                {change.choice?.was && <p className="text-[13px] text-muted-foreground">was: {change.choice.was}</p>}
                <Key change={change} />
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
}
