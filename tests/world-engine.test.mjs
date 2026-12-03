import assert from 'node:assert/strict';
import test from 'node:test';
import {
  toPublicSnapshot,
  toPublicWorldEvent,
  validateActionCommand as validateContractAction,
  WorldEventSchema,
  WorldStateSchema,
} from '../packages/contracts/src/index.ts';
import {
  applySceneChange,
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

test('scene changes persist, project safely and replay without provider calls', () => {
  const initial = makeWorld();
  const changes = [
    { type: 'fire', position: { x: 4, y: 3 }, smoke: true },
    { type: 'lighting', lighting: 'outage' },
    { type: 'weather', weather: 'storm' },
    {
      type: 'add-object',
      object: { id: 'new-phone', kind: 'phone', position: { x: 7, y: 4 } },
    },
    { type: 'remove-object', objectId: 'new-phone' },
  ];
  let world = initial;
  const events = [];
  for (const [index, change] of changes.entries()) {
    const result = applySceneChange(
      world,
      change,
      new Date(Date.parse(timestamp) + index * 1000),
      `scene-${index}`,
    );
    events.push(result.event);
    world = result.state;
    WorldEventSchema.parse(result.event);
    toPublicWorldEvent(result.event);
  }
  assert.deepEqual(replayWorldEvents(initial, events), world);
  assert.equal(toPublicSnapshot(world).environment.weather, 'storm');
  assert.equal(toPublicSnapshot(world).environment.lighting, 'outage');
  assert.deepEqual(toPublicSnapshot(world).environment.fire, { x: 4, y: 3 });
  assert.ok(world.agents.every((agent) => agent.dynamics.mood.arousal > 20));
  assert.equal(
    JSON.stringify(events.map(toPublicWorldEvent)).includes('secrets'),
    false,
  );
  assert.throws(() =>
    applySceneChange(
      world,
      { type: 'fire', position: { x: 999, y: 0 }, smoke: true },
      new Date(world.updatedAt),
      'bad',
    ),
  );
  assert.throws(
    () =>
      applySceneChange(
        world,
        { type: 'fire', position: world.agents[0].position, smoke: true },
        new Date(world.updatedAt),
        'occupied',
      ),
    /occupied by a character/,
  );
  assert.throws(() =>
    applySceneChange(
      world,
      {
        type: 'add-object',
        object: { id: 'chair-1', kind: 'chair', position: { x: 7, y: 4 } },
      },
      new Date(world.updatedAt),
      'bad',
    ),
  );
});

test('scene animals and visitors survive replay and cannot be treated as objects', () => {
  const initial = makeWorld();
  const { event, state } = applySceneChange(
    initial,
    {
      type: 'add-object',
      object: { id: 'puppy', kind: 'dog', position: { x: 0, y: 1 } },
    },
    new Date(timestamp),
    'puppy-arrives',
  );
  assert.deepEqual(replayWorldEvents(initial, [event]), state);
  assert.equal(toPublicSnapshot(state).objects.at(-1).kind, 'dog');
  assert.equal(toPublicWorldEvent(event).payload.change.object.kind, 'dog');
  assert.equal(state.agents.length, 5);
  for (const action of [
    { type: 'MOVE_TO', position: { x: 0, y: 1 } },
    { type: 'USE_OBJECT', objectId: 'puppy' },
  ]) {
    const command = { agentId: 'agent-1', action };
    assert.equal(validateContractAction(command, state).success, false);
    assert.equal(reduceWorld(state, command, new Date(timestamp)).ok, false);
  }
  assert.throws(
    () =>
      applySceneChange(
        state,
        { type: 'fire', position: { x: 0, y: 1 }, smoke: true },
        new Date(timestamp),
        'occupied-fire',
      ),
    /scene character/,
  );
  const removed = applySceneChange(
    state,
    { type: 'remove-object', objectId: 'puppy' },
    new Date(timestamp),
    'puppy-leaves',
  );
  assert.deepEqual(
    replayWorldEvents(initial, [event, removed.event]),
    removed.state,
  );
  assert.ok(
    !toPublicSnapshot(removed.state).objects.some(
      (object) => object.id === 'puppy',
    ),
  );
});

test('an extinguisher clears nearby fire when used', () => {
  let world = makeWorld();
  world = applySceneChange(
    world,
    { type: 'fire', position: { x: 0, y: 1 }, smoke: true },
    new Date(timestamp),
    'fire-for-extinguisher',
  ).state;
  world = applySceneChange(
    world,
    {
      type: 'add-object',
      object: {
        id: 'extinguisher-1',
        kind: 'extinguisher',
        position: { x: 0, y: 2 },
      },
    },
    new Date(timestamp),
    'add-extinguisher',
  ).state;
  const result = reduceWorld(
    world,
    {
      agentId: 'agent-1',
      action: { type: 'USE_OBJECT', objectId: 'extinguisher-1' },
    },
    new Date(timestamp),
  );
  assert.equal(result.ok, true);
  assert.equal(result.state.environment?.fire, null);
  assert.equal(result.state.environment?.smoke, false);
});

test('expanded furniture supports sitting and couches support sleeping', () => {
  let world = makeWorld();
  for (const [kind, id, position] of [
    ['sofa', 'sofa-1', { x: 0, y: 1 }],
    ['armchair', 'armchair-1', { x: 4, y: 3 }],
  ]) {
    const result = applySceneChange(
      world,
      { type: 'add-object', object: { id, kind, position } },
      new Date(timestamp),
      `sit-${id}`,
    );
    world = result.state;
  }
  assert.equal(
    validateContractAction(
      { agentId: 'agent-1', action: { type: 'SIT', objectId: 'sofa-1' } },
      world,
    ).success,
    true,
  );
  assert.equal(
    reduceWorld(
      world,
      { agentId: 'agent-1', action: { type: 'SIT', objectId: 'sofa-1' } },
      new Date(timestamp),
    ).ok,
    true,
  );
  assert.equal(
    reduceWorld(
      world,
      { agentId: 'agent-1', action: { type: 'SLEEP' } },
      new Date(timestamp),
    ).ok,
    true,
  );
});

test('scene extras stop at 24 additions and removal releases a slot', () => {
  let world = makeWorld();
  for (let index = 0; index < 24; index += 1) {
    const result = applySceneChange(
      world,
      {
        type: 'add-object',
        object: {
          id: `extra-${index}`,
          kind: index % 2 === 0 ? 'bird' : 'bicycle',
          position: { x: index % 10, y: 4 + Math.floor(index / 10) },
        },
      },
      new Date(timestamp),
      `extra-add-${index}`,
    );
    world = result.state;
  }
  assert.equal(world.environment.extraObjectIds.length, 24);
  assert.throws(
    () =>
      applySceneChange(
        world,
        {
          type: 'add-object',
          object: { id: 'extra-24', kind: 'rabbit', position: { x: 9, y: 6 } },
        },
        new Date(timestamp),
        'extra-limit',
      ),
    /extra limit/,
  );
  const removed = applySceneChange(
    world,
    { type: 'remove-object', objectId: 'extra-23' },
    new Date(timestamp),
    'extra-remove',
  );
  assert.equal(removed.state.environment.extraObjectIds.length, 23);
});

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

  // Interactions are allowed up to three tiles away.
  const useFromThreeTiles = reduceWorld(
    world,
    { agentId: 'agent-1', action: { type: 'USE_OBJECT', objectId: 'phone-1' } },
    new Date(timestamp),
  );
  assert.equal(useFromThreeTiles.ok, true);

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

test('conditions respond to time and actions while personality changes gradually', () => {
  let world = makeWorld();
  const events = [];
  function act(action, minutes) {
    const result = reduceWorld(
      world,
      { agentId: 'agent-1', action },
      new Date(Date.parse(timestamp) + minutes * 60_000),
      undefined,
      true,
      true,
    );
    assert.equal(result.ok, true);
    world = result.state;
    events.push(result.event);
    return world.agents[0].dynamics;
  }
  const first = act({ type: 'SPEAK', text: 'Hello' }, 0);
  assert.equal(first.needs.connection, 30);
  assert.equal(first.personality.sociability, 50);
  const angry = act({ type: 'REACT', reaction: 'angry' }, 5);
  assert.equal(angry.mood.valence, -25);
  assert.equal(angry.mood.arousal, 45);
  assert.ok(angry.needs.rest > first.needs.rest);
  act({ type: 'SPEAK', text: 'One' }, 10);
  act({ type: 'SPEAK', text: 'Two' }, 20);
  const fourthSpeech = act({ type: 'SPEAK', text: 'Three' }, 30);
  assert.equal(fourthSpeech.personality.sociability, 50);
  const afterHour = act({ type: 'WAIT', seconds: 1 }, 60);
  assert.equal(afterHour.personality.sociability, 51);
  assert.ok(afterHour.mood.valence > angry.mood.valence);
  assert.ok(afterHour.mood.arousal < angry.mood.arousal);
  for (const minute of [61, 62, 63, 64]) {
    act({ type: 'SPEAK', text: 'More' }, minute);
  }
  assert.equal(world.agents[0].dynamics.personality.sociability, 51);
  assert.equal(
    act({ type: 'WAIT', seconds: 1 }, 120).personality.sociability,
    52,
  );
  assert.equal(WorldStateSchema.safeParse(world).success, true);
  assert.deepEqual(replayWorldEvents(makeWorld(), events), world);
});

test('legacy history initializes on a new action and recorded dynamics replay exactly', () => {
  const initial = makeWorld();
  const old = reduceWorld(
    initial,
    { agentId: 'agent-1', action: { type: 'WAIT', seconds: 1 } },
    new Date(timestamp),
  );
  assert.equal(old.state.agents[0].dynamics, undefined);
  const next = reduceWorld(
    old.state,
    { agentId: 'agent-1', action: { type: 'REACT', reaction: 'happy' } },
    new Date(Date.parse(timestamp) + 60_000),
    undefined,
    true,
    true,
  );
  assert.equal(next.state.agents[0].dynamics.mood.valence, 25);
  assert.deepEqual(
    replayWorldEvents(initial, [old.event, next.event]),
    next.state,
  );
  const recorded = structuredClone(next.event);
  recorded.payload.characterUpdates[0].dynamics.mood.valence = 42;
  assert.equal(
    replayWorldEvents(old.state, [recorded]).agents[0].dynamics.mood.valence,
    42,
  );
  const invalid = structuredClone(next.event);
  invalid.payload.characterUpdates[1].agentId =
    invalid.payload.characterUpdates[0].agentId;
  assert.equal(WorldEventSchema.safeParse(invalid).success, false);
  assert.throws(
    () => replayWorldEvents(old.state, [invalid]),
    /character updates/i,
  );
});

test('rest and emotional reactivity follow bounded repeated behavior', () => {
  let world = makeWorld();
  world.agents[0].position = { x: 5, y: 1 };
  const act = (action, minutes) => {
    const result = reduceWorld(
      world,
      { agentId: 'agent-1', action },
      new Date(Date.parse(timestamp) + minutes * 60_000),
      undefined,
      true,
      true,
    );
    assert.equal(result.ok, true);
    world = result.state;
    return world.agents[0].dynamics;
  };
  for (const minute of [0, 10, 20, 30]) {
    act({ type: 'REACT', reaction: 'surprised' }, minute);
  }
  assert.equal(world.agents[0].dynamics.personality.reactivity, 50);
  assert.equal(world.agents[0].dynamics.mood.arousal, 100);
  assert.equal(
    act({ type: 'WAIT', seconds: 1 }, 60).personality.reactivity,
    51,
  );
  const beforeSleep = world.agents[0].dynamics.needs.rest;
  const sleeping = act({ type: 'SLEEP' }, 60);
  assert.ok(
    Math.abs(sleeping.needs.rest - Math.max(0, beforeSleep - 25)) < 0.000001,
  );
  for (const minute of [70, 80, 90, 100]) {
    act({ type: 'REACT', reaction: 'neutral' }, minute);
  }
  assert.equal(world.agents[0].dynamics.personality.reactivity, 51);
  assert.equal(
    act({ type: 'WAIT', seconds: 1 }, 120).personality.reactivity,
    50,
  );
});
