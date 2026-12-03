import type { PublicSnapshot } from '@five-people/contracts';

function element<T extends HTMLElement>(id: string): T {
  const found = document.querySelector<T>(`#${id}`);
  if (!found) throw new Error(`Suggestion cast element #${id} is missing`);
  return found;
}

export function createSuggestionCastView() {
  const forms = [
    { prefix: 'root', inputId: 'root-text' },
    { prefix: 'paid', inputId: 'paid-suggestion-text' },
  ].map(({ prefix, inputId }) => ({
    input: element<HTMLTextAreaElement>(inputId),
    fieldset: element<HTMLFieldSetElement>(`${prefix}-suggestion-cast`),
    names: element<HTMLElement>(`${prefix}-suggestion-cast-names`),
    status: element<HTMLElement>(`${prefix}-suggestion-cast-status`),
  }));
  let available = false;
  const syncDisabled = () => {
    for (const { input, fieldset } of forms)
      fieldset.disabled = !available || input.disabled || input.readOnly;
  };
  const observer = new MutationObserver(syncDisabled);
  for (const { input, status } of forms) {
    input.addEventListener('input', () => {
      status.textContent = '';
    });
    observer.observe(input, {
      attributes: true,
      attributeFilter: ['disabled', 'readonly'],
    });
  }
  syncDisabled();

  const clear = (message: string) => {
    available = false;
    for (const { names, status } of forms) {
      names.replaceChildren();
      status.textContent = message;
    }
    syncDisabled();
  };

  return {
    loading: () => clear('Loading characters...'),
    unavailable: () => clear('Characters unavailable; retrying.'),
    render(agents: PublicSnapshot['agents']) {
      available = true;
      for (const { input, names, status } of forms) {
        names.replaceChildren(
          ...agents.map(({ name }) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = name;
            button.setAttribute('aria-label', `Insert ${name}`);
            button.addEventListener('click', () => {
              if (!available || input.disabled || input.readOnly) return;
              const start = input.selectionStart;
              const end = input.selectionEnd;
              const before = input.value.slice(0, start);
              const after = input.value.slice(end);
              const prefix = before && !/[\s([{]$/u.test(before) ? ' ' : '';
              const suffix =
                after && !/^[\s.,!?;:)\]}]/u.test(after) ? ' ' : '';
              const insertion = `${prefix}${name}${suffix}`;
              if (
                before.length + insertion.length + after.length >
                input.maxLength
              ) {
                status.textContent = 'Not enough space to insert this name.';
                return;
              }
              input.setRangeText(insertion, start, end, 'end');
              input.dispatchEvent(new Event('input', { bubbles: true }));
              status.textContent = '';
              input.focus();
            });
            return button;
          }),
        );
        status.textContent = '';
      }
      syncDisabled();
    },
  };
}
