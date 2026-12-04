import type { ScenarioState } from '@five-people/contracts';

export function useScenarioObject(
  state: ScenarioState,
  objectId: string,
  agentId: string,
  sequence: number,
): { state: ScenarioState } | { reason: string } | undefined {
  switch (state.scenarioId) {
    case 'the-family':
      if (objectId !== 'scenario-chores') return undefined;
      return state.choresRemaining === 0
        ? { reason: 'All family chores are complete' }
        : { state: { ...state, choresRemaining: state.choresRemaining - 1 } };
    case 'the-party':
      if (objectId === 'scenario-music')
        return { state: { ...state, musicPlaying: !state.musicPlaying } };
      if (objectId === 'scenario-refreshments')
        return state.refreshments === 0
          ? { reason: 'No refreshments are ready' }
          : { state: { ...state, refreshments: state.refreshments - 1 } };
      if (objectId === 'scenario-supplies')
        return state.refreshments === 5
          ? { reason: 'Refreshments are already full' }
          : { state: { ...state, refreshments: state.refreshments + 1 } };
      return undefined;
    case 'the-cabin':
      if (objectId === 'scenario-heater') {
        if (state.heating) return { state: { ...state, heating: false } };
        return state.fuel === 0
          ? { reason: 'The heater needs fuel' }
          : { state: { ...state, fuel: state.fuel - 1, heating: true } };
      }
      if (objectId === 'scenario-fuel')
        return state.fuel === 3
          ? { reason: 'Fuel storage is full' }
          : state.fuelSupply === 0
            ? { reason: 'No fuel supplies remain' }
            : {
                state: {
                  ...state,
                  fuel: state.fuel + 1,
                  fuelSupply: state.fuelSupply - 1,
                },
              };
      return undefined;
    case 'the-spaceship':
      if (objectId === 'scenario-console') {
        if (state.missionStage === 3) return { reason: 'Mission is complete' };
        if (state.energy === 0) return { reason: 'The console needs energy' };
        return {
          state: {
            ...state,
            energy: state.energy - 1,
            missionStage: state.missionStage + 1,
          },
        };
      }
      if (objectId === 'scenario-energy')
        return state.energy === 3
          ? { reason: 'Energy reserve is full' }
          : { state: { ...state, energy: state.energy + 1 } };
      return undefined;
    case 'the-roommates':
      if (objectId === 'scenario-chores')
        return state.choresRemaining === 0
          ? { reason: 'All apartment chores are complete' }
          : { state: { ...state, choresRemaining: state.choresRemaining - 1 } };
      if (objectId === 'scenario-turn') {
        if (state.turnAgentId === agentId) {
          const [next, ...waiting] = state.waitingAgentIds;
          return {
            state: {
              ...state,
              turnAgentId: next ?? null,
              turnStartedSequence: next ? sequence : null,
              waitingAgentIds: waiting,
            },
          };
        }
        if (
          state.turnAgentId === null ||
          (state.turnStartedSequence !== null &&
            sequence - state.turnStartedSequence >= 5)
        )
          return {
            state: {
              ...state,
              turnAgentId: agentId,
              turnStartedSequence: sequence,
              waitingAgentIds: state.waitingAgentIds.filter(
                (id) => id !== agentId,
              ),
            },
          };
        return {
          state: {
            ...state,
            waitingAgentIds: state.waitingAgentIds.includes(agentId)
              ? state.waitingAgentIds.filter((id) => id !== agentId)
              : [...state.waitingAgentIds, agentId],
          },
        };
      }
      return undefined;
  }
}
