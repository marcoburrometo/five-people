import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AgentActionSchema,
  PrivateSnapshotSchema,
  PublicSnapshotSchema,
  PublicWorldEventSchema,
  RootInterventionRequestSchema,
  toPrivateSnapshot,
  toPublicSnapshot,
  toPublicWorldEvent,
  validateActionCommand,
  WorldEventLogSchema,
  WorldEventSchema,
  WorldStateSchema,
} from '../packages/contracts/src/index.ts';

const timestamp = '2026-01-01T00:00:00.000Z';

test('new suggestions enforce 120 characters without rejecting historical 500-character events', () => {
  const request = {
    idempotencyKey: 'ad3276d2-8e27-47e0-8d3c-6e15de6c1f19',
    text: 'a'.repeat(120),
  };
  assert.equal(RootInterventionRequestSchema.safeParse(request).success, true);
  assert.equal(
    RootInterventionRequestSchema.safeParse({
      ...request,
      text: 'a'.repeat(121),
    }).success,
    false,
  );
  const historical = {
    version: 1,
    episodeId: 'old',
    eventId: 'root-1',
    sequence: 1,
    occurredAt: timestamp,
    type: 'root.intervention',
    payload: { text: 'a'.repeat(500) },
  };
  assert.equal(WorldEventSchema.safeParse(historical).success, true);
  assert.equal(PublicWorldEventSchema.safeParse(historical).success, true);
  assert.deepEqual(toPublicWorldEvent(historical).payload, {});
});

test('public suggestion events accept validated text without exposing private intervention projections', () => {
  const intervention = {
    version: 1,
    episodeId: 'episode-1',
    eventId: 'root-1',
    sequence: 1,
    occurredAt: timestamp,
    type: 'root.intervention',
    payload: { text: 'A visitor arrives.' },
  };
  const projected = toPublicWorldEvent(intervention);
  assert.deepEqual(projected.payload, {});
  assert.equal(PublicWorldEventSchema.safeParse(projected).success, true);
  assert.equal(
    PublicWorldEventSchema.safeParse({
      ...projected,
      payload: { text: intervention.payload.text },
    }).success,
    true,
  );
  assert.equal(
    PublicWorldEventSchema.safeParse({
      ...projected,
      payload: { text: intervention.payload.text, userId: 'private' },
    }).success,
    false,
  );
});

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
      position: { x: index, y: 1 },
      status: 'idle',
      private: {
        goals: ['Make a friend'],
        secrets: ['A private secret'],
        memories: [{ recordedAt: timestamp, content: 'Private memory' }],
      },
    })),
    objects: [
      { id: 'chair-1', kind: 'chair', position: { x: 2, y: 2 } },
      { id: 'phone-1', kind: 'phone', position: { x: 3, y: 2 } },
    ],
  };
}

test('world state requires five unique agents and valid map positions', () => {
  const world = makeWorld();
  assert.equal(WorldStateSchema.safeParse(world).success, true);
  assert.equal(
    WorldStateSchema.safeParse({ ...world, agents: world.agents.slice(1) })
      .success,
    false,
  );
  assert.equal(
    WorldStateSchema.safeParse({
      ...world,
      agents: world.agents.map((agent, index) =>
        index === 4 ? { ...agent, id: 'agent-1' } : agent,
      ),
    }).success,
    false,
  );
  assert.equal(
    WorldStateSchema.safeParse({
      ...world,
      objects: [{ id: 'chair-1', kind: 'chair', position: { x: 10, y: 2 } }],
    }).success,
    false,
  );
});

