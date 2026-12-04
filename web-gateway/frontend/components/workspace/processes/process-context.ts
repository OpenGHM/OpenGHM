import type { DatasetFork } from "@/lib/workspace/dataset-forks";
import type {
  CustomParams,
  ModelParameters,
} from "@/lib/workspace/model-parameters";

/** What the rows and the drawers of the Processes section are drawn from: the draft's own state, and how a change is
 *  written back. */
export interface ProcessCtx {
  tree: ModelParameters;
  custom: CustomParams | null;
  forks: readonly DatasetFork[] | null;
  /** The draft's output variables: they keep some processes on. */
  variables: readonly string[];
  datasetId: string;
  errors: Record<string, string>;
  /** The init key paths of the tree's calibration coefficients: a row of Model parameters, not of a process's drawer. */
  coefficients: ReadonlySet<string>;
  /** The processes switched on that have nothing chosen yet (`moduleIsOn`). */
  opened: ReadonlySet<string>;
  setOpened: (path: string, on: boolean) => void;
  /** The new `custom_params`, and the new forks only when they change too. */
  update: (custom: CustomParams | null, forks?: DatasetFork[] | null) => void;
  /** A draft from a WBM code version has no snapshot to change from or go back to. */
  fromCode: boolean;
  /** Everything off, while a submit is under way. */
  disabled: boolean;
  /** Go to the output variables (a process an output turns on is changed there). */
  onChooseOutputs: () => void;
}
