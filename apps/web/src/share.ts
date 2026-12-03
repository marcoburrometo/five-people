export function initializeShareRoom() {
  const button = document.querySelector<HTMLButtonElement>('#share-room');
  const status = document.querySelector<HTMLElement>('#share-status');
  const linkLabel =
    document.querySelector<HTMLLabelElement>('#share-link-label');
  const link = document.querySelector<HTMLInputElement>('#share-link');
  if (!button || !status || !linkLabel || !link)
    throw new Error('Share controls are missing');

  const url = new URL('/', window.location.origin).href;
  link.value = url;
  button.addEventListener('click', async () => {
    status.textContent = '';
    linkLabel.hidden = true;
    button.disabled = true;
    try {
      if (navigator.share) {
        await navigator.share({ title: 'Five People', url });
      } else if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
        status.textContent = 'Room link copied.';
      } else {
        status.textContent = 'Copy the room link below.';
        linkLabel.hidden = false;
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      console.error('Sharing the room failed:', error);
      status.textContent = 'Could not share the room. Copy the link below.';
      linkLabel.hidden = false;
    } finally {
      button.disabled = false;
    }
  });
  button.hidden = false;
}
