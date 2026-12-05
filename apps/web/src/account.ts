import {
  type CreditBalance,
  CreditBalanceSchema,
  PublicSimulationStatusSchema,
  PublishPremiseRequestSchema,
  ReviewedCastProfilesSchema,
  RootDiagnosticsSchema,
  RootEpisodeRestartRequestSchema,
  RootInitialSetupSchema,
  type ScenarioId,
  ScenarioIdSchema,
  SimulationControlSchema,
} from '@five-people/contracts';
import { readCastReview, renderCastReview } from './cast-review.js';
import { renderInitialSetup } from './initial-setup.js';
import {
  auth,
  onAuthStateChanged,
  register,
  signIn,
  signOutAccount,
  type User,
} from './live-auth.js';
import { apiUrl } from './live-transport.js';
import { initializeWalletSuggestions } from './suggestions.js';

function requiredElement<T extends HTMLElement>(id: string): T {
  const element = document.querySelector<T>(`#${id}`);
  if (!element) throw new Error(`Account element #${id} is missing`);
  return element;
}

export function initializeAccountUi() {
  const form = requiredElement<HTMLFormElement>('account-form');
  const signInButton = requiredElement<HTMLButtonElement>('account-sign-in');
  const registerButton = requiredElement<HTMLButtonElement>('account-register');
  const passwordInput = form.querySelector<HTMLInputElement>(
    'input[name="password"]',
  );
  if (!passwordInput) throw new Error('Account password input is missing');
  const guestPanel = requiredElement<HTMLElement>('account-guest');
  const signupOffer = requiredElement<HTMLElement>('signup-offer');
  const signupOfferLink =
    requiredElement<HTMLAnchorElement>('signup-offer-link');
  const suggestionAccountLink = requiredElement<HTMLAnchorElement>(
    'suggestions-account-link',
  );
  const suggestionSignInLink = requiredElement<HTMLAnchorElement>(
    'suggestions-signin-link',
  );
  const suggestionOpen = requiredElement<HTMLButtonElement>('suggestions-open');
  const suggestionAccountPrompt = requiredElement<HTMLElement>(
    'suggestions-account-prompt',
  );
  const suggestionSignInPrompt = requiredElement<HTMLElement>(
    'suggestions-signin-prompt',
  );
  const suggestionFeedback = requiredElement<HTMLElement>(
    'suggestion-feedback',
  );
  const suggestionDrawer =
    requiredElement<HTMLDialogElement>('suggestions-drawer');
  const signedInPanel = requiredElement<HTMLElement>('account-signed-in');
  const status = requiredElement<HTMLElement>('account-status');
  const identity = requiredElement<HTMLElement>('account-identity');
  const balance = requiredElement<HTMLElement>('credit-balance');
  const renderBalance = (value: CreditBalance | undefined) => {
    balance.textContent = value
      ? `${value.availableCredits} available · ${value.reservedCredits} reserved${value.creditDeficit ? ` · ${value.creditDeficit} credit deficit` : ''}`
      : 'Credit balance unavailable.';
  };
  const confirmedSuggestionIds = new Set<string>();
  let suggestionFeedbackTimer: ReturnType<typeof setTimeout> | undefined;
  const setPaidSuggestionAccount = initializeWalletSuggestions(
    renderBalance,
    (id, suggestionStatus, message) => {
      if (suggestionStatus === 'queued' || suggestionStatus === 'applied') {
        if (!confirmedSuggestionIds.has(id)) {
          confirmedSuggestionIds.add(id);
          suggestionDrawer.close();
        } else if (suggestionDrawer.open) {
          return;
        }
      } else if (suggestionDrawer.open) {
        return;
      }
      suggestionFeedback.textContent = message;
      suggestionFeedback.hidden = false;
      if (suggestionFeedbackTimer !== undefined)
        clearTimeout(suggestionFeedbackTimer);
      suggestionFeedbackTimer = setTimeout(() => {
        suggestionFeedback.hidden = true;
        suggestionFeedback.textContent = '';
        suggestionFeedbackTimer = undefined;
      }, 8000);
    },
  );
  const signOutButton = requiredElement<HTMLButtonElement>('sign-out');
  const rootControls = requiredElement<HTMLElement>('root-controls');
  const rootSuggestion = requiredElement<HTMLElement>('root-suggestion');
  const simulationState = requiredElement<HTMLElement>('simulation-state');
  const simulationToggle =
    requiredElement<HTMLButtonElement>('simulation-toggle');
  const simulationControlStatus = requiredElement<HTMLElement>(
    'simulation-control-status',
  );
  const rootForm = requiredElement<HTMLFormElement>('root-form');
  const rootText = requiredElement<HTMLTextAreaElement>('root-text');
  const rootStatus = requiredElement<HTMLElement>('root-status');
  const restartForm = requiredElement<HTMLFormElement>('root-restart-form');
  const restartText = requiredElement<HTMLInputElement>('root-restart-text');
  const restartScenario = requiredElement<HTMLSelectElement>(
    'root-restart-scenario',
  );
  const restartStatus = requiredElement<HTMLElement>('root-restart-status');
  const initialSetup =
    requiredElement<HTMLDetailsElement>('root-initial-setup');
  const initialSetupRefresh = requiredElement<HTMLButtonElement>(
    'root-initial-setup-refresh',
  );
  const initialSetupStatus = requiredElement<HTMLElement>(
    'root-initial-setup-status',
  );
  const initialSetupContent = requiredElement<HTMLElement>(
    'root-initial-setup-content',
  );
  const publishPremiseForm = requiredElement<HTMLFormElement>(
    'root-publish-premise-form',
  );
  const publicPremise = requiredElement<HTMLTextAreaElement>(
    'root-public-premise',
  );
  const publicPremiseStatus = requiredElement<HTMLElement>(
    'root-public-premise-status',
  );
  const publishPremiseButton =
    publishPremiseForm.querySelector<HTMLButtonElement>(
      'button[type="submit"]',
    );
  if (!publishPremiseButton)
    throw new Error('Public premise button is missing');
  let premiseEpisodeId: string | undefined;
  const castForm = requiredElement<HTMLFormElement>('root-publish-cast-form');
  const castFields = requiredElement<HTMLElement>('root-cast-profiles');
  const castStatus = requiredElement<HTMLElement>('root-cast-profiles-status');
  const generateCast = requiredElement<HTMLButtonElement>('root-generate-cast');
  const publishCast = castForm.querySelector<HTMLButtonElement>(
    'button[type="submit"]',
  );
  if (!publishCast) throw new Error('Public cast button is missing');
  let castSetup: ReturnType<typeof RootInitialSetupSchema.parse> | undefined;
  const episodeLabel = requiredElement<HTMLElement>('episode');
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
  const restartSubmit = restartForm.querySelector<HTMLButtonElement>(
    'button[type="submit"]',
  );
  if (!restartSubmit) throw new Error('Restart submit button is missing');
  let revision = 0;
  let returnToSuggestionAfterAuthentication = false;
  let pending: { text: string; idempotencyKey: string } | undefined;
  let pendingRestart:
    | {
        expectedEpisodeId: string;
        text?: string;
        scenarioId?: ScenarioId;
        idempotencyKey: string;
      }
    | undefined;
  let diagnosticsTimer: ReturnType<typeof setTimeout> | undefined;
  let diagnosticsAbort: AbortController | undefined;
  let running: boolean | undefined;
  let waitingForViewers = false;
  let controlBusy = false;
  let controlRevision = 0;
  let controlLoading = false;
  let initialSetupRevision = 0;
  const clearInitialSetup = () => {
    initialSetupRevision += 1;
    initialSetupContent.replaceChildren();
    initialSetupStatus.textContent = '';
    publishPremiseForm.reset();
    publicPremiseStatus.textContent = '';
    premiseEpisodeId = undefined;
    castSetup = undefined;
    castFields.replaceChildren();
    castForm.reset();
    castStatus.textContent = '';
  };
  const loadInitialSetup = async () => {
    const user = auth.currentUser;
    if (!user || rootControls.hidden || !initialSetup.open) return;
    const currentRevision = revision;
    const requestRevision = ++initialSetupRevision;
    initialSetupContent.replaceChildren();
    initialSetupStatus.textContent = 'Loading initial setup...';
    try {
      const token = await user.getIdToken();
      const response = await fetch(apiUrl('/api/root/initial-setup'), {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
      });
      if (!response.ok) throw new Error('Initial setup request failed');
      const data = RootInitialSetupSchema.parse(await response.json());
      if (
        revision !== currentRevision ||
        initialSetupRevision !== requestRevision ||
        !initialSetup.open
      )
        return;
      renderInitialSetup(initialSetupContent, data);
      if (premiseEpisodeId !== data.episode.id) {
        publishPremiseForm.reset();
        publicPremise.value =
          data.publishedPremise ??
          data.agents.find((agent) => agent.setup)?.setup?.premise ??
          '';
        publicPremiseStatus.textContent = data.publishedPremise
          ? 'Showing the currently published plot.'
          : 'Not published. Review the draft and publish it for spectators.';
        premiseEpisodeId = data.episode.id;
        castSetup = data;
        castForm.reset();
        renderCastReview(castFields, data, data.reviewedProfiles);
        castStatus.textContent = data.reviewedProfiles
          ? 'Showing the currently published profiles.'
          : 'Review each profile before publishing. Histories may need to be written or generated.';
      }
      initialSetupStatus.textContent = data.setupFallback
        ? 'Story generation was unavailable or invalid; this episode uses the scenario’s authored fallback.'
        : 'Initial setup loaded.';
    } catch {
      if (
        revision !== currentRevision ||
        initialSetupRevision !== requestRevision
      )
        return;
      console.error('Initial episode setup unavailable.');
      initialSetupStatus.textContent =
        'Initial setup unavailable; try refreshing.';
    }
  };
  initialSetup.addEventListener('toggle', () => {
    if (initialSetup.open) void loadInitialSetup();
    else clearInitialSetup();
  });
  initialSetupRefresh.addEventListener('click', () => void loadInitialSetup());
  castFields.addEventListener('input', () => {
    const confirmation = castForm.querySelector<HTMLInputElement>(
      'input[type="checkbox"]',
    );
    if (confirmation) confirmation.checked = false;
  });
  generateCast.addEventListener('click', () => {
    const user = auth.currentUser;
    const setup = castSetup;
    if (!user || rootControls.hidden || !setup) {
      castStatus.textContent = 'Load the current setup first.';
      return;
    }
    const currentRevision = revision;
    generateCast.disabled = true;
    castStatus.textContent = 'Generating drafts from public episode details...';
    void (async () => {
      try {
        const token = await user.getIdToken();
        const response = await fetch(apiUrl('/api/root/draft-cast'), {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ expectedEpisodeId: setup.episode.id }),
        });
        if (revision !== currentRevision || castSetup !== setup) return;
        if (response.status === 409) {
          castStatus.textContent = 'The episode changed. Refresh the setup.';
          return;
        }
        if (!response.ok) throw new Error(`Cast draft HTTP ${response.status}`);
        const data: unknown = await response.json();
        if (
          !data ||
          typeof data !== 'object' ||
          !('episodeId' in data) ||
          data.episodeId !== setup.episode.id ||
          !('profiles' in data)
        )
          throw new Error('Invalid cast draft response');
        renderCastReview(
          castFields,
          setup,
          ReviewedCastProfilesSchema.parse(data.profiles),
        );
        const confirmation = castForm.querySelector<HTMLInputElement>(
          'input[type="checkbox"]',
        );
        if (confirmation) confirmation.checked = false;
        castStatus.textContent =
          'Drafts may invent details. Review and edit every profile before publishing.';
      } catch (error) {
        if (revision !== currentRevision || castSetup !== setup) return;
        console.error('Cast draft generation failed:', error);
        castStatus.textContent =
          'Draft generation unavailable. You can write profiles manually or retry.';
      } finally {
        generateCast.disabled = false;
      }
    })();
  });
  castForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const user = auth.currentUser;
    const setup = castSetup;
    if (!user || rootControls.hidden || !setup) {
      castStatus.textContent = 'Load the current setup first.';
      return;
    }
    let profiles: ReturnType<typeof ReviewedCastProfilesSchema.parse>;
    try {
      profiles = readCastReview(castFields);
    } catch {
      castStatus.textContent =
        'Enter a role, one to five comma-separated traits, and a history for each character. Ages must be whole numbers from 18 to 99.';
      return;
    }
    const currentRevision = revision;
    publishCast.disabled = true;
    castStatus.textContent = 'Publishing profiles...';
    void (async () => {
      try {
        const token = await user.getIdToken();
        const response = await fetch(apiUrl('/api/root/publish-cast'), {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            expectedEpisodeId: setup.episode.id,
            profiles,
          }),
        });
        if (revision !== currentRevision || castSetup !== setup) return;
        if (response.status === 409) {
          castStatus.textContent = 'The episode changed. Refresh the setup.';
          return;
        }
        if (response.status === 422) {
          castStatus.textContent =
            'A profile was rejected. Remove private details and check the content rules.';
          return;
        }
        if (!response.ok)
          throw new Error(`Cast publication HTTP ${response.status}`);
        castStatus.textContent = 'Character profiles published for everyone.';
        window.dispatchEvent(new Event('cast-published'));
      } catch (error) {
        if (revision !== currentRevision || castSetup !== setup) return;
        console.error('Cast profile publication failed:', error);
        castStatus.textContent = 'Could not publish profiles; try again.';
      } finally {
        publishCast.disabled = false;
      }
    })();
  });
  publishPremiseForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const user = auth.currentUser;
    const parsed = PublishPremiseRequestSchema.safeParse({
      expectedEpisodeId: premiseEpisodeId,
      text: publicPremise.value,
    });
    if (!user || rootControls.hidden || !parsed.success) {
      publicPremiseStatus.textContent =
        'Load the current setup and enter a public synopsis first.';
      return;
    }
    const currentRevision = revision;
    publishPremiseButton.disabled = true;
    publicPremiseStatus.textContent = 'Publishing...';
    void (async () => {
      try {
        const token = await user.getIdToken();
        const response = await fetch(apiUrl('/api/root/publish-premise'), {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(parsed.data),
        });
        if (revision !== currentRevision) return;
        if (response.status === 409) {
          publicPremiseStatus.textContent =
            'The episode changed. Refresh the setup.';
          return;
        }
        if (response.status === 422) {
          publicPremiseStatus.textContent =
            'This synopsis could not be published. Remove private details and check the content rules.';
          return;
        }
        if (!response.ok)
          throw new Error(`Public premise HTTP ${response.status}`);
        publicPremiseStatus.textContent = 'Published for everyone.';
        window.dispatchEvent(new Event('premise-published'));
      } catch (error) {
        if (revision !== currentRevision) return;
        console.error('Public initial plot publication failed:', error);
        publicPremiseStatus.textContent = 'Could not publish; try again.';
      } finally {
        publishPremiseButton.disabled = false;
      }
    })();
  });
  const renderControl = () => {
    simulationState.textContent =
      running === undefined
        ? 'Simulation status unavailable.'
        : !running
          ? 'Simulation: paused by root'
          : waitingForViewers
            ? 'Simulation: waiting for viewers'
            : 'Simulation: running';
    simulationToggle.textContent =
      running === undefined
        ? 'Simulation status unavailable'
        : running
          ? 'Pause simulation'
          : 'Resume simulation';
    simulationToggle.disabled =
      running === undefined || controlBusy || rootControls.hidden;
  };
  const refreshControl = async () => {
    if (controlLoading) return;
    controlLoading = true;
    const currentControlRevision = controlRevision;
    try {
      const response = await fetch(apiUrl('/api/simulation'), {
        cache: 'no-store',
      });
      if (!response.ok)
        throw new Error(`Simulation status HTTP ${response.status}`);
      const state = PublicSimulationStatusSchema.parse(await response.json());
      if (currentControlRevision !== controlRevision) return;
      running = state.running;
      waitingForViewers = state.waitingForViewers;
    } catch (error) {
      if (currentControlRevision !== controlRevision) return;
      console.error('Simulation status unavailable:', error);
      running = undefined;
    } finally {
      controlLoading = false;
      renderControl();
    }
  };
  void refreshControl();
  setInterval(() => void refreshControl(), 3000);
  simulationToggle.addEventListener('click', () => {
    const user = auth.currentUser;
    if (!user || rootControls.hidden || running === undefined || controlBusy)
      return;
    const desired = !running;
    const currentRevision = revision;
    controlRevision += 1;
    controlBusy = true;
    simulationControlStatus.textContent = desired
      ? 'Resuming...'
      : 'Pausing...';
    renderControl();
    void (async () => {
      try {
        const token = await user.getIdToken();
        const response = await fetch(apiUrl('/api/root/simulation'), {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ running: desired }),
        });
        if (!response.ok)
          throw new Error(`Simulation control HTTP ${response.status}`);
        const state = SimulationControlSchema.parse(await response.json());
        if (revision !== currentRevision) return;
        running = state.running;
        simulationControlStatus.textContent = state.running
          ? 'Simulation enabled; it runs when viewers are connected.'
          : 'Simulation paused. In-flight model requests may still incur costs.';
      } catch (error) {
        if (revision !== currentRevision) return;
        console.error('Simulation control failed:', error);
        running = undefined;
        simulationControlStatus.textContent =
          'Could not change simulation state; retry.';
      } finally {
        controlRevision += 1;
        controlBusy = false;
        renderControl();
        void refreshControl();
      }
    })();
  });

  const stopDiagnostics = () => {
    clearInitialSetup();
    initialSetup.open = false;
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
      const response = await fetch(apiUrl('/api/root/diagnostics'), {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
        signal: controller.signal,
      });
      if (currentRevision !== revision || controller.signal.aborted) return;
      if (response.status === 401 || response.status === 403) {
        rootControls.hidden = true;
        rootSuggestion.hidden = true;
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
            const isError =
              entry.kind === 'worker-error' ||
              entry.kind === 'enqueue-error' ||
              entry.kind === 'decision-unavailable' ||
              entry.queueError !== undefined ||
              (entry.reason !== undefined && entry.reason !== 'accepted');
            if (isError) item.classList.add('diagnostic-error');
            const parts = [
              entry.at,
              entry.kind.replaceAll('-', ' '),
              entry.queueSequence !== undefined
                ? `queue #${entry.queueSequence}`
                : '',
              entry.directorSequence !== undefined
                ? `director job #${entry.directorSequence}`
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
              entry.suggestionFailure ?? '',
              entry.plannerUnsupportedReason
                ? `planner's reported reason: ${entry.plannerUnsupportedReason}`
                : '',
              entry.validationIssues
                ? `validation: ${entry.validationIssues}`
                : '',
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
            item.textContent = `${isError ? 'ERROR · ' : ''}${parts.filter(Boolean).join(' · ')}`;
            if (entry.outputShape) {
              const output = document.createElement('pre');
              output.textContent = `Output structure (values redacted):\n${entry.outputShape}`;
              item.append(output);
            }
            return item;
          }),
      );
      diagnosticsStatus.textContent = payload.entries.length
        ? `Live diagnostics (newest first): ${payload.entries.length} retained in this process.`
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

  const loadBalance = async (
    user: User,
    currentRevision: number,
  ): Promise<boolean> => {
    try {
      const token = await user.getIdToken();
      const response = await fetch(apiUrl('/api/account'), {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
      });
      if (!response.ok) throw new Error(`Account HTTP ${response.status}`);
      const payload = (await response.json()) as {
        balance: unknown;
        isRoot?: unknown;
        isAdmin?: unknown;
      };
      const accountBalance: CreditBalance = CreditBalanceSchema.parse(
        payload.balance,
      );
      if (currentRevision !== revision) return false;
      const hasControls = payload.isRoot === true || payload.isAdmin === true;
      const suggestionUiReady = setPaidSuggestionAccount(user, hasControls);
      rootControls.hidden = !hasControls;
      rootSuggestion.hidden = !hasControls;
      rootDiagnostics.hidden = !hasControls;
      renderControl();
      if (hasControls) void loadDiagnostics(user, currentRevision);
      renderBalance(accountBalance);
      status.textContent =
        'Non-transferable credits (see wallet in Suggestions for payment mode and details)';
      await suggestionUiReady;
      return true;
    } catch (error) {
      if (currentRevision !== revision) return false;
      console.error('Account balance unavailable:', error);
      status.textContent = 'Account unavailable; try refreshing.';
      return false;
    }
  };

  const setAccountAction = (action: 'register' | 'sign-in') => {
    signInButton.classList.toggle('primary', action === 'sign-in');
    registerButton.classList.toggle('primary', action === 'register');
    const primaryButton = action === 'register' ? registerButton : signInButton;
    const secondaryButton =
      action === 'register' ? signInButton : registerButton;
    form.insertBefore(primaryButton, secondaryButton);
    passwordInput.autocomplete =
      action === 'register' ? 'new-password' : 'current-password';
  };
  const chooseAccountAction = (action: 'register' | 'sign-in') => {
    returnToSuggestionAfterAuthentication = true;
    setAccountAction(action);
  };
  signupOfferLink.addEventListener('click', () =>
    chooseAccountAction('register'),
  );
  suggestionAccountLink.addEventListener('click', () =>
    chooseAccountAction('register'),
  );
  suggestionSignInLink.addEventListener('click', () =>
    chooseAccountAction('sign-in'),
  );

  onAuthStateChanged(auth, (user) => {
    revision += 1;
    signupOffer.hidden = Boolean(user);
    suggestionAccountPrompt.hidden = Boolean(user);
    suggestionSignInPrompt.hidden = Boolean(user);
    suggestionAccountLink.hidden = Boolean(user);
    if (!user) void setPaidSuggestionAccount();
    stopDiagnostics();
    rootControls.hidden = true;
    rootSuggestion.hidden = true;
    rootDiagnostics.hidden = true;
    rootStatus.textContent = '';
    restartStatus.textContent = '';
    simulationControlStatus.textContent = '';
    renderControl();
    restartForm.reset();
    pending = undefined;
    pendingRestart = undefined;
    const currentRevision = revision;
    if (!user) {
      setAccountAction('register');
      guestPanel.hidden = false;
      signedInPanel.hidden = true;
      status.textContent = 'Sign in to use a spectator credit wallet.';
      return;
    }

    guestPanel.hidden = true;
    signedInPanel.hidden = false;
    identity.textContent = user.email ?? 'Signed-in spectator';
    balance.textContent = 'Loading credits...';
    status.textContent = 'Loading account...';
    const shouldReturnToSuggestion = returnToSuggestionAfterAuthentication;
    returnToSuggestionAfterAuthentication = false;
    void loadBalance(user, currentRevision).then((loaded) => {
      if (!shouldReturnToSuggestion || !loaded || currentRevision !== revision)
        return;
      suggestionOpen.click();
    });
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const email = String(data.get('email') ?? '').trim();
    const password = String(data.get('password') ?? '');
    const action = (event.submitter as HTMLButtonElement | null)?.value;
    if (action === 'register' || action === 'sign-in') setAccountAction(action);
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
    rootStatus.textContent = 'Checking your suggestion...';
    void (async () => {
      try {
        const token = await user.getIdToken();
        const response = await fetch(apiUrl('/api/root/interventions'), {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(request),
        });
        if (response.status === 422) {
          if (revision !== currentRevision) return;
          rootStatus.textContent =
            'The suggestion did not pass moderation. Edit the text and try again.';
          return;
        }
        if (response.status === 503) {
          const body: unknown = await response.json();
          if (revision !== currentRevision) return;
          if (
            typeof body === 'object' &&
            body !== null &&
            'error' in body &&
            body.error === 'Suggestion moderation unavailable; retry'
          ) {
            rootStatus.textContent =
              'AI moderation is unavailable. Try again when it is configured and running.';
            return;
          }
        }
        if (!response.ok)
          throw new Error(`Intervention HTTP ${response.status}`);
        if (revision !== currentRevision) return;
        if (rootText.value.trim() === request.text) rootForm.reset();
        pending = undefined;
        rootStatus.textContent = 'Suggestion queued for a future event.';
        window.dispatchEvent(new Event('suggestion-queued'));
      } catch (error) {
        if (revision !== currentRevision) return;
        console.error('Root intervention failed:', error);
        rootStatus.textContent = 'Could not submit; retry or check the text.';
      } finally {
        rootSubmit.disabled = false;
      }
    })();
  });

  restartForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const user = auth.currentUser;
    const expectedEpisodeId = episodeLabel.dataset.episodeId;
    if (!user || rootControls.hidden || !expectedEpisodeId) {
      restartStatus.textContent = 'Wait for the current episode and try again.';
      return;
    }
    const text = restartText.value.trim();
    const scenario = restartScenario.value
      ? ScenarioIdSchema.safeParse(restartScenario.value)
      : undefined;
    if (scenario && !scenario.success) {
      restartStatus.textContent = 'Choose a supported scenario and try again.';
      return;
    }
    const scenarioId = scenario?.data;
    if (
      !pendingRestart ||
      pendingRestart.text !== (text || undefined) ||
      pendingRestart.scenarioId !== scenarioId ||
      pendingRestart.expectedEpisodeId !== expectedEpisodeId
    ) {
      pendingRestart = {
        expectedEpisodeId,
        ...(text ? { text } : {}),
        ...(scenarioId ? { scenarioId } : {}),
        idempotencyKey: crypto.randomUUID(),
      };
    }
    const parsed = RootEpisodeRestartRequestSchema.safeParse(pendingRestart);
    if (!parsed.success) {
      restartStatus.textContent = 'Check the initial suggestion and try again.';
      return;
    }
    const currentRevision = revision;
    restartSubmit.disabled = true;
    restartStatus.textContent = 'Starting a new episode...';
    void (async () => {
      try {
        const token = await user.getIdToken();
        const response = await fetch(apiUrl('/api/root/restart'), {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(parsed.data),
        });
        if (revision !== currentRevision) return;
        if (response.status === 409) {
          pendingRestart = undefined;
          restartStatus.textContent =
            'The episode changed. Review it and try again.';
          return;
        }
        if (response.status === 422) {
          restartStatus.textContent =
            'The initial suggestion did not pass moderation. Edit it and try again.';
          return;
        }
        if (response.status === 503) {
          const body: unknown = await response.json();
          if (revision !== currentRevision) return;
          if (
            typeof body === 'object' &&
            body !== null &&
            'error' in body &&
            body.error === 'Suggestion moderation unavailable; retry'
          ) {
            restartStatus.textContent =
              'AI moderation is unavailable. Try again when it is configured and running, or restart without a suggestion.';
            return;
          }
        }
        if (!response.ok) throw new Error(`Restart HTTP ${response.status}`);
        const result: unknown = await response.json();
        pendingRestart = undefined;
        restartForm.reset();
        restartStatus.textContent =
          typeof result === 'object' &&
          result !== null &&
          'setupFallback' in result &&
          result.setupFallback === true
            ? 'New episode started with an authored fallback: story generation was unavailable or invalid. Review the initial setup to publish its plot.'
            : 'New episode started. Review the initial setup to publish its plot.';
        if (initialSetup.open) void loadInitialSetup();
      } catch (error) {
        if (revision !== currentRevision) return;
        console.error('Episode restart failed:', error);
        restartStatus.textContent = 'Could not restart; try again.';
      } finally {
        restartSubmit.disabled = false;
      }
    })();
  });
}
