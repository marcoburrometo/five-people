import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import {
  applyCharacterUpdates,
  describeCondition,
  describeReflection,
} from '../apps/web/src/characters.ts';
import {
  describePublicEvent,
  EpisodeRecap,
  formatHistoryTime,
  historyEventCategory,
  LivePlaybackBacklog,
  LiveSceneContext,
  PublicEventCursor,
  PublicEventDescriptions,
  showInHistory,
} from '../apps/web/src/history.ts';

const event = (
  sequence,
  type = 'action.applied',
  payload = {
    agentId: 'mara',
    action: { type: 'SPEAK', text: 'Hello <world>' },
  },
) => ({
  version: 1,
  episodeId: 'episode-one',
  eventId: `event-${sequence}`,
  sequence,
  occurredAt: '2026-01-01T00:00:00.000Z',
  type,
  payload,
});

test('history and replay descriptions resolve object names in event order', () => {
  const descriptions = new PublicEventDescriptions({
    agents: [{ id: 'mara', name: 'Mara' }],
    objects: [{ id: 'chair-1', kind: 'chair', position: { x: 1, y: 1 } }],
  });
  const use = (sequence, id, type = 'USE_OBJECT') =>
    event(sequence, 'action.applied', {
      agentId: 'mara',
      action: { type, objectId: id },
    });
  const added = event(1, 'world.context_changed', {
    change: {
      type: 'add-object',
      object: {
        id: 'context-suggestion-68-1-2',
        kind: 'coffee-machine',
        position: { x: 2, y: 2 },
      },
    },
    characterUpdates: [],
  });
  const used = use(2, 'context-suggestion-68-1-2');
  const removed = event(3, 'world.object_removed', {
    objectId: 'context-suggestion-68-1-2',
  });
  const unknown = use(4, 'context-suggestion-68-1-2');
  const sitting = use(5, 'chair-1', 'SIT');
  for (const entry of [added, used, removed, unknown, sitting])
    descriptions.add(entry);
  assert.equal(descriptions.describe(used), 'Mara used the coffee machine.');
  assert.equal(
    descriptions.describe(removed),
    'Object removed: the coffee machine.',
  );
  assert.equal(descriptions.describe(unknown), 'Mara used an object.');
  assert.equal(descriptions.describe(sitting), 'Mara sat on the chair.');
  assert.equal(descriptions.describe(used), 'Mara used the coffee machine.');
});

test('scenario state does not mislabel ordinary object uses', () => {
  const action = event(1, 'action.applied', {
    agentId: 'mara',
    action: { type: 'USE_OBJECT', objectId: 'guitar' },
    scenarioState: {
      scenarioId: 'the-party',
      refreshments: 2,
      musicPlaying: true,
    },
  });
  const objects = new Map([
    ['guitar', { id: 'guitar', kind: 'guitar', position: { x: 0, y: 0 } }],
  ]);
  assert.equal(
    describePublicEvent(action, new Map([['mara', 'Mara']]), objects),
    'Mara used the guitar.',
  );
});

test('compound scene changes resolve objects added earlier in the same event', () => {
  const object = { id: 'temporary', kind: 'cactus', position: { x: 1, y: 1 } };
  const added = { type: 'add-object', object };
  const removed = { type: 'remove-object', objectId: object.id };
  const entry = event(1, 'world.context_changed', {
    change: added,
    changes: [added, removed],
    characterUpdates: [],
  });
  assert.equal(
    describePublicEvent(entry, new Map()),
    'A cactus appeared in the room. Object removed: the cactus.',
  );
});

