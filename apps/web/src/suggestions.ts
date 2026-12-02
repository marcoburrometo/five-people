import {
  type SuggestionCheckoutRequest,
  SuggestionCheckoutRequestSchema,
  SuggestionPriceSchema,
  SuggestionPurchaseIdSchema,
  type SuggestionPurchaseView,
  SuggestionPurchaseViewSchema,
} from '@five-people/contracts';
import type { User } from './live-auth.js';
import { apiUrl } from './live-transport.js';

export function initializePaidSuggestions() {
  const panel = document.querySelector<HTMLElement>('#paid-suggestions');
  const form = document.querySelector<HTMLFormElement>('#paid-suggestion-form');
  const text = document.querySelector<HTMLTextAreaElement>(
    '#paid-suggestion-text',
  );
  const status = document.querySelector<HTMLElement>('#paid-suggestion-status');
  const price = document.querySelector<HTMLElement>('#paid-suggestion-price');
  const checkout = document.querySelector<HTMLAnchorElement>(
    '#paid-suggestion-checkout',
  );
  const submit = document.querySelector<HTMLButtonElement>(
    '#paid-suggestion-submit',
  );
  const fresh = document.querySelector<HTMLButtonElement>(
    '#paid-suggestion-new',
  );
  if (
    !panel ||
    !form ||
    !text ||
    !status ||
    !price ||
    !checkout ||
    !submit ||
    !fresh
  )
    throw new Error('Paid suggestion controls are missing');
  const elements = {
    panel,
    form,
    text,
    status,
    price,
    checkout,
    submit,
    fresh,
  };
  let user: User | undefined;
  let revision = 0;
  let request: SuggestionCheckoutRequest | undefined;
  let purchaseId: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let busy = false;
  const key = (kind: string) => `five-people:suggestion:${user?.uid}:${kind}`;
  const render = (purchase: SuggestionPurchaseView) => {
    purchaseId = purchase.id;
    sessionStorage.setItem(key('purchase'), purchase.id);
    elements.checkout.hidden = true;
    if (purchase.status === 'pending') {
      elements.status.textContent =
        'Awaiting signed payment confirmation. Returning or cancelling in the browser does not confirm payment.';
      if (purchase.checkoutUrl) {
        const url = new URL(purchase.checkoutUrl);
        if (url.protocol !== 'https:' || url.hostname !== 'checkout.stripe.com')
          throw new Error('Invalid checkout URL');
        elements.checkout.href = url.href;
        elements.checkout.hidden = false;
      }
    } else {
      const messages = {
        paid: `Test payment verified. Queued once as #${purchase.sequence}; waiting for the worker.`,
        applied:
          'Suggestion introduced once. Follow its response status in the suggestion queue.',
        discarded:
          'The root restarted the episode and discarded this queued test suggestion. It will not be regranted.',
        failed: 'Test payment failed. No suggestion was queued.',
        expired: 'Test checkout expired. No suggestion was queued.',
      };
      elements.status.textContent = messages[purchase.status];
      elements.checkout.removeAttribute('href');
      window.dispatchEvent(new Event('suggestion-queued'));
    }
    elements.submit.disabled = true;
    elements.text.disabled = true;
  };
  const poll = async (currentRevision: number) => {
    const account = user;
    const id = purchaseId;
    if (!account || !id) return;
    try {
      const response = await fetch(apiUrl(`/api/suggestions/purchases/${id}`), {
        headers: { Authorization: `Bearer ${await account.getIdToken()}` },
        cache: 'no-store',
      });
      if (currentRevision !== revision) return;
      if (!response.ok) throw new Error('Purchase status unavailable');
      const purchase = SuggestionPurchaseViewSchema.parse(
        await response.json(),
      );
      if (currentRevision !== revision) return;
      render(purchase);
      if (!['pending', 'paid'].includes(purchase.status)) return;
    } catch {
      if (currentRevision !== revision) return;
      elements.checkout.hidden = true;
      elements.status.textContent =
        'Purchase status unavailable; retrying. Do not start another purchase to retry this payment.';
    }
    if (currentRevision === revision)
      timer = setTimeout(() => void poll(currentRevision), 3000);
  };
  elements.form.addEventListener('submit', (event) => {
    event.preventDefault();
    const account = user;
    if (!account || busy || purchaseId) return;
    const currentRevision = revision;
    const command = SuggestionCheckoutRequestSchema.safeParse(
      request ?? {
        idempotencyKey: crypto.randomUUID(),
        text: elements.text.value,
      },
    );
    if (!command.success) {
      elements.status.textContent =
        'Enter 1-500 characters without line breaks or control characters.';
      return;
    }
    request = command.data;
    busy = true;
    elements.submit.disabled = true;
    elements.text.disabled = true;
    elements.fresh.disabled = true;
    elements.status.textContent = 'Moderating before test checkout...';
    void (async () => {
      try {
        sessionStorage.setItem(key('request'), JSON.stringify(command.data));
        const response = await fetch(apiUrl('/api/suggestions/checkout'), {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${await account.getIdToken()}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(command.data),
        });
        if (currentRevision !== revision) return;
        if (response.status === 422) {
          sessionStorage.removeItem(key('request'));
          request = undefined;
          elements.text.disabled = false;
          elements.status.textContent =
            'Moderation rejected this suggestion. No checkout was created. Edit the text and retry.';
          return;
        }
        if (response.status === 503) {
          const body: unknown = await response.json();
          if (currentRevision !== revision) return;
          if (
            typeof body === 'object' &&
            body !== null &&
            'error' in body &&
            body.error === 'Moderation unavailable; no checkout created'
          ) {
            elements.status.textContent =
              'AI moderation is unavailable. No checkout was created; retry this request when moderation is running.';
            return;
          }
        }
        if (!response.ok) throw new Error('Checkout unavailable');
        const purchase = SuggestionPurchaseViewSchema.parse(
          await response.json(),
        );
        if (currentRevision !== revision) return;
        render(purchase);
        void poll(currentRevision);
      } catch {
        if (currentRevision !== revision) return;
        elements.status.textContent =
          'Could not open checkout. Retry this same request; its text is locked to prevent duplicate purchases.';
      } finally {
        if (currentRevision === revision) {
          busy = false;
          elements.submit.disabled = Boolean(purchaseId);
          elements.fresh.disabled = false;
        }
      }
    })();
  });
  elements.fresh.addEventListener('click', () => {
    if (!user || busy) return;
    revision += 1;
    if (timer) clearTimeout(timer);
    try {
      sessionStorage.removeItem(key('request'));
      sessionStorage.removeItem(key('purchase'));
    } catch {
      elements.status.textContent =
        'Browser session storage is required for safe checkout retries.';
      return;
    }
    request = undefined;
    purchaseId = undefined;
    elements.form.reset();
    elements.text.disabled = false;
    elements.submit.disabled = false;
    elements.checkout.hidden = true;
    elements.checkout.removeAttribute('href');
    elements.status.textContent =
      'A new submission is a separate test purchase. Earlier Stripe checkouts are not cancelled by this button.';
    const url = new URL(location.href);
    url.searchParams.delete('suggestion_purchase');
    url.searchParams.delete('checkout');
    history.replaceState(null, '', url);
  });

  return async (account?: User, isRoot = false) => {
    revision += 1;
    const currentRevision = revision;
    if (timer) clearTimeout(timer);
    user = account;
    request = undefined;
    purchaseId = undefined;
    busy = false;
    elements.panel.hidden = !account || isRoot;
    elements.form.reset();
    elements.price.textContent = '';
    elements.status.textContent = '';
    elements.checkout.hidden = true;
    elements.checkout.removeAttribute('href');
    elements.text.disabled = true;
    elements.submit.disabled = true;
    elements.fresh.disabled = true;
    if (!account || isRoot) return;
    try {
      const response = await fetch(apiUrl('/api/suggestions/price'), {
        cache: 'no-store',
      });
      if (currentRevision !== revision) return;
      if (!response.ok) throw new Error('Test suggestions disabled');
      const quote = SuggestionPriceSchema.parse(await response.json());
      if (currentRevision !== revision) return;
      elements.price.textContent = `One suggestion: ${quote.amount} minor units (${quote.currency.toUpperCase()}), Stripe TEST mode only. No credit packages.`;
      elements.status.textContent =
        'AI moderation runs before checkout. Nothing enters the queue until the server verifies payment.';
      const savedRequest = sessionStorage.getItem(key('request'));
      request = savedRequest
        ? SuggestionCheckoutRequestSchema.parse(JSON.parse(savedRequest))
        : undefined;
      const returned = new URL(location.href).searchParams.get(
        'suggestion_purchase',
      );
      const savedPurchase = returned ?? sessionStorage.getItem(key('purchase'));
      purchaseId = savedPurchase
        ? SuggestionPurchaseIdSchema.parse(savedPurchase)
        : undefined;
      elements.text.value = request?.text ?? '';
      elements.text.disabled = Boolean(request || purchaseId);
      elements.submit.disabled = Boolean(purchaseId);
      elements.fresh.disabled = false;
      if (purchaseId) void poll(currentRevision);
    } catch {
      if (currentRevision !== revision) return;
      elements.price.textContent =
        'Test checkout unavailable or not configured.';
      elements.status.textContent =
        'A configured local test server and browser session storage are required.';
    }
  };
}
