# ADR 0045: Decision context token budget

## Status

Accepted

## Context

Agent decisions fill the context with ranked private memories until
`maxInputTokens` is reached, so nearly every call pays for the full budget.
Repeated identical memories add cost without information.

## Decision

- `decideAgentAction` accepts `maxContextMemories` (default 24). After
  relevance ranking, at most that many memories are kept, and memories with
  identical content are included once. The newest active suggestion and recent
  reported speech keep their ranking priority.
- Token usage per call remains observable through the existing
  `provider-usage` decision trace, which is the baseline for further tuning.
- The static system prompt stays first and the dynamic context last in the
  request so provider-side prefix caching applies.

- `createQuietSkipProvider` (opt-in via `LIVE_AI_SKIP_QUIET=1`) answers `WAIT`
  for 60 seconds without a model call when the character is alone and there is
  no fire, smoke, scenario state, suggestion, whisper or reported speech in the
  last six memories. Budget reservations settle at zero tokens.
- `LIVE_AI_MAX_OUTPUT_TOKENS` makes the output cap configurable.
- Not adopted: per-situation model routing (the budget uses one price pair, so
  mixed models would make cost accounting inaccurate) and rewriting the system
  prompt (needs replay A/B evidence first).

## Consequences

Input tokens per decision drop for agents with long memory logs. Replays are
unaffected because they use recorded events without LLM calls. Context
selection stays deterministic and the original memories are never mutated.