test('scene context and history consume every compound change and recorded object repairs', () => {
  const context = new LiveSceneContext({
    agents: [],
    objects: [],
    environment: {
      weather: 'clear',
      lighting: 'normal',
      fire: null,
      smoke: false,
    },
  });
  const blackout = { type: 'lighting', lighting: 'outage' };
  const dog = {
    type: 'add-object',
    object: { id: 'dog', kind: 'dog', position: { x: 1, y: 1 } },
  };
  const compound = event(1, 'world.context_changed', {
    change: blackout,
    changes: [blackout, dog],
    characterUpdates: [],
  });
  context.add(compound, true);
  assert.deepEqual(context.view().conditions, ['Power outage', 'Dog present']);
  assert.match(
    describePublicEvent(compound, new Map()),
    /lights went out.*dog entered/,
  );
  const repair = event(2, 'action.applied', {
    agentId: 'mara',
    action: { type: 'USE_OBJECT', objectId: 'breaker' },
    objectEffect: 'restore-power',
    environment: {
      weather: 'clear',
      lighting: 'normal',
      fire: null,
      smoke: false,
    },
  });
  context.add(repair, true);
  assert.deepEqual(context.view().conditions, ['Dog present']);
  assert.match(
    describePublicEvent(repair, new Map([['mara', 'Mara']])),
    /Mara restored the power/,
  );
});

test('cow scene changes are visible in history and scene conditions', () => {
  const context = new LiveSceneContext({ agents: [], objects: [] });
  const arrived = event(1, 'world.context_changed', {
    change: {
      type: 'add-object',
      object: { id: 'cow', kind: 'cow', position: { x: 1, y: 1 } },
    },
    characterUpdates: [],
  });
  context.add(arrived, true);
  assert.ok(context.view().conditions.includes('Cow present'));
  assert.match(describePublicEvent(arrived, new Map()), /cow appeared/);
});

test('new and generic animals are described accurately in history and scene conditions', () => {
  const context = new LiveSceneContext({ agents: [], objects: [] });
  for (const [index, kind] of [
    'elephant',
    'animal',
    'sheep',
    'sheep',
  ].entries()) {
    const arrived = event(index + 1, 'world.context_changed', {
      change: {
        type: 'add-object',
        object: { id: `${kind}-${index}`, kind, position: { x: index, y: 1 } },
      },
      characterUpdates: [],
    });
    context.add(arrived, true);
    if (kind === 'elephant' || kind === 'animal')
      assert.equal(
        describePublicEvent(arrived, new Map()),
        `An ${kind} appeared in the room.`,
      );
  }
  assert.ok(context.view().conditions.includes('Elephant present'));
  assert.ok(context.view().conditions.includes('Animal present'));
  assert.ok(context.view().conditions.includes('2 sheep present'));
});

test('roommate turn requests are described and projected without implying a takeover', () => {
  const state = {
    scenarioId: 'the-roommates',
    choresRemaining: 3,
    turnAgentId: 'mara',
    turnStartedSequence: 1,
    waitingAgentIds: ['bea'],
  };
  const context = new LiveSceneContext({
    agents: [
      { id: 'mara', name: 'Mara' },
      { id: 'bea', name: 'Bea' },
    ],
    objects: [],
    scenarioState: state,
  });
  const request = event(2, 'action.applied', {
    agentId: 'bea',
    action: { type: 'USE_OBJECT', objectId: 'scenario-turn' },
    scenarioState: state,
  });
  assert.match(
    describePublicEvent(request, new Map([['bea', 'Bea']])),
    /requested/,
  );
  assert.ok(context.view().conditions.includes('Waiting: Bea'));
});

test('history timestamps show precise UTC time across date and offset boundaries', () => {
  assert.equal(formatHistoryTime('2026-01-01T00:00:00.000Z'), '00:00:00 UTC');
  assert.equal(formatHistoryTime('2026-01-01T00:30:45+01:00'), '23:30:45 UTC');
});

test('history resumes without duplicates and rejects gaps or another episode', () => {
  const cursor = new PublicEventCursor('episode-one');
  assert.equal(cursor.accept(event(1)), true);
  assert.equal(cursor.accept(event(1)), false);
  assert.throws(() => cursor.accept(event(3)), /gap/i);
  assert.equal(cursor.sequence, 1);
  assert.throws(
    () => cursor.accept({ ...event(2), episodeId: 'other' }),
    /episode/i,
  );
  assert.equal(cursor.accept(event(2)), true);
});

