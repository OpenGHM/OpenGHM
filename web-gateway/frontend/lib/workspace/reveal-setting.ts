/**
 * Takes a person to a setting of the settings page: the essentials banner's Continue, a Fix link and the like.
 * Ids are the ones `SettingRow` is given (`data-setting-row`, and `data-setting-action` on its button): init key paths
 * ("MT_Precip.Primary"), `parameter:<path>`, `process:<id>`, "period", "variables". They hold dots and colons, so
 * the attributes are compared here and never put in a CSS selector.
 */

const ROW_ATTRIBUTE = "data-setting-row";
const ACTION_ATTRIBUTE = "data-setting-action";

const withAttribute = (attribute: string, id: string): HTMLElement | null =>
  Array.from(document.querySelectorAll<HTMLElement>(`[${attribute}]`)).find((el) => el.getAttribute(attribute) === id) ?? null;

/** Whether the person asked the system for less motion (smooth scrolling then jumps instead). */
export const prefersReducedMotion = (): boolean =>
  typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Scrolls `element` to the middle of the window, smoothly unless the person asked for less motion. */
export function scrollToElement(element: HTMLElement): void {
  if (typeof element.scrollIntoView !== "function") return;
  element.scrollIntoView({ block: "center", behavior: prefersReducedMotion() ? "auto" : "smooth" });
}

/**
 * Scrolls the row of setting `id` into view and gives focus to its action button; with `open` it also presses the
 * button, which opens the row's drawer (the drawer then manages focus itself). A row with no button (a Locked one)
 * is scrolled to and nothing is focused. Falls back to a button whose action id is `id` when no row has it.
 * Returns false when the page has neither.
 */
export function revealSetting(id: string, opts: { open?: boolean } = {}): boolean {
  const row = withAttribute(ROW_ATTRIBUTE, id);
  const action = row
    ? (Array.from(row.querySelectorAll<HTMLElement>(`[${ACTION_ATTRIBUTE}]`)).find((el) => el.getAttribute(ACTION_ATTRIBUTE) === id) ??
      row.querySelector<HTMLElement>(`[${ACTION_ATTRIBUTE}]`))
    : withAttribute(ACTION_ATTRIBUTE, id);
  const target = row ?? action;
  if (!target) return false;
  scrollToElement(target);
  if (action) {
    action.focus({ preventScroll: true });
    if (opts.open) action.click();
  }
  return true;
}
