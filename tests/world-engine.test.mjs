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
  applySceneChanges,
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

test('speech delivery is validated, public, and replayable without changing legacy speech', () => {
  const initial = makeWorld();
  for (const delivery of [undefined, 'shouting', 'crying']) {
    const action = {
      type: 'SPEAK',
      text: 'Listen!',
      ...(delivery ? { delivery } : {}),
    };
    const command = { agentId: 'agent-1', action };
    assert.equal(validateContractAction(command, initial).success, true);
    const result = reduceWorld(initial, command, new Date(timestamp), 'speech');
    assert.equal(result.ok, true);
    assert.deepEqual(result.event.payload.action, action);
    assert.deepEqual(toPublicWorldEvent(result.event).payload.action, action);
    assert.deepEqual(replayWorldEvents(initial, [result.event]), result.state);
  }
  for (const delivery of ['angry', '', { text: 'crying' }]) {
    const command = {
      agentId: 'agent-1',
      action: { type: 'SPEAK', text: 'Listen!', delivery },
    };
    assert.equal(validateContractAction(command, initial).success, false);
    assert.equal(reduceWorld(initial, command, new Date(timestamp)).ok, false);
  }
});

test('compound scene plans commit one replayable event or leave every consequence unapplied', () => {
  const initial = makeWorld();
  const before = structuredClone(initial);
  const changes = [
    { type: 'lighting', lighting: 'outage' },
    {
      type: 'add-object',
      object: { id: 'dog', kind: 'dog', position: { x: 7, y: 5 } },
    },
    {
      type: 'add-object',
      object: { id: 'cat', kind: 'cat', position: { x: 8, y: 5 } },
    },
  ];
  const result = applySceneChanges(
    initial,
    changes,
    new Date(timestamp),
    'compound',
  );
  assert.equal(result.event.sequence, 1);
  assert.equal(result.state.sequence, 1);
  assert.equal(result.state.environment.lighting, 'outage');
  assert.deepEqual(
    result.state.objects.slice(-2).map((object) => object.kind),
    ['dog', 'cat'],
  );
  const event = WorldEventSchema.parse(result.event);
  assert.equal(toPublicWorldEvent(event).payload.changes.length, 3);
  const observation = result.state.agents[0].private.memories.at(-1);
  assert.equal(observation.provenance, 'authoritative-event');
  assert.equal(observation.sourceSequence, result.event.sequence);
  assert.equal(observation.sourceEventId, result.event.eventId);
  assert.equal(observation.certainty, 1);
  const historical = structuredClone(event);
  delete historical.payload.memoryVersion;
  assert.equal(
    replayWorldEvents(initial, [historical]).agents[0].private.memories.length,
    0,
  );
  assert.deepEqual(replayWorldEvents(initial, [event]), result.state);
  assert.deepEqual(initial, before);
  const unseen = applySceneChanges(
    initial,
    [
      {
        type: 'add-object',
        object: { id: 'far-dog', kind: 'dog', position: { x: 9, y: 7 } },
      },
      { type: 'remove-object', objectId: 'far-dog' },
    ],
    new Date(timestamp),
    'unseen',
  );
  assert.ok(
    unseen.state.agents.every((agent) => agent.private.memories.length === 0),
  );
  assert.deepEqual(replayWorldEvents(initial, [unseen.event]), unseen.state);
  assert.throws(
    () =>
      applySceneChanges(
        initial,
        [
          changes[0],
          changes[1],
          {
            ...changes[2],
            object: {
              ...changes[2].object,
              position: changes[1].object.position,
            },
          },
        ],
        new Date(timestamp),
        'collision',
      ),
    /unavailable/,
  );
  assert.deepEqual(initial, before);
});

