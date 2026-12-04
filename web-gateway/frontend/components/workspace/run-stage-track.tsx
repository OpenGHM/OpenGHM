import { Check } from "lucide-react";

/**
 * The stages a run passes through, in order. Only the first four happen
 * before the page changes to Running, but all five are drawn so a person sees
 * where the wait sits in the whole run.
 */
export const RUN_STAGES = ["Submitted", "Sent to Anvil", "In queue", "Running", "Results"] as const;

/** The index into `RUN_STAGES` of what is happening now. */
export type RunStage = 0 | 1 | 2 | 3 | 4;

/** Per-stage colour, written out in full because Tailwind reads source text:
 *  the fill of a finished stage's circle and line, the ring of the current
 *  one, and the pulse around it. */
const TONE = [
  { fill: "bg-status-submitted border-status-submitted", text: "text-status-submitted", pulse: "border-status-submitted", line: "bg-status-submitted" },
  { fill: "bg-status-submitted border-status-submitted", text: "text-status-submitted", pulse: "border-status-submitted", line: "bg-status-submitted" },
  { fill: "bg-status-pending border-status-pending", text: "text-status-pending", pulse: "border-status-pending", line: "bg-status-pending" },
  { fill: "bg-status-running border-status-running", text: "text-status-running", pulse: "border-status-running", line: "bg-status-running" },
  { fill: "bg-status-completed border-status-completed", text: "text-status-completed", pulse: "border-status-completed", line: "bg-status-completed" },
] as const;

/**
 * Where a run is, as five steps: a check for each one passed, a ringed circle
 * for the one it is in (the ring pulses gently unless the person asked for
 * less motion), a muted number for each still to come. The line into a step is
 * filled once that step is reached. It is an ordered list, and the current
 * step carries `aria-current="step"`, so a screen reader hears the position
 * without the colours.
 */
export function RunStageTrack({ current }: { current: RunStage }) {
  return (
    <ol aria-label="Run stages" className="grid grid-cols-5">
      {RUN_STAGES.map((label, i) => {
        const done = i < current;
        const here = i === current;
        const tone = TONE[i];
        return (
          <li
            key={label}
            aria-current={here ? "step" : undefined}
            className={`relative flex flex-col items-center gap-2 text-center text-[13px] ${
              here ? "font-[650] text-foreground" : done ? "font-medium text-foreground" : "font-medium text-muted-foreground"
            }`}
          >
            {i > 0 && (
              <span
                aria-hidden="true"
                className={`absolute right-1/2 top-[15px] h-0.5 w-full ${done || here ? tone.line : "bg-border"}`}
              />
            )}
            <span
              aria-hidden="true"
              className={`relative z-10 grid size-8 place-items-center rounded-full border-2 ${
                done
                  ? `${tone.fill} text-white`
                  : here
                    ? `border-current bg-card ${tone.text}`
                    : "border-border bg-card text-muted-foreground"
              }`}
            >
              {done ? (
                <Check className="size-4" strokeWidth={3} />
              ) : here ? (
                <>
                  <span className={`size-2.5 rounded-full bg-current`} />
                  <span
                    className={`pointer-events-none absolute -inset-0.5 rounded-full border-2 opacity-40 ${tone.pulse} motion-safe:animate-[run-stage-ring_1.8s_ease-out_infinite]`}
                  />
                </>
              ) : (
                <span className="text-xs font-semibold">{i + 1}</span>
              )}
            </span>
            <span>{label}</span>
          </li>
        );
      })}
    </ol>
  );
}
