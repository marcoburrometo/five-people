export function initializeSuggestionDrawer() {
  const drawer = document.querySelector<HTMLDialogElement>(
    '#suggestions-drawer',
  );
  const open = document.querySelector<HTMLButtonElement>('#suggestions-open');
  const close = document.querySelector<HTMLButtonElement>('#suggestions-close');
  const addCredits = document.querySelector<HTMLButtonElement>('#wallet-add');
  const suggestionWallet = document.querySelector<HTMLButtonElement>(
    '#suggestion-wallet-open',
  );
  const wallet = document.querySelector<HTMLDialogElement>('#wallet-drawer');
  const walletClose =
    document.querySelector<HTMLButtonElement>('#wallet-close');
  const walletBack = document.querySelector<HTMLButtonElement>(
    '#wallet-back-to-suggestion',
  );
  const walletAccountLink = document.querySelector<HTMLAnchorElement>(
    '#wallet-account-link',
  );
  const topUpsHeading = document.querySelector<HTMLElement>(
    '#wallet-topups-heading',
  );
  const accountLink = document.querySelector<HTMLAnchorElement>(
    '#suggestions-account-link',
  );
  const signInLink = document.querySelector<HTMLAnchorElement>(
    '#suggestions-signin-link',
  );
  const accountHeading =
    document.querySelector<HTMLElement>('#account-heading');
  const paidPanel = document.querySelector<HTMLElement>('#paid-suggestions');
  const paidInput = document.querySelector<HTMLTextAreaElement>(
    '#paid-suggestion-text',
  );
  const rootPanel = document.querySelector<HTMLElement>('#root-suggestion');
  const rootInput = document.querySelector<HTMLTextAreaElement>('#root-text');
  const paidForm = document.querySelector<HTMLFormElement>(
    '#paid-suggestion-form',
  );
  const rootForm = document.querySelector<HTMLFormElement>('#root-form');
  if (
    !drawer ||
    !open ||
    !close ||
    !addCredits ||
    !suggestionWallet ||
    !wallet ||
    !walletClose ||
    !walletBack ||
    !walletAccountLink ||
    !topUpsHeading ||
    !accountLink ||
    !signInLink ||
    !accountHeading ||
    !paidPanel ||
    !paidInput ||
    !rootPanel ||
    !rootInput ||
    !paidForm ||
    !rootForm
  )
    throw new Error('Suggestion drawer elements are missing');

  const drawers = [drawer, wallet];
  const show = (target: HTMLDialogElement) => {
    for (const other of drawers)
      if (other !== target && other.open) other.close();
    if (!target.open) target.showModal();
    document.documentElement.classList.add('suggestions-open');
  };
  const showSuggestion = () => {
    show(drawer);
    let target: HTMLElement = accountLink.hidden ? close : accountLink;
    let content: HTMLElement = target;
    if (!paidPanel.hidden) {
      target = paidInput.disabled ? paidForm : paidInput;
      content = paidForm;
    } else if (!rootPanel.hidden) {
      target = rootInput.disabled ? rootForm : rootInput;
      content = rootForm;
    }
    target.focus({ preventScroll: true });
    content.scrollIntoView({ block: 'start' });
  };
  open.addEventListener('click', showSuggestion);
  walletBack.addEventListener('click', showSuggestion);
  const showWallet = () => {
    show(wallet);
    topUpsHeading.focus();
    topUpsHeading.scrollIntoView({ block: 'center' });
  };
  addCredits.addEventListener('click', showWallet);
  suggestionWallet.addEventListener('click', showWallet);
  for (const [dialog, closeButton, links] of [
    [drawer, close, [accountLink, signInLink]],
    [wallet, walletClose, [walletAccountLink]],
  ] as const) {
    closeButton.addEventListener('click', () => dialog.close());
    dialog.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        dialog.close();
      }
    });
    dialog.addEventListener('close', () => {
      if (!drawers.some((entry) => entry.open)) {
        document.documentElement.classList.remove('suggestions-open');
        if (
          dialog === wallet &&
          document.activeElement === document.body &&
          !addCredits.disabled
        )
          addCredits.focus({ preventScroll: true });
      }
    });
    dialog.addEventListener('click', (event) => {
      if (event.target !== dialog) return;
      const bounds = dialog.getBoundingClientRect();
      if (
        event.clientX < bounds.left ||
        event.clientX >= bounds.right ||
        event.clientY < bounds.top ||
        event.clientY >= bounds.bottom
      )
        dialog.close();
    });
    for (const link of links)
      link.addEventListener('click', (event) => {
        event.preventDefault();
        dialog.close();
        accountHeading.focus();
        accountHeading.scrollIntoView();
      });
  }
  const params = new URL(location.href).searchParams;
  if (params.has('wallet_topup')) show(wallet);
  else if (params.has('suggestion_purchase')) show(drawer);
}
