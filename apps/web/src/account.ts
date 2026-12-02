import {
  type CreditBalance,
  CreditBalanceSchema,
  RootDiagnosticsSchema,
} from '@five-people/contracts';
import {
  auth,
  onAuthStateChanged,
  register,
  signIn,
  signOutAccount,
  type User,
} from './live-auth.js';

function requiredElement<T extends HTMLElement>(id: string): T {
  const element = document.querySelector<T>(`#${id}`);
  if (!element) throw new Error(`Account element #${id} is missing`);
  return element;
}

export function initializeAccountUi() {
  const form = requiredElement<HTMLFormElement>('account-form');
  const guestPanel = requiredElement<HTMLElement>('account-guest');
  const signedInPanel = requiredElement<HTMLElement>('account-signed-in');
  const status = requiredElement<HTMLElement>('account-status');
  const identity = requiredElement<HTMLElement>('account-identity');
  const balance = requiredElement<HTMLElement>('credit-balance');
  const signOutButton = requiredElement<HTMLButtonElement>('sign-out');
  const rootControls = requiredElement<HTMLElement>('root-controls');
  const rootForm = requiredElement<HTMLFormElement>('root-form');
  const rootText = requiredElement<HTMLTextAreaElement>('root-text');
  const rootStatus = requiredElement<HTMLElement>('root-status');
  const rootDiagnostics = requiredElement<HTMLElement>('root-diagnostics');
  const diagnosticsStatus = requiredElement<HTMLElement>(
    'root-diagnostics-status',
  );
  const diagnosticsList = requiredElement<HTMLOListElement>(
    'root-diagnostics-list',
  );
  const rootSubmit = rootForm.querySelector<HTMLButtonElement>(
    'button[type="submit"]',
  );
  if (!rootSubmit) throw new Error('Root submit button is missing');
  let revision = 0;
  let pending: { text: string; idempotencyKey: string } | undefined;
  let diagnosticsTimer: ReturnType<typeof setTimeout> | undefined;
  let diagnosticsAbort: AbortController | undefined;

  const stopDiagnostics = () => {
    if (diagnosticsTimer !== undefined) clearTimeout(diagnosticsTimer);
    diagnosticsTimer = undefined;
    diagnosticsAbort?.abort();
    diagnosticsAbort = undefined;
    diagnosticsList.replaceChildren();
    diagnosticsStatus.textContent = 'Waiting for diagnostics...';
  };

  const loadDiagnostics = async (user: User, currentRevision: number) => {
    const controller = new AbortController();
    diagnosticsAbort = controller;
    try {
      const token = await user.getIdToken();
      const response = await fetch('/api/root/diagnostics', {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
        signal: controller.signal,
      });
      if (currentRevision !== revision || controller.signal.aborted) return;
      if (response.status === 401 || response.status === 403) {
        rootControls.hidden = true;
        rootDiagnostics.hidden = true;
        stopDiagnostics();
        status.textContent = 'Root access unavailable; sign in again.';
        return;
      }
      if (!response.ok) throw new Error(`Diagnostics HTTP ${response.status}`);
      const payload = RootDiagnosticsSchema.parse(await response.json());
      if (currentRevision !== revision || controller.signal.aborted) return;
      diagnosticsList.replaceChildren(
        ...payload.entries
          .slice()
          .reverse()
          .map((entry) => {
            const item = document.createElement('li');
            const parts = [
              entry.at,
              entry.kind.replaceAll('-', ' '),
              entry.queueSequence !== undefined
                ? `queue #${entry.queueSequence}`
                : '',
              entry.queueError ? `queue error: ${entry.queueError}` : '',
              entry.episodeId ?? '',
              entry.worldSequence !== undefined
                ? `world #${entry.worldSequence}`
                : '',
              entry.agentId ? `agent ${entry.agentId}` : '',
              entry.provider ? `provider ${entry.provider}` : '',
              entry.purpose ? `purpose ${entry.purpose}` : '',
              entry.suggestionsInContext !== undefined
                ? `suggestions in provider context: ${entry.suggestionsInContext}`
                : '',
              entry.reason ? `result: ${entry.reason}` : '',
              entry.detail ?? '',
              entry.actionType ? `action: ${entry.actionType}` : '',
              entry.inputTokens !== undefined
                ? `input tokens: ${entry.inputTokens}`
                : '',
              entry.outputTokens !== undefined
                ? `output tokens: ${entry.outputTokens}`
                : '',
              entry.estimatedCost !== undefined
                ? `estimated USD: ${entry.estimatedCost}`
                : '',
            ];
            item.textContent = parts.filter(Boolean).join(' · ');
            return item;
          }),
      );
      diagnosticsStatus.textContent = payload.entries.length
        ? 'Live diagnostics (newest first).'
        : 'No observations in this server process yet.';
    } catch (error) {
      if (currentRevision !== revision || controller.signal.aborted) return;
      console.error('Root diagnostics unavailable:', error);
      diagnosticsStatus.textContent = 'Diagnostics unavailable; retrying.';
    }
    if (currentRevision === revision && !controller.signal.aborted) {
      diagnosticsTimer = setTimeout(
        () => void loadDiagnostics(user, currentRevision),
        3000,
      );
    }
  };

  const loadBalance = async (user: User, currentRevision: number) => {
    try {
      const token = await user.getIdToken();
      const response = await fetch('/api/account', {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
      });
      if (!response.ok) throw new Error(`Account HTTP ${response.status}`);
      const payload = (await response.json()) as {
        balance: unknown;
        isRoot?: unknown;
      };
      const accountBalance: CreditBalance = CreditBalanceSchema.parse(
        payload.balance,
      );
      if (currentRevision !== revision) return;
      rootControls.hidden = payload.isRoot !== true;
      rootDiagnostics.hidden = payload.isRoot !== true;
      if (payload.isRoot === true) void loadDiagnostics(user, currentRevision);
      balance.textContent = `${accountBalance.availableCredits} available · ${accountBalance.reservedCredits} reserved`;
      status.textContent = 'Free, non-transferable credits';
    } catch (error) {
      if (currentRevision !== revision) return;
      console.error('Account balance unavailable:', error);
      status.textContent = 'Account unavailable; try refreshing.';
    }
  };

  onAuthStateChanged(auth, (user) => {
    revision += 1;
    stopDiagnostics();
    rootControls.hidden = true;
    rootDiagnostics.hidden = true;
    rootStatus.textContent = '';
    pending = undefined;
    const currentRevision = revision;
    if (!user) {
      guestPanel.hidden = false;
      signedInPanel.hidden = true;
      status.textContent = 'Sign in to receive free participation credits.';
      return;
    }

    guestPanel.hidden = true;
    signedInPanel.hidden = false;
    identity.textContent = user.email ?? 'Signed-in spectator';
    balance.textContent = 'Loading credits...';
    status.textContent = 'Loading account...';
    void loadBalance(user, currentRevision);
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const email = String(data.get('email') ?? '').trim();
    const password = String(data.get('password') ?? '');
    const action = (event.submitter as HTMLButtonElement | null)?.value;
    status.textContent =
      action === 'register' ? 'Creating account...' : 'Signing in...';
    try {
      if (action === 'register') await register(email, password);
      else if (action === 'sign-in') await signIn(email, password);
      else throw new Error('Unsupported account action');
      form.reset();
    } catch (error) {
      console.error('Account authentication failed:', error);
      status.textContent =
        action === 'register'
          ? 'Could not create the account; check the email and password.'
          : 'Could not sign in; check the email and password.';
    }
  });

  signOutButton.addEventListener('click', () => {
    void signOutAccount().catch((error: unknown) => {
      console.error('Sign-out failed:', error);
      status.textContent = 'Could not sign out; try again.';
    });
  });

  rootForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const user = auth.currentUser;
    const text = rootText.value.trim();
    if (!user || rootControls.hidden || !text) return;
    if (!pending || pending.text !== text) {
      pending = { text, idempotencyKey: crypto.randomUUID() };
    }
    const request = pending;
    const currentRevision = revision;
    rootSubmit.disabled = true;
    rootStatus.textContent = 'Submitting...';
    void (async () => {
      try {
        const token = await user.getIdToken();
        const response = await fetch('/api/root/interventions', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(request),
        });
        if (!response.ok)
          throw new Error(`Intervention HTTP ${response.status}`);
        if (revision !== currentRevision) return;
        if (rootText.value.trim() === request.text) rootForm.reset();
        pending = undefined;
        rootStatus.textContent = 'Suggestion queued for a future event.';
      } catch (error) {
        if (revision !== currentRevision) return;
        console.error('Root intervention failed:', error);
        rootStatus.textContent = 'Could not submit; retry or check the text.';
      } finally {
        rootSubmit.disabled = false;
      }
    })();
  });
}