test('new observations distinguish reported speech from committed outcomes and preserve legacy replay', () => {
  const initial = makeWorld();
  const spoken = reduceWorld(
    initial,
    {
      agentId: 'agent-1',
      action: { type: 'SPEAK', text: 'I heard there is a secret tunnel.' },
    },
    new Date(timestamp),
    'claim',
    true,
  );
  assert.equal(spoken.ok, true);
  const heard = spoken.state.agents[1].private.memories.at(-1);
  assert.equal(heard.provenance, 'reported-speech');
  assert.equal(heard.certainty, undefined);
  assert.equal(heard.sourceEventId, 'claim');
  assert.deepEqual(replayWorldEvents(initial, [spoken.event]), spoken.state);
  const historical = structuredClone(spoken.event);
  delete historical.payload.memoryVersion;
  const replayed = replayWorldEvents(initial, [historical]);
  assert.deepEqual(Object.keys(replayed.agents[1].private.memories[0]).sort(), [
    'content',
    'recordedAt',
  ]);
  const outage = structuredClone(initial);
  outage.environment = {
    weather: 'clear',
    lighting: 'outage',
    fire: null,
    smoke: false,
  };
  outage.objects.push({
    id: 'breaker',
    kind: 'power-switch',
    position: { x: 0, y: 1 },
  });
  const repaired = reduceWorld(
    outage,
    { agentId: 'agent-1', action: { type: 'USE_OBJECT', objectId: 'breaker' } },
    new Date(timestamp),
    'repair',
    true,
  );
  const confirmed = repaired.state.agents[1].private.memories.at(-1);
  assert.equal(confirmed.provenance, 'authoritative-event');
  assert.equal(confirmed.certainty, 1);
  assert.equal(JSON.parse(confirmed.content).environment.lighting, 'normal');
  assert.deepEqual(replayWorldEvents(outage, [repaired.event]), repaired.state);
  assert.equal(
    JSON.stringify(toPublicWorldEvent(repaired.event)).includes('provenance'),
    false,
  );
});

test('power repair and fire suppression are committed object effects, not spoken claims', () => {
  const initial = makeWorld();
  initial.environment = {
    weather: 'storm',
    lighting: 'outage',
    fire: { x: 0, y: 2 },
    smoke: true,
  };
  initial.objects.push(
    { id: 'breaker', kind: 'power-switch', position: { x: 0, y: 1 } },
    { id: 'extinguisher', kind: 'extinguisher', position: { x: 1, y: 2 } },
    { id: 'radio', kind: 'radio', position: { x: 2, y: 2 } },
  );
  const speak = reduceWorld(
    initial,
    {
      agentId: 'agent-1',
      action: { type: 'SPEAK', text: 'I fixed the power!' },
    },
    new Date(timestamp),
  );
  assert.equal(speak.state.environment.lighting, 'outage');
  const unavailable = reduceWorld(
    initial,
    { agentId: 'agent-2', action: { type: 'USE_OBJECT', objectId: 'radio' } },
    new Date(timestamp),
  );
  assert.equal(unavailable.ok, false);
  assert.match(unavailable.reason, /requires power/);
  const repair = reduceWorld(
    initial,
    { agentId: 'agent-1', action: { type: 'USE_OBJECT', objectId: 'breaker' } },
    new Date(timestamp),
    'repair',
  );
  assert.equal(repair.ok, true);
  assert.equal(repair.state.environment.lighting, 'normal');
  assert.equal(repair.event.payload.objectEffect, 'restore-power');
  assert.equal(
    toPublicWorldEvent(repair.event).payload.environment.lighting,
    'normal',
  );
  const suppress = reduceWorld(
    repair.state,
    {
      agentId: 'agent-1',
      action: { type: 'USE_OBJECT', objectId: 'extinguisher' },
    },
    new Date(timestamp),
    'suppress',
  );
  assert.equal(suppress.ok, true);
  assert.equal(suppress.event.payload.environment.fire, null);
  assert.equal(suppress.state.environment.smoke, false);
  assert.deepEqual(
    replayWorldEvents(initial, [repair.event, suppress.event]),
    suppress.state,
  );
  const distant = structuredClone(initial);
  distant.environment.fire = { x: 9, y: 7 };
  const noReach = reduceWorld(
    distant,
    {
      agentId: 'agent-1',
      action: { type: 'USE_OBJECT', objectId: 'extinguisher' },
    },
    new Date(timestamp),
  );
  assert.deepEqual(noReach.state.environment.fire, distant.environment.fire);
  assert.equal(noReach.event.payload.environment, undefined);
  const legacyRadio = {
    version: 1,
    episodeId: initial.episodeId,
    eventId: 'legacy-radio',
    sequence: 1,
    occurredAt: timestamp,
    type: 'action.applied',
    payload: {
      agentId: 'agent-2',
      action: { type: 'USE_OBJECT', objectId: 'radio' },
    },
  };
  assert.equal(
    replayWorldEvents(initial, [legacyRadio]).environment.lighting,
    'outage',
  );
  const legacyExtinguisher = {
    ...legacyRadio,
    eventId: 'legacy-extinguisher',
    payload: {
      agentId: 'agent-1',
      action: { type: 'USE_OBJECT', objectId: 'extinguisher' },
    },
  };
  assert.equal(
    replayWorldEvents(initial, [legacyExtinguisher]).environment.fire,
    null,
  );
});

