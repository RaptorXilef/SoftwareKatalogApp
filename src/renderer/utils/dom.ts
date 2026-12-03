export function qs(root: ParentNode, selector: string): HTMLElement | null {
  return root.querySelector<HTMLElement>(selector);
}

export function qsa(root: ParentNode, selector: string): NodeListOf<HTMLElement> {
  return root.querySelectorAll<HTMLElement>(selector);
}

export function qsInput(root: ParentNode, selector: string): HTMLInputElement | null {
  return root.querySelector<HTMLInputElement>(selector);
}

export function qsaInputs(root: ParentNode, selector: string): NodeListOf<HTMLInputElement> {
  return root.querySelectorAll<HTMLInputElement>(selector);
}

export function qsSelect(root: ParentNode, selector: string): HTMLSelectElement | null {
  return root.querySelector<HTMLSelectElement>(selector);
}

export function qsTextarea(root: ParentNode, selector: string): HTMLTextAreaElement | null {
  return root.querySelector<HTMLTextAreaElement>(selector);
}

export function qsButton(root: ParentNode, selector: string): HTMLButtonElement | null {
  return root.querySelector<HTMLButtonElement>(selector);
}

export function closestEl(target: EventTarget | null, selector: string): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  return target.closest<HTMLElement>(selector);
}

export function closestButton(target: EventTarget | null, selector: string): HTMLButtonElement | null {
  if (!(target instanceof Element)) return null;
  return target.closest<HTMLButtonElement>(selector);
}

export function closestInput(target: EventTarget | null, selector: string): HTMLInputElement | null {
  if (!(target instanceof Element)) return null;
  return target.closest<HTMLInputElement>(selector);
}

export function closestSelect(target: EventTarget | null, selector: string): HTMLSelectElement | null {
  if (!(target instanceof Element)) return null;
  return target.closest<HTMLSelectElement>(selector);
}
