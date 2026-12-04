import { fireEvent, within } from "@testing-library/react";

/** Test helpers for a dataset or file chosen with radio cards (`CandidateChoice`): each radio carries the candidate's value. */
const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The radio group of a field; a closed choice (a summary and a button) is opened first. */
export const group = (scope: HTMLElement, label: string): HTMLElement => {
  const open = within(scope).queryByRole("radiogroup", { name: label });
  if (open) return open;
  const button = within(scope).getByRole("button", {
    name: new RegExp(`^(Select|Change) dataset for ${escape(label)}$`),
    expanded: false,
  });
  fireEvent.click(button);
  return within(scope).getByRole("radiogroup", { name: label });
};

export const radios = (scope: HTMLElement, label: string): HTMLInputElement[] =>
  within(group(scope, label)).getAllByRole("radio") as HTMLInputElement[];

/** The values of the candidates of a field, in order (the constant and "Not set" have none). */
export const values = (scope: HTMLElement, label: string): string[] =>
  radios(scope, label).flatMap((r) => (r.value && r.value !== "on" ? [r.value] : []));

/** The value of the selected candidate, "" when none is. */
export const chosen = (scope: HTMLElement, label: string): string => {
  const on = radios(scope, label).find((r) => r.checked);
  return on && on.value !== "on" ? on.value : "";
};

/** Choose the candidate with this value. */
export const choose = (scope: HTMLElement, label: string, value: string): void => {
  const radio = radios(scope, label).find((r) => r.value === value);
  if (!radio) throw new Error(`no candidate ${value} in ${label}`);
  fireEvent.click(radio);
};