test('useful object effects change bounded needs and replay recorded outcomes while legacy uses stay unchanged', () => {
  const initial = makeWorld();
  initial.objects.push(
    { id: 'coffee', kind: 'coffee-machine', position: { x: 0, y: 2 } },
    { id: 'guitar', kind: 'guitar', position: { x: 1, y: 2 } },
    { id: 'weights', kind: 'weights', position: { x: 2, y: 1 } },
  );
  let state = initial;
  const events = [];
  for (const [objectId, effect] of [
    ['coffee', 'refresh'],
    ['guitar', 'entertain'],
    ['weights', 'exercise'],
  ]) {
    const result = reduceWorld(
      state,
      { agentId: 'agent-1', action: { type: 'USE_OBJECT', objectId } },
      new Date(timestamp),
    );
    assert.equal(result.ok, true);
    assert.equal(result.event.payload.objectEffect, effect);
    WorldEventSchema.parse(result.event);
    state = result.state;
    events.push(result.event);
  }
  assert.equal(state.agents[0].dynamics.needs.rest, 19);
  assert.equal(state.agents[0].dynamics.needs.connection, 30);
  assert.equal(state.agents[0].dynamics.mood.valence, 18);
  assert.deepEqual(replayWorldEvents(initial, events), state);
  const historical = structuredClone(events[0]);
  delete historical.payload.objectEffect;
  delete historical.payload.characterUpdates;
  const legacy = replayWorldEvents(initial, [historical]);
  assert.equal(legacy.agents[0].dynamics, undefined);
});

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

test('character interactions are validated, recorded publicly and replayed without moving either actor', () => {
  const world = makeWorld();
  const command = {
    agentId: 'agent-1',
    action: {
      type: 'INTERACT',
      interaction: 'hug',
      targetAgentId: 'agent-2',
    },
  };
  assert.equal(validateContractAction(command, world).success, true);
  const result = reduceWorld(
    world,
    command,
    new Date(timestamp),
    'hug-event',
    true,
  );
  assert.equal(result.ok, true);
  assert.deepEqual(result.state.agents[0].position, world.agents[0].position);
  assert.deepEqual(result.state.agents[1].position, world.agents[1].position);
  assert.deepEqual(
    toPublicWorldEvent(result.event).payload.action,
    command.action,
  );
  assert.deepEqual(replayWorldEvents(world, [result.event]), result.state);
  assert.equal(
    result.state.agents[0].private.memories.at(-1).provenance,
    'authoritative-event',
  );

  for (const action of [
    { type: 'INTERACT', interaction: 'punch', targetAgentId: 'agent-3' },
    { type: 'INTERACT', interaction: 'wave', targetAgentId: 'missing' },
    { type: 'INTERACT', interaction: 'wave', targetAgentId: 'agent-1' },
    { type: 'INTERACT', interaction: 'dance', targetAgentId: 'agent-2' },
  ]) {
    assert.equal(
      reduceWorld(world, { agentId: 'agent-1', action }, new Date(timestamp))
        .ok,
      false,
    );
  }
  const distantWave = {
    agentId: 'agent-1',
    action: {
      type: 'INTERACT',
      interaction: 'wave',
      targetAgentId: 'agent-5',
    },
  };
  assert.equal(validateContractAction(distantWave, world).success, true);
  assert.equal(reduceWorld(world, distantWave, new Date(timestamp)).ok, true);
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
