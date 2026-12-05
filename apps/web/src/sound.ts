const SOUND_KEY = 'five-people-sound';

export function initializeSound() {
  const button = document.querySelector<HTMLButtonElement>('#sound-toggle');
  const state = document.querySelector<HTMLElement>('#sound-state');
  if (!button || !state) throw new Error('Sound controls are missing');

  let enabled = false;
  try {
    enabled = localStorage.getItem(SOUND_KEY) === 'on';
  } catch (error) {
    console.warn('Sound preference could not be loaded:', error);
  }

  const render = () => {
    button.setAttribute('aria-pressed', String(enabled));
    state.textContent = enabled ? 'On' : 'Off';
  };

  window.addEventListener('storage', (event) => {
    if (event.key !== SOUND_KEY && event.key !== null) return;
    enabled = event.newValue === 'on';
    render();
    window.dispatchEvent(
      new CustomEvent('five-people:sound-changed', {
        detail: { enabled },
      }),
    );
  });

  button.addEventListener('click', () => {
    enabled = !enabled;
    try {
      localStorage.setItem(SOUND_KEY, enabled ? 'on' : 'off');
    } catch (error) {
      console.warn('Sound preference could not be saved:', error);
    }
    render();
    window.dispatchEvent(
      new CustomEvent('five-people:sound-changed', {
        detail: { enabled },
      }),
    );
  });

  render();
  window.dispatchEvent(
    new CustomEvent('five-people:sound-changed', {
      detail: { enabled },
    }),
  );
  button.hidden = false;
}