test('history hides waits and movements while preserving event sequence and other actions', () => {
  const cursor = new PublicEventCursor('episode-one');
  const events = [
    event(1),
    event(2, 'action.applied', {
      agentId: 'mara',
      action: { type: 'WAIT', seconds: 20 },
    }),
    event(3, 'agent.action_hidden', {}),
    event(4, 'action.applied', {
      agentId: 'mara',
      action: { type: 'MOVE_TO', position: { x: 1, y: 1 } },
    }),
  ];
  assert.deepEqual(
    events
      .filter((entry) => cursor.accept(entry) && showInHistory(entry))
      .map((entry) => entry.sequence),
    [1, 3],
  );
  assert.equal(cursor.sequence, 4);
});

test('only live events count toward bounded playback and completed events free space', () => {
  const backlog = new LivePlaybackBacklog();
  for (let sequence = 1; sequence <= 100; sequence += 1) {
    assert.equal(backlog.add(sequence, 100), true);
    backlog.complete(sequence, 100);
  }
  for (let sequence = 101; sequence <= 120; sequence += 1)
    assert.equal(backlog.add(sequence, 100), true);
  backlog.complete(101, 100);
  assert.equal(backlog.add(121, 100), true);
  assert.equal(backlog.add(122, 100), false);
});

test('history describes public dialogue, movement and hidden actions', () => {
  const names = new Map([['mara', 'Mara']]);
  assert.equal(describePublicEvent(event(1), names), 'Mara: Hello <world>');
  for (const delivery of ['shouting', 'crying']) {
    assert.equal(
      describePublicEvent(
        event(1, 'action.applied', {
          agentId: 'mara',
          action: { type: 'SPEAK', text: 'Hello <world>', delivery },
        }),
        names,
      ),
      `Mara: [${delivery}] Hello <world>`,
    );
  }
  assert.equal(
    describePublicEvent(
      event(2, 'action.applied', {
        agentId: 'mara',
        action: { type: 'MOVE_TO', position: { x: 2, y: 3 } },
      }),
      names,
    ),
    'Mara moved to (2, 3).',
  );
  assert.equal(
    describePublicEvent(event(3, 'agent.action_hidden', {}), names),
    'A private action occurred.',
  );
});

test('history describes friendly and hostile character interactions', () => {
  const names = new Map([
    ['mara', 'Mara'],
    ['noah', 'Noah'],
  ]);
  for (const [sequence, interaction, expected] of [
    [1, 'high-five', 'Mara high-fived Noah.'],
    [2, 'punch', 'Mara punched Noah.'],
  ]) {
    assert.equal(
      describePublicEvent(
        event(sequence, 'action.applied', {
          agentId: 'mara',
          action: {
            type: 'INTERACT',
            interaction,
            targetAgentId: 'noah',
          },
        }),
        names,
      ),
      expected,
    );
  }
});

test('history distinguishes suggestions, dialogue and scene changes', () => {
  const names = new Map();
  const suggestion = event(1, 'root.intervention', {
    text: 'A puppy enters <the room>.',
  });
  assert.deepEqual(historyEventCategory(suggestion), {
    kind: 'suggestion',
    label: 'Suggestion',
  });
  assert.equal(
    describePublicEvent(suggestion, names),
    'Suggested: A puppy enters <the room>.',
  );
  assert.equal(
    describePublicEvent(event(2, 'root.intervention', {}), names),
    'Suggestion text is not available.',
  );
  assert.equal(historyEventCategory(event(3)).kind, 'dialogue');
  assert.equal(
    historyEventCategory(event(4, 'world.weather_changed', { weather: 'rain' }))
      .kind,
    'scene',
  );
  assert.equal(
    historyEventCategory(
      event(5, 'action.applied', {
        agentId: 'mara',
        action: { type: 'MOVE_TO', position: { x: 1, y: 1 } },
      }),
    ).kind,
    'movement',
  );
});

