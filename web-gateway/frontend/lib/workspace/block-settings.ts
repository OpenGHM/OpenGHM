import { allFields, type CustomParams, type ParamModule } from "@/lib/workspace/model-parameters";

/** The descriptor the draft has chosen for a block module (its key's value), else the one the snapshot reads now:
 *  among the candidates of a module being switched on, else the one a module that is on carries (`block`). */
export function descriptorOf(
  mod: ParamModule,
  custom: CustomParams | null,
): { name: string; block?: Record<string, string> | null } | null {
  const candidates = mod.candidates ?? [];
  const chosen = custom?.[mod.path];
  return (
    (typeof chosen === "string" && chosen !== "" ? candidates.find((c) => c.value === chosen) : undefined) ??
    candidates.find((c) => c.current) ??
    (mod.block ? { name: mod.block.name, block: mod.block.values } : null)
  );
}

/** The module's settings that the descriptor's block sets, in the tree's order, labelled as the tree labels them. */
export function blockRows(
  mod: ParamModule,
  block: Record<string, string> | null,
): { path: string; label: string; value: string }[] {
  if (!block) return [];
  const prefix = `${mod.path}.`;
  return allFields(mod.children).flatMap((f) => {
    if (!f.path.startsWith(prefix)) return [];
    const value = block[f.path.slice(prefix.length)];
    return value === undefined || value.trim() === "" ? [] : [{ path: f.path, label: f.label, value }];
  });
}
