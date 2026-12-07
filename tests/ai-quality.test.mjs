import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateOfficeReproducibility,
  runOfficeExperiment,
} from '../apps/simulation/src/index.ts';
import { buildAgentContext } from '../packages/agent-engine/src/index.ts';
import { createOpenAICompatibleProvider } from '../packages/ai-provider/src/index.ts';
import { createOfficeWorld } from '../packages/scenarios/src/index.ts';

function makeContext() {
  return buildAgentContext(
    createOfficeWorld('ai-quality-test', '2026-04-06T09:00:00.000Z'),
    'mara-chen',
  );
}

test('action prompt grounds physical claims and describes affordance use', async () => {
  const context = makeContext();
  context.objectAffordances = [
    {
      objectId: 'desk-mara',
      actions: ['USE_OBJECT'],
      effect: 'focus',
      requiresPower: false,
      inRange: true,
    },
  ];
  let requestBody;
  const provider = createOpenAICompatibleProvider({
    endpoint: 'https://provider.invalid/v1/chat/completions',
    apiKey: 'offline-test-key',
    model: 'offline-test-model',
    fetch: async (_url, init) => {
      requestBody = JSON.parse(init.body);
      return new Response(
        JSON.stringify({
          choices: [
            { message: { content: '{"action":{"type":"WAIT","seconds":20}}' } },
          ],
          usage: { prompt_tokens: 11, completion_tokens: 4 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    },
  });
  await provider.decide(context, {
    signal: new AbortController().signal,
    maxOutputTokens: 100,
  });
  const prompt = requestBody.messages[0].content;

  assert.match(prompt, /Public speech is a character's claim/);
  assert.match(prompt, /do not claim that anyone repaired or extinguished/);
  assert.match(
    prompt,
    /Object presence confirms it exists, not that it just appeared/,
  );
  assert.match(prompt, /observed committed add-object event/);
  assert.match(prompt, /When objectAffordances are present/);
  assert.match(
    prompt,
    /requiresPower is true while the room lighting is in outage/,
  );
  assert.match(prompt, /sceneSignal.*optional new usable object/);
  assert.match(
    prompt,
    /speech cannot change those authoritative world effects/,
  );
  assert.match(prompt, /private goals and personality/);
  assert.match(prompt, /do not repeat the same wording/);
  assert.match(prompt, /premise and goals are context, not a script/);
  assert.match(
    prompt,
    /light nonsexual affection without waiting for an audience prompt/,
  );
  assert.match(prompt, /brief, harmless tangents/);
  assert.match(prompt, /Build on what someone nearby just said/);
  assert.match(prompt, /connected to the established scene/);
  assert.match(
    prompt,
    /unrelated technical topics, business jargon or invented products/,
  );
  assert.match(prompt, /sound spontaneous, not like a polished summary/);
  assert.match(prompt, /short, direct reactions and concrete details/);
  assert.match(prompt, /never infer it automatically from mood/);
  assert.match(prompt, /recognizable voice/);
  assert.match(prompt, /unresolved questions/);
  assert.match(prompt, /sourceEventId beginning active-suggestion-/);
  assert.match(prompt, /offscreen call or message/);
  assert.match(
    prompt,
    /major and unexpected, let it noticeably interrupt attention/,
  );
  assert.match(prompt, /not a committed external event or physical effect/);
});

test('offline experiment evaluates runtime effects, diversity, cost and replay', async () => {
  const { replay, report, finalWorld, replayedWorld } =
    await runOfficeExperiment(42);

  assert.deepEqual(replayedWorld, finalWorld);
  assert.equal(
    report.tokenUsage.requests,
    replay.events.filter((event) => event.type === 'action.applied').length,
  );
  assert.equal(
    report.evaluation.multiObjectCompletion.requested,
    report.evaluation.multiObjectCompletion.committed,
  );
  assert.ok(report.evaluation.multiObjectCompletion.completionRate > 0);
  assert.equal(
    report.evaluation.groundedEffects.claims,
    report.evaluation.groundedEffects.supportedClaims +
      report.evaluation.groundedEffects.unsupportedClaims,
  );
  assert.ok(report.evaluation.diversity.distinctActionPatterns > 1);
  assert.ok(report.evaluation.diversity.distinctDialogueLines > 0);
  assert.ok(report.tokenUsage.estimatedCost > 0);
  assert.equal(report.evaluation.replayIntegrity.replayMatchesFinalState, true);
  const reproducibility = await evaluateOfficeReproducibility(42);
  assert.equal(reproducibility.runs, 2);
  assert.equal(reproducibility.identicalReplays, true);
  assert.equal(reproducibility.identicalReports, true);
});
