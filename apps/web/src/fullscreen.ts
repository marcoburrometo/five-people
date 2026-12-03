export function initializeFullscreen() {
  const page = document.querySelector<HTMLElement>('.live-room-page');
  const button = document.querySelector<HTMLButtonElement>('#room-fullscreen');
  const focusButton = document.querySelector<HTMLButtonElement>('#room-focus');
  const status = document.querySelector<HTMLElement>('#fullscreen-status');
  if (!page || !button || !focusButton || !status)
    throw new Error('Fullscreen controls are missing');
  if (!document.fullscreenEnabled || !page.requestFullscreen) return;

  const render = () => {
    const active = document.fullscreenElement === page;
    button.textContent = active ? 'Exit full screen' : 'Full screen';
    focusButton.hidden = !active;
    if (!active) {
      delete page.dataset.roomFocus;
      focusButton.setAttribute('aria-pressed', 'false');
    }
  };
  document.addEventListener('fullscreenchange', render);
  focusButton.addEventListener('click', () => {
    const expanded = page.dataset.roomFocus !== 'true';
    page.dataset.roomFocus = String(expanded);
    focusButton.setAttribute('aria-pressed', String(expanded));
    if (!expanded && focusButton.getClientRects().length === 0) button.focus();
  });
  button.addEventListener('click', async () => {
    status.textContent = '';
    try {
      if (document.fullscreenElement === page) await document.exitFullscreen();
      else await page.requestFullscreen();
    } catch (error) {
      console.error('Fullscreen unavailable:', error);
      status.textContent =
        'Full screen is unavailable. Try again or use your browser controls.';
    }
  });
  render();
  button.hidden = false;
}
