import type { CharacterDynamics } from '@five-people/contracts';
import type { SimulationAction } from './index.js';

const HOUR_MS = 60 * 60 * 1000;
const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, Math.round(value * 1_000_000) / 1_000_000));
const toward = (value: number, target: number, amount: number) =>
  value < target
    ? Math.min(target, value + amount)
    : Math.max(target, value - amount);

function initialDynamics(at: string): CharacterDynamics {
  return {
    version: 1,
    updatedAt: at,
    mood: { valence: 0, arousal: 20 },
    needs: { rest: 25, connection: 35 },
    personality: { sociability: 50, reactivity: 50 },
    evidence: {
      sociability: 0,
      reactivity: 0,
      sociabilityChangedAt: at,
      reactivityChangedAt: at,
    },
  };
}

export function advanceCharacterDynamics(
  previous: CharacterDynamics | undefined,
  at: string,
  action?: SimulationAction,
): CharacterDynamics {
  const state = structuredClone(previous ?? initialDynamics(at));
  const hours =
    Math.max(0, Date.parse(at) - Date.parse(state.updatedAt)) / HOUR_MS;
  state.updatedAt = at;
  state.needs.rest = clamp(state.needs.rest + hours * 4, 0, 100);
  state.needs.connection = clamp(state.needs.connection + hours * 3, 0, 100);
  state.mood.valence = clamp(
    toward(state.mood.valence, 0, hours * 8),
    -100,
    100,
  );
  state.mood.arousal = clamp(toward(state.mood.arousal, 20, hours * 8), 0, 100);

  if (action?.type === 'SLEEP') {
    state.needs.rest = clamp(state.needs.rest - 25, 0, 100);
  } else if (action?.type === 'SPEAK') {
    state.needs.connection = clamp(state.needs.connection - 5, 0, 100);
    state.evidence.sociability = Math.min(4, state.evidence.sociability + 1);
  } else if (action?.type === 'REACT') {
    const shifts = {
      happy: [25, 10],
      sad: [-25, -5],
      angry: [-25, 25],
      surprised: [0, 30],
      neutral: [0, 0],
    } as const;
    const [valence, arousal] = shifts[action.reaction];
    if (action.reaction === 'neutral') {
      state.mood.valence = clamp(toward(state.mood.valence, 0, 15), -100, 100);
      state.mood.arousal = clamp(toward(state.mood.arousal, 20, 15), 0, 100);
    } else {
      state.mood.valence = clamp(state.mood.valence + valence, -100, 100);
      state.mood.arousal = clamp(state.mood.arousal + arousal, 0, 100);
    }
    state.evidence.reactivity = clamp(
      state.evidence.reactivity + (action.reaction === 'neutral' ? -1 : 1),
      -4,
      4,
    );
  }

  const now = Date.parse(at);
  if (
    state.evidence.sociability === 4 &&
    now - Date.parse(state.evidence.sociabilityChangedAt) >= HOUR_MS
  ) {
    state.personality.sociability = Math.min(
      100,
      state.personality.sociability + 1,
    );
    state.evidence.sociability = 0;
    state.evidence.sociabilityChangedAt = at;
  }
  if (
    Math.abs(state.evidence.reactivity) === 4 &&
    now - Date.parse(state.evidence.reactivityChangedAt) >= HOUR_MS
  ) {
    state.personality.reactivity = clamp(
      state.personality.reactivity + Math.sign(state.evidence.reactivity),
      0,
      100,
    );
    state.evidence.reactivity = 0;
    state.evidence.reactivityChangedAt = at;
  }
  return state;
}