test('recap keeps recent public developments and interactions, excluding routine and private events', () => {
  const recap = new EpisodeRecap();
  assert.deepEqual(recap.highlights(), {
    developments: [],
    interactions: [],
  });
  recap.add(event(1, 'root.intervention', {}));
  recap.add(event(2, 'agent.action_hidden', {}));
  recap.add(
    event(3, 'action.applied', {
      agentId: 'mara',
      action: { type: 'WAIT', seconds: 20 },
    }),
  );
  recap.add(
    event(4, 'action.applied', {
      agentId: 'mara',
      action: { type: 'MOVE_TO', position: { x: 1, y: 1 } },
    }),
  );
  for (let sequence = 5; sequence <= 8; sequence++) recap.add(event(sequence));
  recap.add(event(9, 'world.weather_changed', { weather: 'rain' }));
  const highlights = recap.highlights();
  assert.deepEqual(
    highlights.interactions.map((entry) => entry.sequence),
    [6, 7, 8],
  );
  assert.deepEqual(
    highlights.developments.map((entry) => entry.sequence),
    [9],
  );
  recap.add(
    event(10, 'world.context_changed', {
      change: { type: 'fire', position: { x: 3, y: 2 }, smoke: true },
      characterUpdates: [],
    }),
  );
  assert.deepEqual(
    recap.highlights().developments.map((entry) => entry.sequence),
    [9, 10],
  );
});

test('scene context restores conditions from the snapshot and follows public events', () => {
  const scene = new LiveSceneContext({
    agents: [],
    objects: [],
    environment: {
      fire: { x: 2, y: 1 },
      smoke: true,
      lighting: 'outage',
      weather: 'storm',
    },
  });
  scene.add(
    event(1, 'world.context_changed', {
      change: { type: 'fire', position: null, smoke: false },
      characterUpdates: [],
    }),
    false,
  );
  scene.add(event(2), false);
  scene.add(event(3, 'agent.action_hidden', {}), false);
  scene.add(
    event(4, 'action.applied', {
      agentId: 'mara',
      action: { type: 'WAIT', seconds: 20 },
    }),
    false,
  );
  assert.deepEqual(scene.view().conditions, [
    'Fire in the room',
    'Smoke',
    'Power outage',
    'Weather: storm',
  ]);
  assert.equal(scene.view().dialogue.sequence, 2);
  assert.equal(scene.view().action, null);
  scene.add(
    event(5, 'action.applied', {
      agentId: 'mara',
      action: { type: 'USE_OBJECT', objectId: 'phone' },
    }),
    true,
  );
  scene.add(
    event(6, 'world.context_changed', {
      change: { type: 'fire', position: null, smoke: false },
      characterUpdates: [],
    }),
    true,
  );
  scene.add(event(7, 'world.weather_changed', { weather: 'clear' }), true);
  assert.deepEqual(scene.view().conditions, ['Power outage']);
  assert.equal(scene.view().action.sequence, 5);
  assert.equal(scene.view().dialogue.sequence, 2);
  scene.add(
    event(8, 'world.context_changed', {
      change: { type: 'lighting', lighting: 'normal' },
      characterUpdates: [],
    }),
    true,
  );
  assert.deepEqual(scene.view().conditions, ['No active scene effects']);
  scene.add(
    event(9, 'world.context_changed', {
      change: {
        type: 'add-object',
        object: { id: 'puppy', kind: 'dog', position: { x: 1, y: 1 } },
      },
      characterUpdates: [],
    }),
    true,
  );
  assert.deepEqual(scene.view().conditions, ['Dog present']);
  scene.add(
    event(10, 'world.context_changed', {
      change: { type: 'remove-object', objectId: 'puppy' },
      characterUpdates: [],
    }),
    true,
  );
  assert.deepEqual(scene.view().conditions, ['No active scene effects']);
  assert.equal(
    new LiveSceneContext({ agents: [], objects: [] }).view().dialogue,
    null,
  );
});

