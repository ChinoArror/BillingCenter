import { customRef, inject, provide, ref, type Directive, type InjectionKey, type Ref } from 'vue';

// v-enter-next on a <form>: Enter moves to the next field; on the last field it submits when the form is valid.
// Textareas keep Enter for new lines, and IME composition (e.g. Japanese input) is never interrupted.
const fieldSelector = 'input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]):not(:disabled):not([readonly]), select:not(:disabled)';

function onKeydown(event: KeyboardEvent) {
  if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229 || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
  const target = event.target as HTMLElement;
  if (!(target instanceof HTMLInputElement || target instanceof HTMLSelectElement)) return;
  const form = event.currentTarget as HTMLFormElement;
  const fields = Array.from(form.querySelectorAll<HTMLElement>(fieldSelector)).filter((el) => el.offsetParent !== null);
  const index = fields.indexOf(target);
  if (index < 0) return;
  event.preventDefault();
  if (index < fields.length - 1) { fields[index + 1].focus(); return; }
  if (form.reportValidity()) form.requestSubmit();
}

export const vEnterNext: Directive<HTMLFormElement> = {
  mounted(el) { el.addEventListener('keydown', onKeydown); },
  unmounted(el) { el.removeEventListener('keydown', onKeydown); },
};

// Runs one submission at a time; later calls while busy are ignored (prevents double submit).
export function singleFlight<T extends unknown[]>(run: (...args: T) => Promise<void>) {
  let busy = false;
  return async (...args: T) => {
    if (busy) return;
    busy = true;
    try { await run(...args); } finally { busy = false; }
  };
}

// Field errors that clear as soon as the person corrects the field, and come back on the next validation if the value
// is still wrong. Pages declare `const errors = useFieldErrors()` instead of a plain ref; every assignment (a new
// validation) increments an epoch that UiField uses to show its error again.
const validationEpochKey: InjectionKey<Ref<number>> = Symbol('validation-epoch');
export function useFieldErrors<T extends Record<string, string> = Record<string, string>>(initial: T = {} as T) {
  const epoch = ref(0);
  let value = initial;
  const errors = customRef<T>((track, trigger) => ({
    get() { track(); return value; },
    set(next) { value = next; epoch.value++; trigger(); },
  }));
  provide(validationEpochKey, epoch);
  return errors;
}
export function useValidationEpoch() { return inject(validationEpochKey, null); }
