import {
  type CreditBalance,
  CreditBalanceSchema,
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
  let revision = 0;

  const loadBalance = async (user: User, currentRevision: number) => {
    try {
      const token = await user.getIdToken();
      const response = await fetch('/api/account', {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
      });
      if (!response.ok) throw new Error(`Account HTTP ${response.status}`);
      const payload = (await response.json()) as { balance: unknown };
      const accountBalance: CreditBalance = CreditBalanceSchema.parse(
        payload.balance,
      );
      if (currentRevision !== revision) return;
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
}