test('cast conditions update from ordered public actions and hidden events', () => {
  const agents = Array.from({ length: 5 }, (_, index) => ({
    id: `agent-${index}`,
    name: `Agent ${index}`,
    position: { x: index, y: 0 },
    status: 'idle',
  }));
  const condition = {
    mood: { valence: -30, arousal: 55 },
    needs: { rest: 67.2, connection: 32.8 },
    personality: { sociability: 51, reactivity: 50 },
  };
  const characterUpdates = agents.map(({ id }) => ({ agentId: id, condition }));
  applyCharacterUpdates(
    agents,
    event(1, 'agent.action_hidden', { characterUpdates }),
  );
  assert.match(
    describeCondition(agents[0].condition),
    /Mood: tense.*Rest need: 67\/100.*Connection need: 33\/100/,
  );
  const altered = structuredClone(characterUpdates);
  altered[0].condition.mood.valence = 30;
  altered[0].condition.reflection = {
    thought: 'safety',
    basedOnSequence: 2,
  };
  applyCharacterUpdates(
    agents,
    event(2, 'action.applied', {
      agentId: 'agent-0',
      action: { type: 'WAIT', seconds: 1 },
      characterUpdates: altered,
    }),
  );
  assert.match(describeCondition(agents[0].condition), /Mood: positive/);
  assert.equal(
    describeReflection(agents[0].condition.reflection),
    'I should find a safe way out.',
  );
  assert.equal(
    describeReflection({
      text: 'The hallway is smoky; I should check on Mara.',
      basedOnSequence: 3,
    }),
    'The hallway is smoky; I should check on Mara.',
  );
  altered[1].agentId = altered[0].agentId;
  assert.throws(
    () =>
      applyCharacterUpdates(
        agents,
        event(3, 'agent.action_hidden', { characterUpdates: altered }),
      ),
    /roster/,
  );
});

test(
  'public event reads page through long histories in order',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const require = createRequire(
      new URL('../packages/database/package.json', import.meta.url),
    );
    const { initializeApp, deleteApp } = require('firebase-admin/app');
    const { getFirestore } = require('firebase-admin/firestore');
    const { FirestoreSimulationRepository } = await import(
      '../packages/database/src/index.ts'
    );
    const app = initializeApp(
      { projectId: `demo-history-test-${Date.now()}` },
      `history-test-${Date.now()}`,
    );
    try {
      const db = getFirestore(app);
      const batch = db.batch();
      const episodeId = 'history-test';
      for (let sequence = 1; sequence <= 205; sequence++) {
        batch.set(
          db.doc(`episodes/${episodeId}/publicEvents/event-${sequence}`),
          {
            version: 1,
            episodeId,
            eventId: `event-${sequence}`,
            sequence,
            occurredAt: '2026-01-01T00:00:00.000Z',
            type: 'agent.action_hidden',
            payload: {},
          },
        );
      }
      await batch.commit();
      const repository = new FirestoreSimulationRepository(db);
      const first = await repository.readPublicEventsAfter(episodeId, 0, 100);
      const second = await repository.readPublicEventsAfter(
        episodeId,
        100,
        100,
      );
      const third = await repository.readPublicEventsAfter(episodeId, 200, 100);
      assert.deepEqual(
        [first.length, second.length, third.length],
        [100, 100, 5],
      );
      assert.deepEqual(
        [...first, ...second, ...third].map((item) => item.sequence),
        Array.from({ length: 205 }, (_, index) => index + 1),
      );
      await assert.rejects(
        repository.readPublicEventsAfter(episodeId, 0, 0),
        /Limit/,
      );
    } finally {
      await deleteApp(app);
    }
  },
);