test('actions reject malformed payloads and targets outside the world', () => {
  const world = WorldStateSchema.parse(makeWorld());
  assert.equal(
    AgentActionSchema.safeParse({ type: 'SPEAK', text: '' }).success,
    false,
  );
  assert.equal(
    validateActionCommand(
      {
        agentId: 'agent-1',
        action: { type: 'WHISPER', targetAgentId: 'missing', text: 'Hi' },
      },
      world,
    ).success,
    false,
  );
  assert.equal(
    validateActionCommand(
      { agentId: 'agent-1', action: { type: 'SIT', objectId: 'missing' } },
      world,
    ).success,
    false,
  );
  assert.equal(
    validateActionCommand(
      {
        agentId: 'agent-1',
        action: { type: 'MOVE_TO', position: { x: 10, y: 1 } },
      },
      world,
    ).success,
    false,
  );
  assert.equal(
    validateActionCommand(
      { agentId: 'agent-1', action: { type: 'SIT', objectId: 'chair-1' } },
      world,
    ).success,
    true,
  );
  assert.equal(
    validateActionCommand(
      { agentId: 'agent-1', action: { type: 'SIT', objectId: 'phone-1' } },
      world,
    ).success,
    false,
  );
});

test('public projection contains no private agent state', () => {
  const world = WorldStateSchema.parse(makeWorld());
  const snapshot = toPublicSnapshot(world);

  assert.equal(PublicSnapshotSchema.safeParse(snapshot).success, true);
  assert.equal('private' in snapshot.agents[0], false);
  assert.equal(
    PublicSnapshotSchema.safeParse({
      ...snapshot,
      agents: snapshot.agents.map((agent, index) =>
        index === 0 ? { ...agent, private: world.agents[0].private } : agent,
      ),
    }).success,
    false,
  );
  assert.equal(
    PublicSnapshotSchema.safeParse({
      ...snapshot,
      agents: snapshot.agents.map((agent, index) =>
        index === 0 ? { ...agent, position: { x: 10, y: 0 } } : agent,
      ),
    }).success,
    false,
  );
  const privateSnapshot = toPrivateSnapshot(world, 'agent-1');
  assert.equal(PrivateSnapshotSchema.safeParse(privateSnapshot).success, true);
  assert.equal(privateSnapshot.agent.id, 'agent-1');
  assert.deepEqual(privateSnapshot.agent.private, world.agents[0].private);
  assert.equal('agents' in privateSnapshot, false);
  assert.throws(() => toPrivateSnapshot(world, 'missing-agent'));
});

test('event log requires contiguous ordered events for one episode', () => {
  const first = {
    version: 1,
    episodeId: 'episode-1',
    eventId: 'event-1',
    sequence: 1,
    occurredAt: timestamp,
    type: 'action.applied',
    payload: { agentId: 'agent-1', action: { type: 'WAIT', seconds: 5 } },
  };
  const second = {
    ...first,
    eventId: 'event-2',
    sequence: 2,
    type: 'world.object_removed',
    payload: { objectId: 'chair-1' },
  };

  assert.equal(WorldEventLogSchema.safeParse([first, second]).success, true);
  assert.equal(WorldEventLogSchema.safeParse([second, first]).success, false);
  assert.equal(
    WorldEventLogSchema.safeParse([
      first,
      { ...second, episodeId: 'episode-2' },
    ]).success,
    false,
  );
  assert.equal(
    WorldEventLogSchema.safeParse([
      first,
      { ...second, sequence: 2, payload: { objectId: 'chair-1', extra: true } },
    ]).success,
    false,
  );
});

test('public event projection hides whisper text and its recipient', () => {
  const whisper = {
    version: 1,
    episodeId: 'episode-1',
    eventId: 'event-whisper',
    sequence: 1,
    occurredAt: timestamp,
    type: 'action.applied',
    payload: {
      agentId: 'agent-1',
      action: {
        type: 'WHISPER',
        targetAgentId: 'agent-2',
        text: 'Keep this secret',
      },
    },
  };

  const publicEvent = toPublicWorldEvent(whisper);
  assert.equal(PublicWorldEventSchema.safeParse(publicEvent).success, true);
  assert.equal(publicEvent.type, 'agent.action_hidden');
  assert.equal(JSON.stringify(publicEvent).includes('Keep this secret'), false);
  assert.equal(JSON.stringify(publicEvent).includes('agent-2'), false);
});
