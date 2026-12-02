import assert from 'node:assert/strict';
import test from 'node:test';
import {
  WorldEventSchema,
  WorldStateSchema,
} from '../packages/contracts/src/index.ts';
import {
  createSeededRandom,
  createSimulationState,
  reduceWorld,
  replayWorldEvents,
  stepSimulation,
} from '../packages/world-engine/src/index.ts';

const timestamp = '2026-01-01T00:00:00.000Z';

function makeWorld() {
  return {
    version: 1,
    episodeId: 'episode-1',
    sequence: 0,
    updatedAt: timestamp,
    map: { id: 'office', width: 10, height: 8 },
    agents: Array.from({ length: 5 }, (_, index) => ({
      id: `agent-${index + 1}`,
      name: `Agent ${index + 1}`,
      position: { x: index, y: 0 },
      status: 'idle',
      private: { goals: [], secrets: [], memories: [] },
    })),
    objects: [
      { id: 'chair-1', kind: 'chair', position: { x: 1, y: 1 } },
      { id: 'bed-1', kind: 'bed', position: { x: 6, y: 1 } },
      { id: 'phone-1', kind: 'phone', position: { x: 2, y: 1 } },
    ],
  };
}

class TestClock {
  current;

  constructor(value = timestamp) {
    this.current = new Date(value);
  }

  now() {
    return new Date(this.current);
  }

  advance(milliseconds) {
    this.current = new Date(this.current.getTime() + milliseconds);
  }
}

test('reducer rejects invalid and occupied actions without mutating state', () => {
  const world = makeWorld();
  const before = structuredClone(world);
  const result = reduceWorld(
    world,
    {
      agentId: 'agent-1',
      action: { type: 'MOVE_TO', position: { x: 1, y: 0 } },
    },
    new Date(timestamp),
  );

  assert.equal(result.ok, false);
  assert.equal(result.state, world);
  assert.deepEqual(world, before);
  assert.equal(
    reduceWorld(
      world,
      { agentId: 'missing', action: { type: 'SLEEP' } },
      new Date(timestamp),
    ).ok,
    false,
  );
  assert.equal(
    reduceWorld(
      world,
      {
        agentId: 'agent-1',
        action: { type: 'MOVE_TO', position: { x: 10, y: 1 } },
      },
      new Date(timestamp),
    ).ok,
    false,
  );
});

test('reducer applies movement and nearby object interactions immutably', () => {
  const world = makeWorld();
  const move = reduceWorld(
    world,
    {
      agentId: 'agent-1',
      action: { type: 'MOVE_TO', position: { x: 0, y: 1 } },
    },
    new Date(timestamp),
  );
  assert.equal(move.ok, true);
  assert.deepEqual(move.state.agents[0].position, { x: 0, y: 1 });
  assert.equal(move.state.agents[0].status, 'moving');
  assert.deepEqual(world.agents[0].position, { x: 0, y: 0 });

  const nearChairWorld = {
    ...world,
    agents: world.agents.map((agent, index) =>
      index === 0 ? { ...agent, position: { x: 0, y: 1 } } : agent,
    ),
  };
  const sit = reduceWorld(
    nearChairWorld,
    { agentId: 'agent-1', action: { type: 'SIT', objectId: 'chair-1' } },
    new Date(timestamp),
  );
  assert.equal(sit.ok, true);
  assert.equal(sit.state.agents[0].status, 'sitting');
  assert.deepEqual(sit.state.agents[0].position, { x: 1, y: 1 });

  const usePhone = reduceWorld(
    world,
    { agentId: 'agent-3', action: { type: 'USE_OBJECT', objectId: 'phone-1' } },
    new Date(timestamp),
  );
  assert.equal(usePhone.ok, true);
  assert.equal(usePhone.event.sequence, 1);
  assert.equal(WorldEventSchema.safeParse(usePhone.event).success, true);

  const tooFar = reduceWorld(
    world,
    { agentId: 'agent-1', action: { type: 'USE_OBJECT', objectId: 'bed-1' } },
    new Date(timestamp),
  );
  assert.equal(tooFar.ok, false);
  assert.equal(tooFar.state, world);
});

test('scheduler respects action cooldowns and leaves rejected actions unchanged', () => {
  const world = makeWorld();
  const state = createSimulationState(world);
  state.nextDecisionAt = Object.fromEntries(
    world.agents.map((agent) => [
      agent.id,
      agent.id === 'agent-1' ? Date.parse(timestamp) : Number.POSITIVE_INFINITY,
    ]),
  );
  const clock = new TestClock();
  const dependencies = {
    clock,
    random: createSeededRandom(7),
    cooldownMs: 1_000,
    decide: () => ({ type: 'WAIT', seconds: 10 }),
  };

  const first = stepSimulation(state, dependencies);
  assert.equal(first.agentId, 'agent-1');
  assert.equal(
    first.state.nextDecisionAt['agent-1'],
    Date.parse(timestamp) + 10_000,
  );
  const duringCooldown = stepSimulation(first.state, dependencies);
  assert.equal(duringCooldown.state, first.state);

  clock.advance(10_000);
  const afterCooldown = stepSimulation(first.state, dependencies);
  assert.equal(afterCooldown.agentId, 'agent-1');

  const rejected = stepSimulation(state, {
    ...dependencies,
    decide: () => ({ type: 'MOVE_TO', position: { x: 1, y: 0 } }),
  });
  assert.equal(rejected.result?.ok, false);
  assert.equal(rejected.state, state);
});

test('five scripted agents produce deterministic replayable events', () => {
  const scripts = {
    'agent-1': { type: 'MOVE_TO', position: { x: 0, y: 1 } },
    'agent-2': { type: 'SIT', objectId: 'chair-1' },
    'agent-3': { type: 'USE_OBJECT', objectId: 'phone-1' },
    'agent-4': { type: 'WAIT', seconds: 2 },
    'agent-5': { type: 'SPEAK', text: 'Good morning.' },
  };

  function runEpisode() {
    const initialWorld = makeWorld();
    const clock = new TestClock();
    const random = createSeededRandom(42);
    let state = createSimulationState(initialWorld);
    for (let turn = 0; turn < 5; turn += 1) {
      state = stepSimulation(state, {
        clock,
        random,
        cooldownMs: 60_000,
        decide: (agent) => scripts[agent.id],
      }).state;
      clock.advance(500);
    }

    return { initialWorld, state };
  }

  const first = runEpisode();
  const second = runEpisode();
  assert.deepEqual(first.state.events, second.state.events);
  assert.equal(first.state.events.length, 5);
  assert.equal(
    new Set(first.state.events.map((event) => event.payload.agentId)).size,
    5,
  );
  assert.equal(WorldStateSchema.safeParse(first.state.world).success, true);
  assert.deepEqual(
    replayWorldEvents(first.initialWorld, first.state.events),
    first.state.world,
  );
});
