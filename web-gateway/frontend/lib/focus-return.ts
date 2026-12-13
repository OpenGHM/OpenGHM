/**
 * Where focus was before a dialog opened, for the dialogs Radix cannot return it for. Radix gives focus back only to
 * a `Trigger` it rendered; a dialog opened from state (a link that asks first, a keyboard shortcut, a confirmation
 * after a button's own handler) has none, so focus fell to `<body>` and a keyboard user started again from the top of
 * the page. This remembers the last control outside any dialog that was focused or pressed, so the `Dialog` and
 * `AlertDialog` wrappers can put focus back on it. A pointer press is recorded too: Safari does not focus a button
 * that is clicked.
 */
let last: HTMLElement | null = null;

const CONTROL = 'button, a[href], input, select, textarea, summary, [tabindex]:not([tabindex="-1"])';
const IN_DIALOG = '[role="dialog"], [role="alertdialog"]';

function remember(target: EventTarget | null, closest: boolean) {
  if (!(target instanceof HTMLElement) || target === document.body) return;
  const element = closest ? target.closest<HTMLElement>(CONTROL) : target;
  if (!element || element.closest(IN_DIALOG)) return;
  last = element;
}

if (typeof document !== "undefined") {
  document.addEventListener("focusin", (event) => remember(event.target, false), true);
  document.addEventListener("pointerdown", (event) => remember(event.target, true), true);
}

/**
 * For a dialog's `onCloseAutoFocus`: when the event was not already handled, puts focus back on the control that was
 * in use before the dialog opened, if it is still on the page. Otherwise Radix does what it always did.
 */
export function returnFocus(event: Event): void {
  if (event.defaultPrevented) return;
  if (!last || !last.isConnected) return;
  event.preventDefault();
  last.focus();
}
