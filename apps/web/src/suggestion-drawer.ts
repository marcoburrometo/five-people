export function initializeSuggestionDrawer() {
  const drawer = document.querySelector<HTMLDialogElement>(
    '#suggestions-drawer',
  );
  const open = document.querySelector<HTMLButtonElement>('#suggestions-open');
  const close = document.querySelector<HTMLButtonElement>('#suggestions-close');
  const accountLink = document.querySelector<HTMLAnchorElement>(
    '#suggestions-account-link',
  );
  const accountHeading =
    document.querySelector<HTMLElement>('#account-heading');
  if (!drawer || !open || !close || !accountLink || !accountHeading)
    throw new Error('Suggestion drawer elements are missing');

  const show = () => {
    if (drawer.open) return;
    drawer.showModal();
    document.documentElement.classList.add('suggestions-open');
  };
  open.addEventListener('click', show);
  close.addEventListener('click', () => drawer.close());
  drawer.addEventListener('close', () => {
    if (!drawer.open)
      document.documentElement.classList.remove('suggestions-open');
  });
  drawer.addEventListener('click', (event) => {
    if (event.target === drawer) drawer.close();
  });
  accountLink.addEventListener('click', (event) => {
    event.preventDefault();
    drawer.close();
    accountHeading.focus();
    accountHeading.scrollIntoView();
  });
  if (new URL(location.href).searchParams.has('suggestion_purchase')) show();
}
