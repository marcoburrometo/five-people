import assert from 'node:assert/strict';
import test from 'node:test';
import { measureActivity } from '../apps/simulation/src/activity.ts';
import { runOfficeExperiment } from '../apps/simulation/src/index.ts';
import { toPublicSnapshot } from '../packages/contracts/src/index.ts';
import {
  createOfficeWorld,
  officeScenario,
} from '../packages/scenarios/src/index.ts';
import { createSeededRandom } from '../packages/world-engine/src/index.ts';

test('new office backstories are sparse, varied and reproducible, never assigned to the whole cast', () => {
  const time = '2026-01-01T00:00:00.000Z';
  const episodes = Array.from({ length: 300 }, (_, index) =>
    createOfficeWorld(`backstory-${index}`, time),
  );
  const stories = episodes.flatMap((world) =>
    world.agents.flatMap((agent) => agent.private.backgroundInfluence ?? []),
  );
  const counts = episodes.map(
    (world) =>
      world.agents.filter((agent) => agent.private.backgroundInfluence).length,
  );
  assert.ok(counts.every((count) => count <= 2));
  assert.deepEqual(new Set(counts), new Set([0, 1, 2]));
  assert.ok(new Set(stories.map(({ id }) => id)).size >= 12);
  assert.ok(new Set(stories.map(({ tendency }) => tendency)).size >= 6);
  assert.equal(
    new Set(
      episodes.flatMap((world) =>
        world.agents
          .filter((agent) => agent.private.backgroundInfluence)
          .map(({ id }) => id),
      ),
    ).size,
    5,
  );
  for (const world of episodes) {
    const assigned = world.agents.flatMap(
      (agent) => agent.private.backgroundInfluence ?? [],
    );
    assert.equal(new Set(assigned.map(({ id }) => id)).size, assigned.length);
    for (const story of assigned) {
      assert.ok(!JSON.stringify(toPublicSnapshot(world)).includes(story.past));
    }
  }
  assert.deepEqual(createOfficeWorld('backstory-42', time), episodes[42]);
  assert.deepEqual(
    createOfficeWorld('injected', time, { random: createSeededRandom(17) }),
    createOfficeWorld('injected', time, { random: createSeededRandom(17) }),
  );
  for (const [roll, count] of [
    [0, 0],
    [0.25, 1],
    [0.8, 2],
    [0.999, 2],
  ]) {
    const world = createOfficeWorld('boundary', time, {
      random: { next: () => roll },
    });
    assert.equal(
      world.agents.filter((agent) => agent.private.backgroundInfluence).length,
      count,
    );
  }
  for (const roll of [-0.1, 1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () =>
        createOfficeWorld('invalid', time, { random: { next: () => roll } }),
      /randomness must be in \[0, 1\)/,
    );
  }
});

test('fixed-seed office narrative run is coherent, metered, and replayable', async () => {
  const first = await runOfficeExperiment(42);
  const second = await runOfficeExperiment(42);

  assert.equal(
    first.replay.events.filter((event) => event.type === 'action.applied')
      .length,
    60,
  );
  assert.equal(first.replay.events.length, 64);
  assert.deepEqual(first.replay.events, second.replay.events);
  assert.deepEqual(first.report, second.report);
  assert.equal(first.report.narrativeEvents.directorBeats, 4);
  assert.equal(first.report.narrativeEvents.audienceInterventions, 1);
  assert.equal(first.report.narrativeEvents.audienceInterventionMinute, 30);
  assert.equal(first.report.tokenUsage.provider, 'deterministic-fake');
  assert.equal(first.report.tokenUsage.requests, 60);
  assert.equal(first.report.evaluation.activity.actionCounts.SPEAK, 48);
  assert.equal(first.report.evaluation.activity.actionCounts.WAIT, 12);
  assert.equal(first.report.evaluation.activity.movementActions, 0);
  assert.ok(first.report.tokenUsage.inputTokens > 0);
  assert.ok(first.report.tokenUsage.outputTokens > 0);
  assert.equal(first.report.coherence.score, 1);
  assert.equal(first.report.evaluation.multiObjectCompletion.requested, 2);
  assert.equal(first.report.evaluation.multiObjectCompletion.committed, 2);
  assert.ok(first.report.evaluation.groundedEffects.claims > 0);
  assert.equal(
    first.report.evaluation.groundedEffects.supportedClaims,
    first.report.evaluation.groundedEffects.claims,
  );
  assert.ok(first.report.evaluation.diversity.distinctActionPatterns > 1);
  assert.equal(
    first.report.evaluation.replayIntegrity.replayMatchesFinalState,
    true,
  );
  assert.deepEqual(first.replayedWorld, first.finalWorld);
  assert.equal(first.report.cast.length, 5);
  assert.ok(first.report.cast.every((character) => character.age >= 18));
  assert.equal(
    new Set(officeScenario.cast.map(({ goal }) => goal)).size,
    officeScenario.cast.length,
  );
  assert.equal(officeScenario.conflicts.length, 3);
  assert.doesNotMatch(
    JSON.stringify(toPublicSnapshot(first.replay.initialWorld)),
    /deadline forward|account that made the override|uncredited accessibility fix|drafted a resignation|vendor invoice/,
  );
});

test('activity metrics count recorded actions, displacement and decision gaps', () => {
  const initial = createOfficeWorld('activity', '2026-01-01T00:00:00.000Z');
  const agentId = initial.agents[0].id;
  const start = initial.agents[0].position;
  const event = (minute, action) => ({
    type: 'action.applied',
    occurredAt: `2026-01-01T00:0${minute}:00.000Z`,
    payload: { agentId, action },
  });
  const result = measureActivity(initial, [
    event(1, { type: 'MOVE_TO', position: { x: start.x + 2, y: start.y } }),
    event(2, { type: 'SPEAK', text: 'Hello' }),
    event(4, { type: 'MOVE_TO', position: { x: start.x + 2, y: start.y } }),
    event(5, {
      type: 'INTERACT',
      targetAgentId: initial.agents[1].id,
      interaction: 'wave',
    }),
  ]);
  assert.deepEqual(result.actionCounts, { MOVE_TO: 2, SPEAK: 1, INTERACT: 1 });
  assert.equal(result.movementActions, 2);
  assert.equal(result.stationaryMoves, 1);
  assert.equal(result.movementDisplacement, 2);
  assert.equal(result.byAgent[agentId].meanIntervalMs, 80_000);
  assert.equal(result.byAgent[initial.agents[1].id].meanIntervalMs, null);
  const sitResult = measureActivity(initial, [
    {
      type: 'world.object_added',
      payload: { object: { id: 'seat', position: { x: 4, y: 4 } } },
    },
    event(1, { type: 'SIT', objectId: 'seat' }),
    event(2, { type: 'MOVE_TO', position: { x: 5, y: 4 } }),
  ]);
  assert.equal(sitResult.movementDisplacement, 1);
});
