import {
  type SuggestionCheckoutRequest,
  SuggestionCheckoutRequestSchema,
  SuggestionPurchaseIdSchema,
  WalletConfigSchema,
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

export function initializeWalletSuggestions() {
  const panel = element<HTMLElement>('paid-suggestions');
  const summary = element<HTMLElement>('wallet-summary');
  const packs = element<HTMLElement>('wallet-packs');
  const topUpStatus = element<HTMLElement>('wallet-topup-status');
  const checkout = element<HTMLAnchorElement>('wallet-checkout');
  const history = element<HTMLOListElement>('wallet-history');
  const form = element<HTMLFormElement>('paid-suggestion-form');
  const text = element<HTMLTextAreaElement>('paid-suggestion-text');
  const status = element<HTMLElement>('paid-suggestion-status');
  const submit = element<HTMLButtonElement>('paid-suggestion-submit');
  const fresh = element<HTMLButtonElement>('paid-suggestion-new');
  const heading = element<HTMLElement>('paid-suggestions-heading');
  const notice = element<HTMLElement>('wallet-mode-notice');
  const policies = element<HTMLElement>('wallet-policies');
  let user: User | undefined;
  let revision = 0;
  let request: SuggestionCheckoutRequest | undefined;
  let suggestionId: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let busy = false;
  let cost = 0;
  let available = 0;
  let deficit = 0;
  let live = false;
  let suggestionsEnabled = false;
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
    submit.disabled =
      !suggestionsEnabled ||
      busy ||
      Boolean(suggestionId) ||
      available < cost ||
      deficit > 0;
  };
  const refreshWallet = async (currentRevision: number) => {
    try {
      const response = await api('/api/wallet');
      if (!response.ok) throw new Error('Wallet unavailable');
      const wallet = WalletViewSchema.parse(await response.json());
      if (currentRevision !== revision) return;
      available = wallet.balance.availableCredits;
      deficit = wallet.balance.creditDeficit ?? 0;
      summary.textContent = `Available: ${available} credit${available === 1 ? '' : 's'}. Held: ${wallet.balance.reservedCredits} credit${wallet.balance.reservedCredits === 1 ? '' : 's'}. Each suggestion costs ${cost} credit${cost === 1 ? '' : 's'}. Credits are non-transferable and don't expire.${deficit > 0 ? ` Balance adjustment: ${deficit} credit${deficit === 1 ? '' : 's'} outstanding. New suggestions are paused; top-ups and released credits cover this first. No automatic charge is made.` : ''}${!suggestionsEnabled ? ' New suggestions are temporarily paused.' : ''}`;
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
      summary.textContent =
        "Couldn't load your balance. Check your connection or reload the page to try again.";
      available = 0;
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
        timer = setTimeout(() => void pollTopUp(id, currentRevision), 3000);
        return;
      }
      sessionStorage.removeItem(key('topup'));
      checkout.hidden = true;
      topUpStatus.textContent =
        topUp.status === 'paid'
          ? `${live ? 'Payment' : 'Test payment'} verified: ${topUp.credits} credits credited once, covering any existing deficit first.`
          : `Checkout ${topUp.status}. No credits were added.`;
      await refreshWallet(currentRevision);
    } catch {
      if (currentRevision !== revision) return;
      topUpStatus.textContent = 'Top-up status unavailable; retrying.';
      timer = setTimeout(() => void pollTopUp(id, currentRevision), 3000);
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
      status.textContent = {
        queued: `Suggestion #${view.sequence} is in the public queue. ${view.cost} credit${view.cost === 1 ? '' : 's'} are held until it enters the story.`,
        applied: `Your suggestion has entered the story. ${view.cost} credit${view.cost === 1 ? '' : 's'} spent.`,
        released: `Your suggestion was cancelled before entering the story. ${view.cost} credit${view.cost === 1 ? '' : 's'} released; this may first cover a balance adjustment.`,
      }[view.status];
      await refreshWallet(currentRevision);
      if (view.status === 'queued')
        timer = setTimeout(
          () => void pollSuggestion(id, currentRevision),
          3000,
        );
    } catch {
      if (currentRevision !== revision) return;
      status.textContent = 'Suggestion status unavailable; retrying.';
      timer = setTimeout(() => void pollSuggestion(id, currentRevision), 3000);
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
      status.textContent =
        'Enter 1–500 characters on a single line.';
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
    request = undefined;
    suggestionId = undefined;
    form.reset();
    text.disabled = false;
    status.textContent = '';
    updateSubmit();
  });

  return async (account?: User, isRoot = false) => {
    revision += 1;
    const currentRevision = revision;
    if (timer) clearTimeout(timer);
    user = account;
    request = undefined;
    suggestionId = undefined;
    busy = false;
    available = 0;
    deficit = 0;
    suggestionsEnabled = false;
    panel.hidden = !account || isRoot;
    form.reset();
    summary.textContent = '';
    packs.replaceChildren();
    status.textContent = '';
    topUpStatus.textContent = '';
    history.replaceChildren();
    policies.replaceChildren();
    checkout.hidden = true;
    checkout.removeAttribute('href');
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
      heading.textContent = live
        ? 'Your credit wallet'
        : 'Your test wallet';
      notice.textContent = live
        ? 'Payments are processed by Stripe. Prices include applicable taxes. Credits do not guarantee a particular story outcome.'
        : 'Stripe test mode only. Use fictional test data; never enter real card details.';
      checkout.textContent = live
        ? 'Open Stripe Checkout'
        : 'Open Stripe test Checkout';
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
      if (config.topUpsEnabled === false)
        topUpStatus.textContent =
          'New top-ups are temporarily disabled. Existing payments continue to settle.';
      packs.replaceChildren(
        ...config.packs.map((pack) => {
          const button = document.createElement('button');
          button.type = 'button';
          const price = new Intl.NumberFormat(undefined, {
            style: 'currency',
            currency: config.currency,
          }).format(pack.amount / 100);
          button.textContent = `Buy ${pack.credits} credit${pack.credits === 1 ? '' : 's'} · ${price}${live ? '' : ' (test mode)'}`;
          button.disabled = config.topUpsEnabled === false;
          button.addEventListener('click', () => {
            button.disabled = true;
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
                if (currentRevision !== revision || !topUp.checkoutUrl) return;
                const url = new URL(topUp.checkoutUrl);
                if (
                  url.protocol !== 'https:' ||
                  url.hostname !== 'checkout.stripe.com'
                )
                  throw new Error('Invalid checkout URL');
                sessionStorage.setItem(key('topup'), topUp.id);
                checkout.href = url.href;
                checkout.hidden = false;
                topUpStatus.textContent = `Open ${live ? 'Stripe Checkout' : 'the test Checkout'}, then wait for payment confirmation.`;
                void pollTopUp(topUp.id, currentRevision);
              } catch {
                if (currentRevision !== revision) return;
                topUpStatus.textContent =
                  'Could not start Checkout. Check your top-up status before retrying; payment confirmation can arrive later.';
              } finally {
                button.disabled = config.topUpsEnabled === false;
              }
            })();
          });
          return button;
        }),
      );
      const savedRequest = sessionStorage.getItem(key('request'));
      request = savedRequest
        ? SuggestionCheckoutRequestSchema.parse(JSON.parse(savedRequest))
        : undefined;
      const savedSuggestion = sessionStorage.getItem(key('suggestion'));
      suggestionId = savedSuggestion
        ? SuggestionPurchaseIdSchema.parse(savedSuggestion)
        : undefined;
      text.value = request?.text ?? '';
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
      summary.textContent = 'Wallet unavailable or not configured.';
    }
  };
}
