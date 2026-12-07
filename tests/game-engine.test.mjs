import assert from 'node:assert/strict';
import test from 'node:test';
import {
  findPresentationPath,
  getCharacterMood,
  getResponsiveCameraZoom,
  getSceneCameraZoom,
  movementStepDuration,
  speechPanelDuration,
  validatePublicReplay,
} from '../packages/game-engine/src/index.ts';

const timestamp = '2026-01-01T00:00:00.000Z';

test('movement is visible while long paths have bounded playback time', () => {
  assert.equal(movementStepDuration(0), 0);
  assert.equal(movementStepDuration(5), 200);
  assert.equal(movementStepDuration(40) * 40, 4000);
});

test('speech panels stay readable with a bounded duration for longer lines', () => {
  assert.equal(speechPanelDuration(0), 2800);
  assert.equal(speechPanelDuration(20), 2800);
  assert.equal(speechPanelDuration(100), 4500);
  assert.equal(speechPanelDuration(500), 10000);
});

test('rendered moods use the same public condition thresholds as character details', () => {
  const mood = (valence, arousal) =>
    getCharacterMood({ mood: { valence, arousal } });
  assert.equal(mood(20, 50), 'positive');
  assert.equal(mood(20, 44), 'positive');
  assert.equal(mood(15, 30), 'hopeful');
  assert.equal(mood(65, 65), 'joyful');
  assert.equal(mood(45, 65), 'excited');
  assert.equal(mood(-45, 65), 'anxious');
  assert.equal(mood(-65, 20), 'sad');
  assert.equal(mood(-65, 65), 'distressed');
  assert.equal(mood(-20, 40), 'tense');
  assert.equal(mood(-20, 39), 'low');
  assert.equal(mood(0, 45), 'alert');
  assert.equal(mood(0, 44), 'calm');
});

function makeSnapshot() {
  return {
    version: 1,
    episodeId: 'episode-1',
    sequence: 0,
    capturedAt: timestamp,
    map: { id: 'office', width: 5, height: 4 },
    agents: Array.from({ length: 5 }, (_, index) => ({
      id: `agent-${index + 1}`,
      name: `Agent ${index + 1}`,
      position: { x: index, y: 3 },
      status: 'idle',
    })),
    objects: [{ id: 'desk-1', kind: 'desk', position: { x: 2, y: 2 } }],
  };
}

function makeEvent(sequence, type, payload) {
  return {
    version: 1,
    episodeId: 'episode-1',
    eventId: `event-${sequence}`,
    sequence,
    occurredAt: timestamp,
    type,
    payload,
  };
}

test('presentation paths avoid furniture and occupied tiles deterministically', () => {
  const path = findPresentationPath(
    { id: 'office', width: 5, height: 4 },
    { x: 0, y: 1 },
    { x: 4, y: 1 },
    [
      { x: 2, y: 1 },
      { x: 1, y: 1 },
    ],
  );

  assert.deepEqual(path, [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 2, y: 0 },
    { x: 3, y: 0 },
    { x: 4, y: 0 },
    { x: 4, y: 1 },
  ]);
  assert.deepEqual(
    findPresentationPath(
      { id: 'hall', width: 3, height: 1 },
      { x: 0, y: 0 },
      { x: 2, y: 0 },
      [{ x: 1, y: 0 }],
    ),
    [],
  );
});

test('responsive camera fits large rooms and scales down for narrow viewports', () => {
  assert.equal(getResponsiveCameraZoom(1920, 1080, 18, 10), 3);
  assert.ok(getResponsiveCameraZoom(240, 640, 18, 10) < 1);
  assert.throws(() => getResponsiveCameraZoom(0, 640, 18, 10), RangeError);
});

test('scene camera leaves room around edge characters and labels', () => {
  for (const [width, height] of [
    [1200, 650],
    [320, 400],
  ]) {
    const zoom = getSceneCameraZoom(width, height, 18, 10);
    assert.ok(width / zoom >= 18 * 32 + 40);
    assert.ok(height / zoom >= 10 * 32 + 96);
  }
});

test('scene camera fills the available stage without integer zoom gaps', () => {
  const zoom = getSceneCameraZoom(960, 650, 18, 10);
  assert.ok(zoom > 1.5, `room should fill the stage, got zoom ${zoom}`);
  assert.ok(18 * 32 * zoom <= 960 - 40 * zoom);
  assert.ok(10 * 32 * zoom <= 650 - 96 * zoom);
  assert.equal(getSceneCameraZoom(10000, 10000, 18, 10), 4);
  assert.throws(() => getSceneCameraZoom(0, 650, 18, 10), RangeError);
});

test('public replay validates contiguous movement, dialogue, and hidden events', () => {
  const snapshot = makeSnapshot();
  const replay = validatePublicReplay(snapshot, [
    makeEvent(1, 'action.applied', {
      agentId: 'agent-1',
      action: { type: 'MOVE_TO', position: { x: 1, y: 1 } },
    }),
    makeEvent(2, 'action.applied', {
      agentId: 'agent-2',
      action: { type: 'SPEAK', text: 'The meeting starts now.' },
    }),
    makeEvent(3, 'agent.action_hidden', {}),
  ]);

  assert.equal(replay.length, 3);
  assert.equal(replay[0]?.payload.action.type, 'MOVE_TO');
  assert.equal(replay[1]?.payload.action.type, 'SPEAK');
  assert.equal(replay[2]?.type, 'agent.action_hidden');
  assert.throws(
    () =>
      validatePublicReplay(snapshot, [
        makeEvent(2, 'action.applied', {
          agentId: 'agent-1',
          action: { type: 'WAIT', seconds: 2 },
        }),
      ]),
    /event sequence/,
  );
  assert.throws(() =>
    validatePublicReplay(
      {
        ...snapshot,
        agents: snapshot.agents.map((agent, index) =>
          index === 0 ? { ...agent, private: { secrets: ['hidden'] } } : agent,
        ),
      },
      [],
    ),
  );
});
