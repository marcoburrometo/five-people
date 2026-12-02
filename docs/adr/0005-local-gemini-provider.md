# ADR 0005: Opt-in Gemini for the local live room

## Status

Accepted

## Context

The scripted local provider is deterministic but repeats a small set of lines.
The existing decision engine already isolates agent context, validates actions,
and applies timeout, budget, and WAIT fallback protections.

## Decision

Keep the fake provider as the default. Allow an explicitly configured local
API process to use Gemini's documented OpenAI-compatible chat completions
endpoint through the existing adapter. Require a server-side Gemini API key,
model, daily budget, and positive input and output token prices. Never expose
the key or private contexts to the browser. The Firestore connection remains
restricted to the local emulator. Gemini decisions use a longer timeout and
lease and a slower polling interval than the offline demo.

## Consequences

Model calls send the selected agent's private context to Google and can incur
charges. The process-local estimated budget is not a provider-side spend cap,
survives neither restarts nor multiple processes, and depends on supplied
prices and reported usage. The provider may still repeat dialogue or produce
invalid actions; no improvement is guaranteed without a live evaluation.
Replay consumes recorded events and never calls the model.
