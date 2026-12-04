import { buildSources } from "@/lib/repository/model-input-sources";
import { DetailSection } from "@/components/repository/detail-section";
import type { ModelInput } from "@/lib/repository/types";

/** Where the data of a model input comes from: its distinct citations, numbered as the datasets table's "[n]" links. */
export function ModelInputSources({ datasets }: { datasets: ModelInput["datasets"] }) {
  const sources = buildSources(datasets);
  if (sources.length === 0) return null;
  return (
    <DetailSection
      title={`Sources (${sources.length})`}
      aside={<span className="text-[13px] text-muted-foreground">Where the data in this input comes from</span>}
    >
      <ol className="flex flex-col gap-3">
        {sources.map((s) => (
          <li
            key={s.n}
            id={`source-${s.n}`}
            className="scroll-mt-24 flex flex-col gap-3 rounded-[14px] border border-border px-[18px] py-4 target:ring-[3px] target:ring-ring/50"
          >
            <div className="flex items-start gap-3">
              <span className="mt-px inline-flex min-w-7 shrink-0 justify-center rounded-md bg-secondary px-1.5 py-0.5 font-mono text-[12.5px] font-semibold text-secondary-foreground">
                {s.n}
              </span>
              <p className="min-w-0 text-[14px] leading-relaxed text-foreground/90 [overflow-wrap:anywhere]">
                {s.citation}
              </p>
            </div>
            <div className="flex flex-col gap-2 sm:pl-10">
              <span className="text-[12.5px] font-semibold text-muted-foreground">
                Used by {s.datasets.length} {s.datasets.length === 1 ? "dataset" : "datasets"}
              </span>
              <ul className="flex flex-wrap gap-1.5">
                {s.datasets.map((x) => (
                  <li key={x.init}>
                    <span className="inline-block rounded-md bg-muted px-2 py-0.5 font-mono text-[12px] text-foreground/80">
                      {x.code}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          </li>
        ))}
      </ol>
    </DetailSection>
  );
}
