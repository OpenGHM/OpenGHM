"use client";

import { useMemo, useRef, useState } from "react";
import { AlertCircle, ClipboardPaste, Loader2, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { SELECT_CLASS } from "@/components/output/style-controls";
import { startPointSampling } from "@/lib/point-sampling/api";
import { describePointSamplingFailure, type VariableOption } from "@/lib/point-sampling/format";
import { parsePoints, type ParseProblem } from "@/lib/point-sampling/parse-points";
import { MAX_POINTS, MAX_SNAP_KM, type PointSampling } from "@/lib/point-sampling/types";
import { emptyRow, errorCount, validateForm, type PointRow, type PointSamplingForm } from "@/lib/point-sampling/validate";
import { cn } from "@/lib/utils";

/** What the drawer knows of the run's output: the variables offered, or why they are not. */
export interface InventoryState {
  loading: boolean;
  options: VariableOption[] | null;
  /** Why the inventory could not be read; the Variable field is then a text input. */
  problem: string | null;
}

const FIELD_ERROR = "mt-1 text-[12.5px] text-status-failed";
const SHOWN_PROBLEMS = 8;

function FieldError({ id, children }: { id: string; children: React.ReactNode }) {
  return (
    <p id={id} className={FIELD_ERROR}>
      {children}
    </p>
  );
}

/**
 * "New point sampling": a drawer over the right edge (ADR 0054's shape: a titled header, a scrolling body, a
 * footer that stays in view with Cancel and the action) holding the request. Nothing is sent until Start;
 * closing discards. Problems are shown beside the field once Start has been pressed, and again as the
 * person fixes them. A refusal from the server (the limits, a run that changed) is said above Start with the
 * drawer left open. Focus moves to Variable on open and back to the opener on close.
 */
export function NewPointSamplingDrawer({
  jobId,
  inventory,
  onClose,
  onStarted,
}: {
  jobId: string;
  inventory: InventoryState;
  onClose: () => void;
  onStarted: (sampling: PointSampling) => void;
}) {
  const [opener] = useState(() => (typeof document === "undefined" ? null : (document.activeElement as HTMLElement | null)));
  const counter = useRef(1);
  const nextKey = () => `r${counter.current++}`;
  const options = inventory.options;
  const first = options?.[0] ?? null;

  const [form, setForm] = useState<PointSamplingForm>(() => ({
    variable: first?.value ?? "",
    start: first?.bounds?.first ?? "",
    end: first?.bounds?.last ?? "",
    snapKm: "0",
    rows: [emptyRow("r0")],
  }));
  // The variable arrives after the drawer opens when the inventory is slow: take its defaults once, if nothing was chosen.
  const [seeded, setSeeded] = useState(first !== null);
  if (!seeded && first !== null) {
    setSeeded(true);
    setForm((f) => (f.variable === "" ? { ...f, variable: first.value, start: first.bounds?.first ?? f.start, end: first.bounds?.last ?? f.end } : f));
  }
  const [attempted, setAttempted] = useState(false);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [pasteProblems, setPasteProblems] = useState<ParseProblem[]>([]);
  const [pending, setPending] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  const chosen = options?.find((o) => o.value === form.variable) ?? null;
  const bounds = chosen?.bounds ?? null;
  const { errors, request } = useMemo(() => validateForm(form, bounds), [form, bounds]);
  const show = attempted;

  const set = (patch: Partial<PointSamplingForm>) => setForm((f) => ({ ...f, ...patch }));
  const setRow = (key: string, patch: Partial<PointRow>) =>
    setForm((f) => ({ ...f, rows: f.rows.map((r) => (r.key === key ? { ...r, ...patch } : r)) }));
  const removeRow = (key: string) =>
    setForm((f) => {
      const rows = f.rows.filter((r) => r.key !== key);
      return { ...f, rows: rows.length > 0 ? rows : [emptyRow(nextKey())] };
    });
  const addRow = () => setForm((f) => (f.rows.length >= MAX_POINTS ? f : { ...f, rows: [...f.rows, emptyRow(nextKey())] }));

  const chooseVariable = (value: string) => {
    const next = options?.find((o) => o.value === value);
    // A new variable may be written over other years: its period is the default again.
    set({ variable: value, ...(next?.bounds ? { start: next.bounds.first, end: next.bounds.last } : {}) });
  };

  const addPasted = () => {
    const existing = form.rows.filter((r) => r.id.trim() !== "").map((r) => r.id.trim());
    const { points, problems } = parsePoints(pasteText, { existing });
    setPasteProblems(problems);
    if (problems.length > 0) return;
    setForm((f) => {
      const kept = f.rows.filter((r) => r.id.trim() !== "" || r.lon.trim() !== "" || r.lat.trim() !== "");
      const added = points.map((p) => ({ key: nextKey(), id: p.id, lon: String(p.lon), lat: String(p.lat) }));
      return { ...f, rows: [...kept, ...added] };
    });
    setPasteText("");
    setPasteOpen(false);
  };

  const close = () => {
    onClose();
    // The drawer is unmounted by the caller; focus goes back to the button that opened it.
    queueMicrotask(() => opener?.isConnected && opener.focus());
  };

  const submit = async () => {
    if (pending) return;
    setAttempted(true);
    setServerError(null);
    if (!request) return;
    setPending(true);
    const answer = await startPointSampling(jobId, request).catch(() => null);
    setPending(false);
    if (answer === null) {
      setServerError("Could not confirm that the point sampling started. Close this and check the list before trying again.");
      return;
    }
    if (!answer.ok) {
      setServerError(describePointSamplingFailure(answer, "start the point sampling"));
      return;
    }
    onStarted(answer.data);
    close();
  };

  const problemCount = show ? errorCount(errors) : 0;
  const filled = form.rows.filter((r) => r.id.trim() !== "" || r.lon.trim() !== "" || r.lat.trim() !== "").length;

  return (
    <Sheet open onOpenChange={(open) => !open && !pending && close()}>
      <SheetContent
        className="sm:max-w-[720px]"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          document.getElementById("ps-variable")?.focus();
        }}
        onCloseAutoFocus={(event) => {
          if (opener?.isConnected) {
            event.preventDefault();
            opener.focus();
          }
        }}
      >
        <SheetHeader className="gap-1 px-7 pt-6 pb-[18px] sm:px-7 sm:pt-6 sm:pb-[18px]">
          <p className="font-mono text-[13px] tracking-[0.06em] text-primary uppercase">Point sampling</p>
          <SheetTitle className="text-[24px] leading-[1.25] font-bold tracking-[-0.02em]">New point sampling</SheetTitle>
          <SheetDescription>
            Reads one variable of this run&apos;s output at the points you choose, as a short job on Anvil.
          </SheetDescription>
        </SheetHeader>
        <SheetBody className="space-y-6 px-7 py-[22px] sm:px-7">
          {/* Variable */}
          <div>
            <Label htmlFor="ps-variable" className="mb-1.5">
              Variable
            </Label>
            {inventory.loading ? (
              <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="size-4 motion-safe:animate-spin" aria-hidden="true" />
                Reading the run&apos;s output
              </p>
            ) : options && options.length > 0 ? (
              <select
                id="ps-variable"
                className={cn(SELECT_CLASS, "w-full")}
                value={form.variable}
                onChange={(e) => chooseVariable(e.target.value)}
                aria-invalid={show && !!errors.variable}
                aria-describedby={errors.variable && show ? "ps-variable-error" : "ps-variable-help"}
              >
                {options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            ) : (
              <>
                {inventory.problem && (
                  <p role="alert" className="mb-2 flex items-start gap-2 text-[13.5px] text-status-failed">
                    <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                    <span className="min-w-0">
                      {inventory.problem} Type the variable&apos;s name and its resolution instead, such as runoff_d (d daily, m monthly, y yearly).
                    </span>
                  </p>
                )}
                <Input
                  id="ps-variable"
                  value={form.variable}
                  onChange={(e) => set({ variable: e.target.value })}
                  placeholder="runoff_d"
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={show && !!errors.variable}
                  aria-describedby={errors.variable && show ? "ps-variable-error" : undefined}
                />
              </>
            )}
            <p id="ps-variable-help" className="mt-1 text-[12.5px] text-muted-foreground">
              The variables this run wrote, each at the resolutions it has.
            </p>
            {show && errors.variable && <FieldError id="ps-variable-error">{errors.variable}</FieldError>}
          </div>

          {/* Period */}
          <fieldset className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <legend className="mb-1.5 text-sm leading-none font-medium">Period</legend>
            <div>
              <Label htmlFor="ps-start" className="mb-1.5 text-[13px] font-normal text-muted-foreground">
                First day
              </Label>
              <Input
                id="ps-start"
                type="date"
                value={form.start}
                min={bounds?.first}
                max={bounds?.last}
                onChange={(e) => set({ start: e.target.value })}
                aria-invalid={show && !!errors.start}
                aria-describedby={show && errors.start ? "ps-start-error" : undefined}
              />
              {show && errors.start && <FieldError id="ps-start-error">{errors.start}</FieldError>}
            </div>
            <div>
              <Label htmlFor="ps-end" className="mb-1.5 text-[13px] font-normal text-muted-foreground">
                Last day
              </Label>
              <Input
                id="ps-end"
                type="date"
                value={form.end}
                min={bounds?.first}
                max={bounds?.last}
                onChange={(e) => set({ end: e.target.value })}
                aria-invalid={show && !!errors.end}
                aria-describedby={show && errors.end ? "ps-end-error" : undefined}
              />
              {show && errors.end && <FieldError id="ps-end-error">{errors.end}</FieldError>}
            </div>
            {bounds && (
              <p className="text-[12.5px] text-muted-foreground sm:col-span-2">
                The run&apos;s output covers {bounds.first} to {bounds.last} at this resolution.
              </p>
            )}
          </fieldset>

          {/* Snap distance */}
          <div>
            <Label htmlFor="ps-snap" className="mb-1.5">
              Snap distance (km)
            </Label>
            <Input
              id="ps-snap"
              type="number"
              inputMode="decimal"
              min={0}
              max={MAX_SNAP_KM}
              step="any"
              value={form.snapKm}
              onChange={(e) => set({ snapKm: e.target.value })}
              className="max-w-40"
              aria-invalid={show && !!errors.snap}
              aria-describedby={show && errors.snap ? "ps-snap-error" : "ps-snap-help"}
            />
            <p id="ps-snap-help" className="mt-1 text-[12.5px] text-muted-foreground">
              0 reads the cell the point falls in. A larger distance moves the point to the cell with the largest upstream area (the
              biggest river) in a square around it that reaches that far each way, so a corner can be up to 1.4 times the distance away
              (up to {MAX_SNAP_KM} km). The result shows where each point ended up.
            </p>
            {show && errors.snap && <FieldError id="ps-snap-error">{errors.snap}</FieldError>}
          </div>

          {/* Points */}
          <fieldset>
            <legend className="mb-1.5 flex w-full items-baseline justify-between gap-3 text-sm leading-none font-medium">
              <span>Points</span>
              <span className="text-[12.5px] font-normal text-muted-foreground">
                {filled} of at most {MAX_POINTS}
              </span>
            </legend>
            <div role="table" aria-label="Points to sample" className="flex flex-col gap-2">
              <div role="row" className="hidden grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)_2.25rem] gap-2 text-[12.5px] text-muted-foreground sm:grid">
                <span role="columnheader">ID</span>
                <span role="columnheader">Longitude</span>
                <span role="columnheader">Latitude</span>
                <span role="columnheader" className="sr-only">
                  Remove
                </span>
              </div>
              {form.rows.map((row, index) => {
                const e = show ? errors.rows[row.key] : undefined;
                const n = index + 1;
                return (
                  <div key={row.key} role="row" className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_2.25rem] gap-2 sm:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)_2.25rem]">
                    <div role="cell" className="col-span-2 sm:col-span-1">
                      <Input
                        value={row.id}
                        onChange={(ev) => setRow(row.key, { id: ev.target.value })}
                        aria-label={`ID of point ${n}`}
                        aria-invalid={!!e?.id}
                        aria-describedby={e?.id ? `ps-${row.key}-id` : undefined}
                        autoComplete="off"
                        spellCheck={false}
                        placeholder="ID"
                      />
                      {e?.id && <FieldError id={`ps-${row.key}-id`}>{e.id}</FieldError>}
                    </div>
                    <div role="cell">
                      <Input
                        value={row.lon}
                        onChange={(ev) => setRow(row.key, { lon: ev.target.value })}
                        aria-label={`Longitude of point ${n}`}
                        aria-invalid={!!e?.lon}
                        aria-describedby={e?.lon ? `ps-${row.key}-lon` : undefined}
                        inputMode="decimal"
                        autoComplete="off"
                        placeholder="Longitude"
                      />
                      {e?.lon && <FieldError id={`ps-${row.key}-lon`}>{e.lon}</FieldError>}
                    </div>
                    <div role="cell">
                      <Input
                        value={row.lat}
                        onChange={(ev) => setRow(row.key, { lat: ev.target.value })}
                        aria-label={`Latitude of point ${n}`}
                        aria-invalid={!!e?.lat}
                        aria-describedby={e?.lat ? `ps-${row.key}-lat` : undefined}
                        inputMode="decimal"
                        autoComplete="off"
                        placeholder="Latitude"
                      />
                      {e?.lat && <FieldError id={`ps-${row.key}-lat`}>{e.lat}</FieldError>}
                    </div>
                    <div role="cell">
                      <Button type="button" variant="ghost" size="icon" className="size-9" onClick={() => removeRow(row.key)} aria-label={`Remove point ${n}`}>
                        <X aria-hidden="true" />
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
            {show && errors.points && <FieldError id="ps-points-error">{errors.points}</FieldError>}
            <div className="mt-3 flex flex-wrap gap-2">
              <Button type="button" variant="outline" size="sm" onClick={addRow} disabled={form.rows.length >= MAX_POINTS}>
                <Plus aria-hidden="true" />
                Add point
              </Button>
              <Button type="button" variant="outline" size="sm" aria-expanded={pasteOpen} onClick={() => setPasteOpen((o) => !o)}>
                <ClipboardPaste aria-hidden="true" />
                Paste from a table
              </Button>
            </div>
            {pasteOpen && (
              <div className="mt-3 flex flex-col gap-2 rounded-xl border bg-muted/30 p-3">
                <Label htmlFor="ps-paste" className="text-[13px]">
                  One point per line: ID, longitude, latitude
                </Label>
                <textarea
                  id="ps-paste"
                  value={pasteText}
                  onChange={(e) => setPasteText(e.target.value)}
                  rows={6}
                  spellCheck={false}
                  placeholder={"id,lon,lat\nstation-1,-105.27,40.01"}
                  className="w-full rounded-lg border border-input bg-card p-2 font-mono text-[13px] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/30"
                  aria-describedby="ps-paste-help"
                />
                <p id="ps-paste-help" className="text-[12.5px] text-muted-foreground">
                  Separate the values with commas, tabs or spaces; a spreadsheet&apos;s copied cells work. A header line is skipped. The points are added to the table.
                </p>
                {pasteProblems.length > 0 && (
                  <div role="alert" className="text-[13px] text-status-failed">
                    <p className="font-medium">Nothing was added. Fix these and try again.</p>
                    <ul className="mt-1 list-disc pl-5">
                      {pasteProblems.slice(0, SHOWN_PROBLEMS).map((p, i) => (
                        <li key={i}>{p.message}</li>
                      ))}
                    </ul>
                    {pasteProblems.length > SHOWN_PROBLEMS && <p className="mt-1">and {pasteProblems.length - SHOWN_PROBLEMS} more.</p>}
                  </div>
                )}
                <div>
                  <Button type="button" size="sm" onClick={addPasted} disabled={pasteText.trim() === ""}>
                    Add to the table
                  </Button>
                </div>
              </div>
            )}
          </fieldset>

          {show && problemCount > 0 && (
            <p role="alert" className="text-[13.5px] text-status-failed">
              {problemCount === 1 ? "One thing needs fixing before this can start." : `${problemCount} things need fixing before this can start.`}
            </p>
          )}
          {serverError && (
            <div role="alert" className="flex items-start gap-2 rounded-lg border border-destructive/25 bg-destructive/5 p-3 text-[13.5px] text-status-failed">
              <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <p className="min-w-0 break-words">{serverError}</p>
            </div>
          )}
        </SheetBody>
        <SheetFooter className="justify-end gap-2.5 px-7 py-4 sm:px-7">
          <Button type="button" variant="outline" className="min-h-10 rounded-2xl px-4 text-[14.5px] font-semibold" onClick={close} disabled={pending}>
            Cancel
          </Button>
          <Button type="button" className="min-h-10 rounded-2xl px-4 text-[14.5px] font-semibold" onClick={() => void submit()} disabled={pending || inventory.loading}>
            {pending ? (
              <>
                <Loader2 className="motion-safe:animate-spin" aria-hidden="true" />
                Starting…
              </>
            ) : (
              "Start point sampling"
            )}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
