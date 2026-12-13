import { sectionHeadingId, stepHeadingId } from "@/components/workspace/draft-step-heading";
import type { DraftField } from "@/lib/workspace/draft-state";
import { SETTINGS_SECTIONS, isSectionAnchor, sectionElementId, sectionOfStep, type Anchor } from "@/lib/workspace/draft-wizard";

const ATTRIBUTE = "data-draft-field";
const REVEALS = "data-draft-reveals";

/** Spread onto the control (or the group) that edits `field`, so that an Edit
 *  link on Review can send focus to it (`focusDraftField`). */
export const draftField = (field: DraftField) => ({ [ATTRIBUTE]: field });

/** Spread onto the button that opens a closed part of the step (a
 *  `DraftCollapsible`) holding the controls for `fields`: `focusDraftField`
 *  presses it when a control is not on screen yet. */
export const revealsDraftField = (...fields: DraftField[]) => ({ [REVEALS]: fields.join(" ") });

const FOCUSABLE =
  'input:not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

/**
 * Scroll the settings page to the section that shows `step` (to the step's own heading when the section
 * holds more than one step, and it is not the first) and move focus to the step's heading, without a second
 * scroll (`focus` false leaves focus where it is: the page opening at an address names a place, it does
 * not move the cursor). Not animated for a person who asked for less motion.
 */
export function scrollToStep(step: Anchor, { focus = true }: { focus?: boolean } = {}): void {
  const section = sectionOfStep(step);
  const lead = SETTINGS_SECTIONS.find((s) => s.id === section)?.anchor;
  const heading = document.getElementById(isSectionAnchor(step) ? sectionHeadingId(section) : stepHeadingId(step)) ?? document.getElementById(sectionHeadingId(section));
  const target = step === lead ? document.getElementById(sectionElementId(section)) : heading;
  const calm = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  target?.scrollIntoView?.({ behavior: calm ? "auto" : "smooth", block: "start" });
  if (focus) heading?.focus({ preventScroll: true });
}

/**
 * Focus the control marked `draftField(field)`: the element itself when it can
 * take focus, else the first control inside it (a group of checkboxes, a panel
 * with a button). A control inside a closed part of the step is not rendered:
 * the button that opens it (`revealsDraftField`) is pressed first, and focus
 * follows once React has drawn the part (a click made from an effect is
 * answered when the effect returns, so not before the next microtask). When
 * the step does not render the control at all (a disabled spatial box, no
 * variables to list), focus goes to the step's heading instead.
 */
export function focusDraftField(field: DraftField, step: Anchor): void {
  // Several sections mark a control `custom` (Where, Climate, Land, Outputs): a problem with a parameter belongs
  // to the section of its step, not to the first one on the page, so that field is looked for in that section only.
  // Any other field is one control on the page, and may be drawn in a drawer outside its section.
  const section = () => document.getElementById(sectionElementId(sectionOfStep(step)));
  const where = <T extends Element>(look: (root: ParentNode) => T | null): T | null =>
    look(section() ?? document) ?? (field === "custom" ? null : look(document));
  const find = () => where((root) => root.querySelector<HTMLElement>(`[${ATTRIBUTE}="${field}"]`));
  const focus = () => {
    const marked = find();
    const target = marked?.matches(FOCUSABLE) ? marked : (marked?.querySelector<HTMLElement>(FOCUSABLE) ?? null);
    const heading =
      document.getElementById(isSectionAnchor(step) ? sectionHeadingId(sectionOfStep(step)) : stepHeadingId(step)) ??
      document.getElementById(sectionHeadingId(sectionOfStep(step)));
    (target ?? heading)?.focus();
  };

  if (!find()) {
    // A drawer opener marked `custom` is one parameter's or process's own: it says nothing of which one this problem
    // is about, so only the disclosure that holds the controls is pressed for that field.
    const opener = where((root) =>
      Array.from(root.querySelectorAll<HTMLElement>(`[${REVEALS}~="${field}"]`)).find(
        (el) => !(field === "custom" && el.getAttribute("aria-haspopup") === "dialog")
      ) ?? null
    );
    if (opener?.getAttribute("aria-expanded") === "false") {
      opener.click();
      queueMicrotask(focus);
      return;
    }
  }
  focus();
}
