import {
  type CreditBalance,
  type SuggestionCheckoutRequest,
  SuggestionCheckoutRequestSchema,
  SuggestionPurchaseIdSchema,
  WalletConfigSchema,
  type WalletSuggestionView,
  WalletSuggestionViewSchema,
  WalletTopUpViewSchema,
  WalletViewSchema,
} from '@five-people/contracts';
import type { User } from './live-auth.js';
import { apiUrl } from './live-transport.js';

function element<T extends HTMLElement>(id: string): T {
  const found = document.querySelector<T>(`#${id}`);
  if (!found) throw new Error(`Wallet element #${id} is missing`);
  return found;
}

export function initializeWalletSuggestions(
  onBalanceChange: (balance: CreditBalance | undefined) => void,
  onSuggestionStatus: (
    id: string,
    status: WalletSuggestionView['status'],
    message: string,
  ) => void,
) {
  const panel = element<HTMLElement>('paid-suggestions');
  const walletPanel = element<HTMLElement>('wallet-panel');
  const walletPrompt = element<HTMLElement>('wallet-account-prompt');
  const summary = element<HTMLElement>('wallet-summary');
  const balanceStatus = element<HTMLElement>('wallet-balance-status');
  const packs = element<HTMLElement>('wallet-packs');
  const topUpIntro = element<HTMLElement>('wallet-topups-intro');
  const topUpStatus = element<HTMLElement>('wallet-topup-status');
  const history = element<HTMLOListElement>('wallet-history');
  const form = element<HTMLFormElement>('paid-suggestion-form');
  const text = element<HTMLTextAreaElement>('paid-suggestion-text');
  const status = element<HTMLElement>('paid-suggestion-status');
  const submit = element<HTMLButtonElement>('paid-suggestion-submit');
  const fresh = element<HTMLButtonElement>('paid-suggestion-new');
  const heading = element<HTMLElement>('wallet-heading');
  const notice = element<HTMLElement>('wallet-mode-notice');
  const suggestionNotice = element<HTMLElement>('suggestion-mode-notice');
  const policies = element<HTMLElement>('wallet-policies');
  const shortcut = element<HTMLElement>('wallet-shortcut');
  const shortcutCount = element<HTMLElement>('wallet-shortcut-count');
  const shortcutLabel = element<HTMLElement>('wallet-shortcut-label');
  const addCredits = element<HTMLButtonElement>('wallet-add');
  const suggestionWallet = element<HTMLButtonElement>('suggestion-wallet-open');
  const availableCount = element<HTMLElement>('wallet-available');
  const reservedCount = element<HTMLElement>('wallet-reserved');
  let user: User | undefined;
  let revision = 0;
  let request: SuggestionCheckoutRequest | undefined;
  let suggestionId: string | undefined;
  let topUpTimer: ReturnType<typeof setTimeout> | undefined;
  let suggestionTimer: ReturnType<typeof setTimeout> | undefined;
  let lastSuggestionFeedback:
    | Pick<WalletSuggestionView, 'id' | 'status'>
    | undefined;
  let busy = false;
  let cost = 0;
  let available = 0;
  let balanceLoaded = false;
  let deficit = 0;
  let live = false;
  let suggestionsEnabled = false;
  let topUpsEnabled = false;
  let topUpBusy = false;
  const key = (kind: string) =>
    `five-people:wallet:${live ? 'live' : 'test'}:${user?.uid}:${kind}`;

  const api = async (path: string, init: RequestInit = {}) => {
    const account = user;
    if (!account) throw new Error('Signed out');
    return fetch(apiUrl(path), {
      ...init,
      cache: 'no-store',
      headers: {
        ...init.headers,
        Authorization: `Bearer ${await account.getIdToken()}`,
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      },
    });
  };
  const updateSubmit = () => {
    const needsCredits =
      balanceLoaded && suggestionsEnabled && available < cost && deficit === 0;
    submit.disabled =
      !suggestionsEnabled ||
      busy ||
      Boolean(suggestionId) ||
      available < cost ||
      deficit > 0;
    suggestionWallet.textContent =
      needsCredits && topUpsEnabled ? 'Add credits to continue' : 'Add credits';
    suggestionWallet.setAttribute(
      'data-needed',
      String(needsCredits && topUpsEnabled),
    );
  };
  const updateTopUps = () => {
    addCredits.disabled = !topUpsEnabled;
    suggestionWallet.disabled = !topUpsEnabled;
    for (const button of packs.querySelectorAll<HTMLButtonElement>('button'))
      button.disabled = !topUpsEnabled || topUpBusy;
  };
  const showSummary = (message: string) => {
    summary.textContent = message;
    balanceStatus.textContent = message;
  };
  const showBalance = (balance: CreditBalance | undefined) => {
    availableCount.textContent = balance
      ? String(balance.availableCredits)
      : '—';
    reservedCount.textContent = balance ? String(balance.reservedCredits) : '—';
    shortcutCount.textContent = availableCount.textContent;
    shortcutLabel.textContent = balance
      ? `credit${balance.availableCredits === 1 ? '' : 's'} available`
      : 'balance unavailable';
    onBalanceChange(balance);
  };
  const refreshWallet = async (currentRevision: number) => {
    try {
      const response = await api('/api/wallet');
      if (!response.ok) throw new Error('Wallet unavailable');
      const wallet = WalletViewSchema.parse(await response.json());
      if (currentRevision !== revision) return;
      available = wallet.balance.availableCredits;
      deficit = wallet.balance.creditDeficit ?? 0;
      balanceLoaded = true;
      showBalance(wallet.balance);
      showSummary(
        `${available} credit${available === 1 ? '' : 's'} available. Each suggestion costs ${cost} credit${cost === 1 ? '' : 's'}. Credits are non-transferable and don't expire.${deficit > 0 ? ` Balance adjustment: ${deficit} credit${deficit === 1 ? '' : 's'} outstanding. New suggestions are paused; top-ups and released credits cover this first. No automatic charge is made.` : ''}${!suggestionsEnabled ? ' New suggestions are temporarily paused.' : ''}`,
      );
      history.replaceChildren(
        ...wallet.transactions.map((entry) => {
          const item = document.createElement('li');
          const change = entry.availableDelta || -entry.reservedDelta;
          item.textContent =
            entry.kind === 'payment-adjustment'
              ? `${entry.createdAt} · Payment adjustment: ${entry.amount} credits. See your current balance and any deficit.`
              : `${entry.createdAt} · ${entry.kind} · ${change > 0 ? '+' : ''}${change}`;
          return item;
        }),
      );
      updateSubmit();
    } catch {
      if (currentRevision !== revision) return;
      showSummary(
        "Couldn't load your balance. Check your connection or reload the page to try again.",
      );
      available = 0;
      balanceLoaded = false;
      showBalance(undefined);
      updateSubmit();
    }
  };
  const pollTopUp = async (id: string, currentRevision: number) => {
    try {
      const response = await api(`/api/wallet/topups/${id}`);
      if (!response.ok) throw new Error('Top-up status unavailable');
      const topUp = WalletTopUpViewSchema.parse(await response.json());
      if (currentRevision !== revision) return;
      if (topUp.status === 'pending') {
        topUpStatus.textContent =
          'Waiting for signed payment confirmation. Returning from or cancelling Checkout does not add credits.';
        topUpTimer = setTimeout(
          () => void pollTopUp(id, currentRevision),
          3000,
        );
        return;
      }
      sessionStorage.removeItem(key('topup'));
      topUpStatus.textContent =
        topUp.status === 'paid'
          ? `${live ? 'Payment' : 'Test payment'} verified: ${topUp.credits} credits credited once, covering any existing deficit first.`
          : `Checkout ${topUp.status}. No credits were added.`;
      await refreshWallet(currentRevision);
    } catch {
      if (currentRevision !== revision) return;
      topUpStatus.textContent = 'Top-up status unavailable; retrying.';
      topUpTimer = setTimeout(() => void pollTopUp(id, currentRevision), 3000);
    }
  };
  const pollSuggestion = async (id: string, currentRevision: number) => {
    try {
      const response = await api(`/api/wallet/suggestions/${id}`);
      if (!response.ok) throw new Error('Suggestion status unavailable');
      const view = WalletSuggestionViewSchema.parse(await response.json());
      if (currentRevision !== revision) return;
      suggestionId = view.id;
      sessionStorage.setItem(key('suggestion'), view.id);
      window.dispatchEvent(new Event('suggestion-queued'));
      const message = {
        queued: `Suggestion #${view.sequence} is in the public queue. ${view.cost} credit${view.cost === 1 ? ' is' : 's are'} held until it enters the story.`,
        applied: `Your suggestion has entered the story. ${view.cost} credit${view.cost === 1 ? ' was' : 's were'} spent.`,
        released: `Your suggestion was cancelled before entering the story. ${view.cost} credit${view.cost === 1 ? ' was' : 's were'} released; this may first cover a balance adjustment.`,
      }[view.status];
      if (
        !lastSuggestionFeedback ||
        lastSuggestionFeedback.id !== view.id ||
        lastSuggestionFeedback.status !== view.status
      ) {
        lastSuggestionFeedback = { id: view.id, status: view.status };
        onSuggestionStatus(view.id, view.status, message);
      }
      status.textContent = message;
      await refreshWallet(currentRevision);
      if (view.status === 'queued')
        suggestionTimer = setTimeout(
          () => void pollSuggestion(id, currentRevision),
          3000,
        );
    } catch {
      if (currentRevision !== revision) return;
      status.textContent = 'Suggestion status unavailable; retrying.';
      suggestionTimer = setTimeout(
        () => void pollSuggestion(id, currentRevision),
        3000,
      );
    }
  };

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!user || busy || suggestionId || !suggestionsEnabled || deficit > 0)
      return;
    const currentRevision = revision;
    const command = SuggestionCheckoutRequestSchema.safeParse(
      request ?? { idempotencyKey: crypto.randomUUID(), text: text.value },
    );
    if (!command.success) {
      status.textContent = 'Enter 1–120 characters on a single line.';
      return;
    }
    request = command.data;
    busy = true;
    updateSubmit();
    text.disabled = true;
    status.textContent =
      'Checking your suggestion. Credits are held only if it passes moderation and enters the queue.';
    void (async () => {
      try {
        sessionStorage.setItem(key('request'), JSON.stringify(command.data));
        sessionStorage.removeItem(key('draft'));
        const response = await api('/api/wallet/suggestions', {
          method: 'POST',
          body: JSON.stringify(command.data),
        });
        if (currentRevision !== revision) return;
        if (response.status === 402 || response.status === 422) {
          sessionStorage.removeItem(key('request'));
          request = undefined;
          text.disabled = false;
          status.textContent =
            response.status === 402
              ? deficit > 0
                ? 'New suggestions are paused while your balance is adjusted. No credits were held.'
                : 'Not enough available credits. Add credits to your wallet, then try again. No credits were held.'
              : "This suggestion didn't pass moderation. No credits were held. Edit it and try again.";
          return;
        }
        if (response.status === 503) {
          status.textContent =
            'We couldn’t add your suggestion right now. No credits were spent; retry this same request.';
          return;
        }
        if (!response.ok) throw new Error('Suggestion unavailable');
        const view = WalletSuggestionViewSchema.parse(await response.json());
        suggestionId = view.id;
        void pollSuggestion(view.id, currentRevision);
      } catch {
        if (currentRevision !== revision) return;
        status.textContent =
          "We couldn't confirm the result. Retry this same request; its text is locked to prevent a duplicate submission.";
      } finally {
        if (currentRevision === revision) {
          busy = false;
          updateSubmit();
        }
      }
    })();
  });
  fresh.addEventListener('click', () => {
    if (!user || busy) return;
    sessionStorage.removeItem(key('request'));
    sessionStorage.removeItem(key('suggestion'));
    sessionStorage.removeItem(key('draft'));
    request = undefined;
    suggestionId = undefined;
    lastSuggestionFeedback = undefined;
    form.reset();
    text.disabled = false;
    status.textContent = '';
    updateSubmit();
  });

  return async (account?: User, isRoot = false) => {
    revision += 1;
    const currentRevision = revision;
    if (topUpTimer) clearTimeout(topUpTimer);
    if (suggestionTimer) clearTimeout(suggestionTimer);
    user = account;
    request = undefined;
    suggestionId = undefined;
    lastSuggestionFeedback = undefined;
    busy = false;
    available = 0;
    balanceLoaded = false;
    deficit = 0;
    suggestionsEnabled = false;
    topUpsEnabled = false;
    topUpBusy = false;
    panel.hidden = !account || isRoot;
    walletPanel.hidden = panel.hidden;
    walletPrompt.hidden = !panel.hidden;
    shortcut.hidden = panel.hidden;
    showBalance(undefined);
    shortcutLabel.textContent = 'loading credits';
    form.reset();
    showSummary('Loading wallet...');
    packs.replaceChildren();
    topUpIntro.textContent = 'Loading available packs...';
    updateTopUps();
    status.textContent = '';
    topUpStatus.textContent = '';
    history.replaceChildren();
    policies.replaceChildren();
    text.disabled = true;
    submit.disabled = true;
    fresh.disabled = true;
    if (!account || isRoot) return;
    try {
      const response = await fetch(apiUrl('/api/wallet/config'), {
        cache: 'no-store',
      });
      if (currentRevision !== revision) return;
      if (!response.ok) throw new Error('Wallet disabled');
      const config = WalletConfigSchema.parse(await response.json());
      cost = config.suggestionCost;
      live = config.mode === 'live';
      suggestionsEnabled = config.suggestionsEnabled !== false;
      topUpsEnabled = config.topUpsEnabled !== false;
      heading.textContent = live ? 'Your credit wallet' : 'Your test wallet';
      notice.textContent = live
        ? 'Payments are processed by Stripe. Prices include applicable taxes. Credits do not guarantee a particular story outcome.'
        : 'Stripe test mode only. Use fictional test data; never enter real card details.';
      suggestionNotice.textContent = live
        ? 'Credits are held after approval and spent when introduced into the story.'
        : notice.textContent;
      packs.setAttribute(
        'aria-label',
        live ? 'Credit top-ups' : 'Test credit top-ups',
      );
      for (const [label, href] of [
        ['Terms', config.termsUrl],
        ['Privacy', config.privacyUrl],
        ['Support', config.supportUrl],
      ] as const) {
        if (!href) continue;
        const url = new URL(href);
        if (url.protocol !== 'https:')
          throw new Error('Invalid wallet policy URL');
        const link = document.createElement('a');
        link.href = url.href;
        link.textContent = label;
        policies.append(link, document.createTextNode(' '));
      }
      policies.hidden = policies.childElementCount === 0;
      if (!topUpsEnabled)
        topUpStatus.textContent =
          'New top-ups are temporarily disabled. Existing payments continue to settle.';
      topUpIntro.textContent = topUpsEnabled
        ? 'Choose a pack to continue to Stripe Checkout.'
        : 'Credit purchases are currently unavailable.';
      packs.replaceChildren(
        ...config.packs.map((pack) => {
          const button = document.createElement('button');
          button.type = 'button';
          const price = new Intl.NumberFormat(undefined, {
            style: 'currency',
            currency: config.currency,
          }).format(pack.amount / 100);
          button.className = 'wallet-pack';
          const label = document.createElement('span');
          label.textContent = `Add ${pack.credits} credit${pack.credits === 1 ? '' : 's'}`;
          const amount = document.createElement('span');
          amount.className = 'wallet-pack-price';
          amount.textContent = `${price}${live ? '' : ' (test mode)'}`;
          button.append(label, document.createTextNode(' '), amount);
          button.addEventListener('click', () => {
            if (topUpBusy || !topUpsEnabled) return;
            topUpBusy = true;
            label.textContent = 'Opening Stripe Checkout...';
            topUpStatus.textContent = 'Opening Stripe Checkout...';
            updateTopUps();
            void (async () => {
              try {
                const created = await api('/api/wallet/topups', {
                  method: 'POST',
                  body: JSON.stringify({
                    idempotencyKey: crypto.randomUUID(),
                    packId: pack.id,
                  }),
                });
                if (!created.ok) throw new Error('Top-up unavailable');
                const topUp = WalletTopUpViewSchema.parse(await created.json());
                if (currentRevision !== revision) return;
                if (!topUp.checkoutUrl) throw new Error('Checkout URL missing');
                const url = new URL(topUp.checkoutUrl);
                if (
                  url.origin !== 'https://checkout.stripe.com' ||
                  url.username ||
                  url.password
                )
                  throw new Error('Invalid checkout URL');
                if (!request && !suggestionId)
                  sessionStorage.setItem(key('draft'), text.value);
                sessionStorage.setItem(key('topup'), topUp.id);
                location.assign(url.href);
              } catch {
                if (currentRevision !== revision) return;
                topUpStatus.textContent =
                  'Could not start Checkout. Check your top-up status before retrying; payment confirmation can arrive later.';
                topUpBusy = false;
                label.textContent = `Add ${pack.credits} credit${pack.credits === 1 ? '' : 's'}`;
                updateTopUps();
              }
            })();
          });
          return button;
        }),
      );
      updateTopUps();
      const savedRequest = sessionStorage.getItem(key('request'));
      request = savedRequest
        ? SuggestionCheckoutRequestSchema.parse(JSON.parse(savedRequest))
        : undefined;
      const savedSuggestion = sessionStorage.getItem(key('suggestion'));
      suggestionId = savedSuggestion
        ? SuggestionPurchaseIdSchema.parse(savedSuggestion)
        : undefined;
      text.value = request?.text ?? sessionStorage.getItem(key('draft')) ?? '';
      text.disabled = Boolean(request || suggestionId);
      fresh.disabled = false;
      await refreshWallet(currentRevision);
      if (suggestionId) void pollSuggestion(suggestionId, currentRevision);
      const returned =
        new URL(location.href).searchParams.get('wallet_topup') ??
        sessionStorage.getItem(key('topup'));
      if (returned) {
        const id = SuggestionPurchaseIdSchema.safeParse(returned);
        if (id.success) void pollTopUp(id.data, currentRevision);
      }
    } catch {
      if (currentRevision !== revision) return;
      topUpsEnabled = false;
      topUpIntro.textContent =
        'Credit packs are unavailable. Reload the page to try again.';
      updateTopUps();
      showBalance(undefined);
      showSummary('Wallet unavailable or not configured.');
    }
  };
}
