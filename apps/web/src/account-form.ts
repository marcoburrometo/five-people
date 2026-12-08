type AccountAction = 'register' | 'sign-in';

export function initializeAccountForm(
  form: HTMLFormElement,
  registerButton: HTMLButtonElement,
  signInButton: HTMLButtonElement,
  submitButton: HTMLButtonElement,
  password: HTMLInputElement,
  passwordHint: HTMLElement,
  status: HTMLElement,
  authenticate: (
    action: AccountAction,
    email: string,
    password: string,
  ) => Promise<unknown>,
) {
  let action: AccountAction = 'register';
  let busy = false;

  const selectAction = (next: AccountAction) => {
    if (busy) return;
    action = next;
    registerButton.setAttribute('aria-pressed', String(action === 'register'));
    signInButton.setAttribute('aria-pressed', String(action === 'sign-in'));
    password.autocomplete =
      action === 'register' ? 'new-password' : 'current-password';
    if (action === 'register') password.minLength = 6;
    else password.removeAttribute('minlength');
    passwordHint.hidden = action !== 'register';
    submitButton.textContent =
      action === 'register' ? 'Create free account' : 'Sign in';
  };
  registerButton.addEventListener('click', () => {
    selectAction('register');
    status.textContent = '';
  });
  signInButton.addEventListener('click', () => {
    selectAction('sign-in');
    status.textContent = '';
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(form);
    const email = String(data.get('email') ?? '').trim();
    const secret = String(data.get('password') ?? '');
    const currentAction = action;
    busy = true;
    registerButton.disabled = true;
    signInButton.disabled = true;
    submitButton.disabled = true;
    submitButton.textContent =
      currentAction === 'register' ? 'Creating account...' : 'Signing in...';
    status.textContent = submitButton.textContent;
    try {
      await authenticate(currentAction, email, secret);
      form.reset();
    } catch (error) {
      console.error('Account authentication failed:', error);
      status.textContent =
        currentAction === 'register'
          ? 'Could not create the account; check the email and password.'
          : 'Could not sign in; check the email and password.';
    } finally {
      busy = false;
      registerButton.disabled = false;
      signInButton.disabled = false;
      submitButton.disabled = false;
      selectAction(currentAction);
    }
  });
  selectAction(action);
  return selectAction;
}
