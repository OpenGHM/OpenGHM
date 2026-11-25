"use client";

import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { draftField } from "@/components/workspace/draft-field";
import { DraftPanel, DraftSection } from "@/components/workspace/draft-section";
import { DraftStepHeading } from "@/components/workspace/draft-step-heading";
import { ModelParametersSection } from "@/components/workspace/model-parameters/model-parameters-section";
import type { JobParameters } from "@/lib/jobs/types";
import type { DraftField } from "@/lib/workspace/draft-state";
import type { ModelParametersState } from "@/lib/workspace/use-model-parameters";

/**
 * Step 3 of the draft, "Model": which parts of the model are on, then the parameters WBM reads from
 * the snapshot's init. The Modules section comes first (the tree's modules group, each module a card
 * with its switch), because the modules decide which parameters apply; the Model parameters section
 * follows, closed until asked for, with the rest of the tree. Spin-up is not here: it is on Period
 * (`SpinupSection`), and neither section draws a key the other owns. Both need the snapshot's
 * parameter tree (`modelParameters`, loaded once by the wizard); without it neither is drawn.
 *
 * It also has to deal with what a draft can hold that this screen never creates, so that it can be
 * taken away (a submit refuses it, ADR 0025): a stored spatial subset, shown under "Settings that
 * can't run yet" only when the draft has one, and removable. Everything is controlled: the wizard
 * owns the values and saves them.
 */
export function DraftModelStep({
  datasetId,
  parameters,
  serverErrors,
  customErrors,
  modelParameters,
  onRetryModelParameters,
  onParametersChange,
  disabled = false,
}: {
  datasetId: string;
  parameters: JobParameters;
  /** What the server said about a field it did not take. */
  serverErrors: Partial<Record<DraftField, string>>;
  /** What the server said about each custom parameter it refused, by init key path. */
  customErrors?: Record<string, string>;
  /** The snapshot's parameter tree (`useModelParameters`); absent, no section of it is drawn. */
  modelParameters?: ModelParametersState;
  onRetryModelParameters?: () => void;
  onParametersChange: (parameters: JobParameters) => void;
  /** Everything off, while a submit is under way. */
  disabled?: boolean;
}) {
  const set = (change: Partial<JobParameters>) => onParametersChange({ ...parameters, ...change });
  const spatial = parameters.spatial_domain;
  const onChange = (custom_params: JobParameters["custom_params"], forks?: JobParameters["forks"]) =>
    set(forks === undefined ? { custom_params } : { custom_params, forks });
  const shared = {
    datasetId,
    custom: parameters.custom_params,
    forks: parameters.forks ?? null,
    errors: customErrors,
    onChange,
  };

  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-4 border-0 p-0">
      <DraftStepHeading step="model">
        Which parts of the model are on, and the parameters it reads.
      </DraftStepHeading>

      <DraftPanel>
        {modelParameters && (
          <ModelParametersSection
            state={modelParameters}
            scope="modules"
            variables={parameters.variables}
            onModulesChange={(custom_params, forks, variables) =>
              set(variables === undefined ? { custom_params, forks } : { custom_params, forks, variables })
            }
            {...shared}
          />
        )}

        {modelParameters && (
          <ModelParametersSection
            state={modelParameters}
            scope="parameters"
            error={serverErrors.custom ?? null}
            onRetry={onRetryModelParameters}
            {...shared}
          />
        )}

        {spatial !== null && (
          <DraftSection title="Settings that can't run yet">
            <div className="flex flex-col gap-2 text-xs text-warning sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0 space-y-1">
                <p className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                  This draft has a spatial subset. Only the model snapshot&apos;s whole domain can run:
                  remove it to submit.
                </p>
                <p className="ml-5 font-mono text-muted-foreground">
                  N{spatial.north} S{spatial.south} E{spatial.east} W{spatial.west}
                </p>
                {serverErrors.spatial && <p className="ml-5 text-destructive">{serverErrors.spatial}</p>}
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="min-h-10 shrink-0 sm:min-h-8"
                {...draftField("spatial")}
                onClick={() => set({ spatial_domain: null })}
              >
                Remove
              </Button>
            </div>
          </DraftSection>
        )}
      </DraftPanel>
    </fieldset>
  );
}
