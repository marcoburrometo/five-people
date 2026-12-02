import assert from 'node:assert/strict';
import test from 'node:test';
import {
  InMemorySimulationRepository,
  restoreFromRepository,
} from '../packages/database/src/index.ts';
import {
  reduceWorld,
  replayWorldEvents,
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
    objects: [],
  };
}

function apply(world, agentId, action, sequence) {
  const result = reduceWorld(
    world,
    { agentId, action },
    new Date(Date.parse(timestamp) + sequence * 1000),
    `event-${sequence}`,
  );
  assert.equal(result.ok, true);
  return result;
}

test('checkpoint restore replays later events into the same world state', async () => {
  const repository = new InMemorySimulationRepository();
  const initialWorld = makeWorld();
  const first = apply(
    initialWorld,
    'agent-1',
    { type: 'SPEAK', text: 'Hello.' },
    1,
  );
  assert.equal(await repository.appendEvent(first.event), true);
  await repository.saveCheckpoint({
    version: 1,
    episodeId: first.state.episodeId,
    sequence: first.state.sequence,
    capturedAt: first.state.updatedAt,
    state: first.state,
  });

  const second = apply(
    first.state,
    'agent-2',
    { type: 'MOVE_TO', position: { x: 5, y: 0 } },
    2,
  );
  assert.equal(await repository.appendEvent(second.event), true);

  const restored = await restoreFromRepository(
    repository,
    initialWorld.episodeId,
    initialWorld,
    replayWorldEvents,
  );

  assert.deepEqual(restored, second.state);
});

test('event appends are idempotent and preserve monotonic sequence order', async () => {
  const repository = new InMemorySimulationRepository();
  const initialWorld = makeWorld();
  const first = apply(
    initialWorld,
    'agent-1',
    { type: 'SPEAK', text: 'Hello.' },
    1,
  );
  const second = apply(
    first.state,
    'agent-2',
    { type: 'SPEAK', text: 'Hi.' },
    2,
  );
  const third = apply(
    second.state,
    'agent-3',
    { type: 'SPEAK', text: 'Hey.' },
    3,
  );

  assert.equal(await repository.appendEvent(first.event), true);
  assert.equal(await repository.appendEvent(first.event), false);
  assert.deepEqual(
    await repository.readEventsAfter(initialWorld.episodeId, 0),
    [first.event],
  );
  await assert.rejects(
    repository.appendEvent(third.event),
    /Expected event sequence 2/,
  );
  assert.equal(await repository.appendEvent(second.event), true);
  assert.equal(await repository.appendEvent(third.event), true);
  await assert.rejects(
    repository.appendEvent({ ...first.event, eventId: 'other' }),
    /Conflicting event sequence/,
  );
});

test('conflicting event and checkpoint writes are rejected', async () => {
  const repository = new InMemorySimulationRepository();
  const initialWorld = makeWorld();
  const first = apply(
    initialWorld,
    'agent-1',
    { type: 'SPEAK', text: 'Hello.' },
    1,
  );
  assert.equal(await repository.appendEvent(first.event), true);
  await assert.rejects(
    repository.appendEvent({
      ...first.event,
      payload: {
        ...first.event.payload,
        action: { type: 'SPEAK', text: 'Changed.' },
      },
    }),
    /Conflicting event ID/,
  );

  const checkpoint = {
    version: 1,
    episodeId: first.state.episodeId,
    sequence: first.state.sequence,
    capturedAt: first.state.updatedAt,
    state: first.state,
  };
  await repository.saveCheckpoint(checkpoint);
  await assert.rejects(
    repository.saveCheckpoint({
      ...checkpoint,
      sequence: 0,
      state: initialWorld,
    }),
    /move backwards/,
  );
  await assert.rejects(
    repository.saveCheckpoint({
      ...checkpoint,
      sequence: 2,
    }),
    /does not match/,
  );
});
