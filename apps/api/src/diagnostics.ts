import type { DecisionReason } from '@five-people/agent-engine';

type Log = Pick<Console, 'info' | 'error'>;

const guidance: Record<Exclude<DecisionReason, 'accepted'>, string> = {
  budget:
    'Check the configured daily budget and token prices; restart resets the local ledger.',
  'context-too-large': 'The agent context exceeds the configured input limit.',
  timeout:
    'The provider timed out; check connectivity and provider availability.',
  'provider-error':
    'Check the provider HTTP status, model, key, and connectivity.',
  'invalid-usage':
    'The provider returned missing, invalid, or excessive token usage.',
  'invalid-output': 'The provider response did not match the action schema.',
  'invalid-action': 'The proposed action was rejected by the world rules.',
  'private-suggestion': 'The proposed speech repeated a private suggestion.',
};

export function createLiveDiagnostics(
  log: Log = console,
  options?: { logInvalidOutput?: boolean },
) {
  let lastFallback: string | undefined;
  let lastInvalidOutput: string | undefined;
  let lastHttpStatus: number | undefined;
  let firstAccepted = false;
  let waitingForLease = false;

  return {
    started(kind: 'fake' | 'gemini', model?: string, apiKey?: string) {
      const safeModel =
        model &&
        /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(model) &&
        (!apiKey || !model.includes(apiKey))
          ? model
          : '[redacted]';
      log.info(
        kind === 'fake'
          ? 'Live AI provider: fake (offline).'
          : `Live AI provider: Gemini; model: ${safeModel}.`,
      );
      log.info(
        'Existing episode history may contain decisions from a previous provider.',
      );
    },
    httpStatus(status: number) {
      if (status >= 200 && status < 300) {
        lastHttpStatus = undefined;
      } else if (status !== lastHttpStatus) {
        lastHttpStatus = status;
        const advice =
          status === 401 || status === 403
            ? 'Check the API key and its permissions.'
            : status === 404
              ? 'Check the configured model and its availability.'
              : status === 429
                ? 'Check provider quotas and rate limits.'
                : 'Check provider availability and configuration.';
        log.error(`Gemini request failed: HTTP ${status}. ${advice}`);
      }
    },
    lease(acquired: boolean) {
      if (!acquired && !waitingForLease) {
        waitingForLease = true;
        log.info(
          'Live worker is waiting for the episode lease; another worker may be active.',
        );
      } else if (acquired && waitingForLease) {
        waitingForLease = false;
        log.info('Live worker acquired the episode lease.');
      }
    },
    fallback(
      reason: Exclude<DecisionReason, 'accepted'>,
      detail?: string,
      invalidOutput?: string,
    ) {
      const message = `Agent decision fallback to WAIT: ${reason}. ${guidance[reason]}${detail ? ` ${detail}.` : ''}`;
      if (message !== lastFallback) {
        lastFallback = message;
        log.error(message);
      }
      // Opt-in debug logging: rejected output may echo private agent
      // context, so it stays out of logs unless explicitly enabled.
      if (
        options?.logInvalidOutput &&
        invalidOutput !== undefined &&
        invalidOutput !== lastInvalidOutput
      ) {
        lastInvalidOutput = invalidOutput;
        log.error(`Rejected provider output (local log): ${invalidOutput}`);
      }
    },
    accepted(kind: 'fake' | 'gemini', episodeId: string, sequence: number) {
      if (lastFallback) {
        lastFallback = undefined;
        lastInvalidOutput = undefined;
        log.info('Agent decisions have recovered from fallback.');
      }
      if (!firstAccepted) {
        firstAccepted = true;
        log.info(
          `First new accepted ${kind} decision committed: episode ${episodeId}, sequence ${sequence}. Earlier history may use another provider.`,
        );
      }
    },
  };
}

export type LiveDiagnostics = ReturnType<typeof createLiveDiagnostics>;
