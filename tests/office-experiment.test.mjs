import assert from 'node:assert/strict';
import test from 'node:test';
import { runOfficeExperiment } from '../apps/simulation/src/index.ts';
import { toPublicSnapshot } from '../packages/contracts/src/index.ts';
import { officeScenario } from '../packages/scenarios/src/index.ts';

test('fixed-seed office narrative run is coherent, metered, and replayable', async () => {
  const first = await runOfficeExperiment(42);
  const second = await runOfficeExperiment(42);

  assert.equal(first.replay.events.length, 60);
  assert.deepEqual(first.replay.events, second.replay.events);
  assert.deepEqual(first.report, second.report);
  assert.equal(first.report.narrativeEvents.directorBeats, 4);
  assert.equal(first.report.narrativeEvents.audienceInterventions, 1);
  assert.equal(first.report.narrativeEvents.audienceInterventionMinute, 30);
  assert.equal(first.report.tokenUsage.provider, 'deterministic-fake');
  assert.equal(first.report.tokenUsage.requests, 60);
  assert.ok(first.report.tokenUsage.inputTokens > 0);
  assert.ok(first.report.tokenUsage.outputTokens > 0);
  assert.equal(first.report.coherence.score, 1);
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
