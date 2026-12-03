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
  let user: User | undefined;
  let revision = 0;
  let request: SuggestionCheckoutRequest | undefined;
  let suggestionId: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let busy = false;
  let cost = 0;
  let available = 0;
  const key = (kind: string) => `five-people:wallet:${user?.uid}:${kind}`;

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
    submit.disabled = busy || Boolean(suggestionId) || available < cost;
  };
  const refreshWallet = async (currentRevision: number) => {
    try {
      const response = await api('/api/wallet');
      if (!response.ok) throw new Error('Wallet unavailable');
      const wallet = WalletViewSchema.parse(await response.json());
      if (currentRevision !== revision) return;
      available = wallet.balance.availableCredits;
      summary.textContent = `Balance: ${available} available · ${wallet.balance.reservedCredits} held. One suggestion costs ${cost} credits. Credits are non-transferable and have no cash value.`;
      history.replaceChildren(
        ...wallet.transactions.map((entry) => {
          const item = document.createElement('li');
          const change = entry.availableDelta || -entry.reservedDelta;
          item.textContent = `${entry.createdAt} · ${entry.kind} · ${change > 0 ? '+' : ''}${change}`;
          return item;
        }),
      );
      updateSubmit();
    } catch {
      if (currentRevision !== revision) return;
      summary.textContent = 'Wallet unavailable. Retry shortly.';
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
          ? `Test payment verified: ${topUp.credits} credits added once.`
          : `Test checkout ${topUp.status}. No credits were added.`;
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
        queued: `Queued as #${view.sequence}; ${view.cost} credits are held until it is applied.`,
        applied: `Suggestion introduced; ${view.cost} credits spent.`,
        released: `The episode restarted and discarded this suggestion; ${view.cost} credits were returned.`,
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
    if (!user || busy || suggestionId) return;
    const currentRevision = revision;
    const command = SuggestionCheckoutRequestSchema.safeParse(
      request ?? { idempotencyKey: crypto.randomUUID(), text: text.value },
    );
    if (!command.success) {
      status.textContent =
        'Enter 1-500 characters without line breaks or control characters.';
      return;
    }
    request = command.data;
    busy = true;
    updateSubmit();
    text.disabled = true;
    status.textContent =
      'Moderating your suggestion before reserving credits...';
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
              ? 'Not enough credits. Top up first; nothing was held.'
              : "This suggestion didn't pass moderation, so no credits were held. Edit the text and try again.";
          return;
        }
        if (response.status === 503) {
          status.textContent =
            'The suggestion could not be queued (moderation, queue or wallet unavailable). No credits were spent; retry this same request.';
          return;
        }
        if (!response.ok) throw new Error('Suggestion unavailable');
        const view = WalletSuggestionViewSchema.parse(await response.json());
        suggestionId = view.id;
        void pollSuggestion(view.id, currentRevision);
      } catch {
        if (currentRevision !== revision) return;
        status.textContent =
          'Could not submit. Retry this same request; its text is locked to prevent duplicate charges.';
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
    panel.hidden = !account || isRoot;
    form.reset();
    summary.textContent = '';
    packs.replaceChildren();
    status.textContent = '';
    topUpStatus.textContent = '';
    history.replaceChildren();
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
      packs.replaceChildren(
        ...config.packs.map((pack) => {
          const button = document.createElement('button');
          button.type = 'button';
          button.textContent = `Add ${pack.credits} credits (${pack.amount} minor units ${config.currency.toUpperCase()}, TEST)`;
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
                topUpStatus.textContent =
                  'Open the test Checkout, then wait for signed confirmation.';
                void pollTopUp(topUp.id, currentRevision);
              } catch {
                topUpStatus.textContent =
                  'Could not start a test top-up. No credits were added.';
              } finally {
                button.disabled = false;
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
      summary.textContent = 'Test wallet unavailable or not configured.';
    }
  };
}
