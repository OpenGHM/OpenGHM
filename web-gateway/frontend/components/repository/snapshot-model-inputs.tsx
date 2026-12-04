import Link from "next/link";
import { DetailSection } from "@/components/repository/detail-section";
import { distinctSubcategories, splitSubcategories } from "@/lib/repository/subcategories";
import type { ModelInput } from "@/lib/repository/types";

/** Subcategory chips shown on a row before "+N more". */
const ROW_SUBCATEGORIES = 5;

const ROW_CHIP =
  "inline-flex max-w-full items-center rounded-lg bg-muted px-2 py-0.5 text-[11.5px] leading-4 font-medium text-foreground/85";

/** The subcategories of a linked input's datasets as static chips, then "+N more"; nothing when it has none. */
function SubcategoryChips({ input }: { input: ModelInput }) {
  const { shown, more, hidden } = splitSubcategories(distinctSubcategories(input.datasets), ROW_SUBCATEGORIES);
  if (shown.length === 0) return null;
  return (
    <ul aria-label="Subcategories" className="mt-0.5 flex flex-wrap items-center gap-[5px]">
      {shown.map((sub) => (
        <li key={sub} className={ROW_CHIP}>
          {sub}
        </li>
      ))}
      {more > 0 && (
        <li title={hidden.join(", ")} className="px-0.5 py-0.5 text-[11.5px] leading-4 text-muted-foreground">
          +{more} more
        </li>
      )}
    </ul>
  );
}

/** A linked model input: its id, and the catalogue's record of it, or null when the catalogue does not hold it. */
export interface LinkedModelInputView {
  id: string;
  found: ModelInput | null;
}

/** "1980–2019" from the input's coverage, or "Climatological" when it has no calendar period. */
export function modelInputPeriod(input: ModelInput): string {
  const period = input.coverage.temporalCoverage;
  if (!period) return "Climatological";
  return `${period.start.slice(0, 4)}–${period.end.slice(0, 4)}`;
}

/** The sidebar's one-line summary: "6 · Climate, Soil, …"; an input the catalogue lacks counts as "unknown". */
export function modelInputsSummary(inputs: readonly LinkedModelInputView[]): string {
  return `${inputs.length} · ${inputs.map(({ found }) => found?.category ?? "unknown").join(", ")}`;
}

/**
 * The model inputs a snapshot links (ADR 0045), one row each, in the snapshot's order. An input the
 * catalogue does not hold shows its id and nothing else: no chip, no meta, no link.
 */
export function SnapshotModelInputs({ inputs }: { inputs: readonly LinkedModelInputView[] }) {
  return (
    <div id="model-inputs" className="scroll-mt-24">
      <DetailSection
        title={`Model inputs (${inputs.length})`}
        aside={
          <span className="text-[12.5px] text-muted-foreground">
            Each holds one category of the data the run read
          </span>
        }
      >
        <ul aria-label="Model inputs this snapshot links" className="flex flex-col">
          {inputs.map(({ id, found }) => (
            <li
              key={id}
              className="grid items-center gap-x-3 gap-y-1.5 border-t border-border/60 py-3 first:border-t-0 sm:grid-cols-[200px_minmax(0,1fr)_auto]"
            >
              <span>
                {found && (
                  <span className="inline-flex rounded-full bg-primary/10 px-[11px] py-[3px] text-[12.5px] font-medium text-foreground ring-1 ring-primary/30 ring-inset">
                    {found.category}
                  </span>
                )}
              </span>
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="text-sm font-semibold [overflow-wrap:anywhere]">
                  {found ? found.about.name : `${id.slice(0, 12)}…`}
                </span>
                {found && (
                  <span className="font-mono text-xs text-muted-foreground">
                    {found.datasets.length} datasets · {modelInputPeriod(found)}
                  </span>
                )}
                {found && <SubcategoryChips input={found} />}
              </div>
              {found ? (
                <Link
                  href={`/repository/model-inputs/${id}`}
                  aria-label={`Open model input ${found.about.name}`}
                  className="justify-self-start rounded-md px-2 py-1 text-[13px] font-medium text-primary outline-none transition-colors hover:text-primary-hover hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:justify-self-end"
                >
                  Open →
                </Link>
              ) : (
                <span />
              )}
            </li>
          ))}
        </ul>
      </DetailSection>
    </div>
  );
}
