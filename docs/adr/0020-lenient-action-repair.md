# ADR 0020: Lenient world rules with action repair

## Status

Accepted.

## Context

Model-proposed actions were frequently rejected by strict world rules — a
MOVE_TO onto an occupied tile, or a SIT/USE_OBJECT/SLEEP more than one tile
from the target — and every rejection degraded to a 20-second WAIT. Viewers
saw "The proposed action was rejected by the world rules" often, and the
simulation stalled. LLM output must still be validated (see
[ADR 0002](0002-isolated-agent-decisions.md)); removing validation is not an
option.

## Decision

Two complementary changes, both keeping the server authoritative:

1. **Relaxed thresholds** in `@five-people/world-engine`: USE_OBJECT, SIT and
   SLEEP now work within `INTERACTION_RANGE` (three Manhattan tiles) instead
   of one. Loosening an acceptance rule keeps previously recorded events
   replayable.
2. **Deterministic action repair** in `@five-people/agent-engine`, applied in
   `validateAgentAction` before the reducer check:
   - an out-of-map MOVE_TO target is clamped into the map;
   - a MOVE_TO target blocked by an agent or scene character snaps to the
     nearest free tile (scan order makes ties deterministic);
   - an out-of-reach USE_OBJECT/SIT becomes a MOVE_TO toward the object;
   - a USE_OBJECT/SIT object id that does not exist resolves to the unique
     world object whose id or kind matches the reference ("printer" for
     "office-printer"), restricted to kinds the action can legally target;
     ambiguous references still reject, and diagnostics details only ever
     name the resolved public id, never the raw model-provided one;
   - SLEEP with no bed in reach becomes a MOVE_TO toward the nearest bed.

   The repaired action is validated by `reduceWorld` as before and committed
   events contain only the valid repaired action, so replay is unaffected.
   Accepted repairs carry a `repaired: ...` detail for diagnostics.

3. **Output shape repair** in `decideAgentAction` before schema validation.
   Live models frequently flatten the response — the action type as a string
   with the action's fields alongside it
   (`{"action":"SPEAK","text":"..."}`), or a bare action object without the
   `action` wrapper (`{"type":"SPEAK","text":"..."}`). These shapes are
   rebuilt into the expected envelope without inventing or dropping values;
   the rebuilt action still passes through the strict action schema and the
   world rules, so unknown types, unknown fields and invalid `sceneSignal`
   values keep rejecting. Accepted reshapes carry a
   `repaired: provider output shape` detail, and rejected ones log the
   original raw output locally.

Intents that cannot be made valid (unknown objects, scene-character use,
self-whispers, occupied seats, private-suggestion speech) still reject and
fall back to WAIT. WHISPER is never repaired into public SPEAK, so private
text cannot leak into public snapshots.

## Consequences

- Far fewer `invalid-action` fallbacks; agents walk toward out-of-reach
  targets instead of idling.
- Repair runs only in the decision path; `reduceWorld`, replay and scripted
  simulation inputs are validated exactly as before.
- Concurrent intents on the same tile resolve to distinct free tiles because
  each decision is re-validated (and re-repaired) against the fresh world
  before commit.
