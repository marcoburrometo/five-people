const THEME_KEY = 'five-people-theme';
type Theme = 'light' | 'dark';

export function initializeTheme() {
  const button = document.querySelector<HTMLButtonElement>('#theme-toggle');
  const state = document.querySelector<HTMLElement>('#theme-state');
  if (!button || !state) throw new Error('Theme controls are missing');

  const root = document.documentElement;
  const system = window.matchMedia('(prefers-color-scheme: dark)');
  let choice: Theme | undefined =
    root.dataset.themePreference === 'light' ||
    root.dataset.themePreference === 'dark'
      ? root.dataset.themePreference
      : undefined;

  const render = () => {
    const dark = choice ? choice === 'dark' : system.matches;
    root.dataset.theme = dark ? 'dark' : 'light';
    button.setAttribute('aria-pressed', String(dark));
    state.textContent = dark ? 'On' : 'Off';
  };
  system.addEventListener('change', render);
  window.addEventListener('storage', (event) => {
    if (event.key !== THEME_KEY && event.key !== null) return;
    choice =
      event.newValue === 'light' || event.newValue === 'dark'
        ? event.newValue
        : undefined;
    if (choice) root.dataset.themePreference = choice;
    else delete root.dataset.themePreference;
    render();
  });
  button.addEventListener('click', () => {
    const current = choice ?? (system.matches ? 'dark' : 'light');
    choice = current === 'dark' ? 'light' : 'dark';
    root.dataset.themePreference = choice;
    try {
      localStorage.setItem(THEME_KEY, choice);
    } catch (error) {
      console.warn('Theme preference could not be saved:', error);
    }
    render();
  });
  render();
  button.hidden = false;
}
