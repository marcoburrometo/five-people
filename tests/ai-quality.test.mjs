import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateOfficeReproducibility,
  runOfficeExperiment,
} from '../apps/simulation/src/index.ts';
import { buildAgentContext } from '../packages/agent-engine/src/index.ts';
import {
  createOpenAICompatibleProvider,
  createQuietSkipProvider,
} from '../packages/ai-provider/src/index.ts';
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
  assert.match(prompt, /brief tangents only when they add tension/);
  assert.match(prompt, /Make the story gripping/);
  assert.match(prompt, /hook that invites a reply/);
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

test('quiet skip provider avoids model calls only when nothing needs a reaction', async () => {
  let calls = 0;
  const inner = {
    async decide() {
      calls += 1;
      return {
        output: { action: { type: 'WAIT', seconds: 5 } },
        usage: { inputTokens: 1, outputTokens: 1 },
      };
    },
  };
  const provider = createQuietSkipProvider(inner);
  const options = { signal: new AbortController().signal, maxOutputTokens: 10 };
  const quiet = makeContext();
  quiet.agents = [];
  const skipped = await provider.decide(quiet, options);
  assert.equal(calls, 0);
  assert.deepEqual(skipped.usage, { inputTokens: 0, outputTokens: 0 });
  assert.deepEqual(skipped.output, { action: { type: 'WAIT', seconds: 60 } });

  const social = structuredClone(quiet);
  social.self.private.memories = [
    {
      recordedAt: '2026-04-06T09:00:00.000Z',
      content: 'Someone said hi',
      provenance: 'reported-speech',
    },
  ];
  await provider.decide(social, options);
  const company = structuredClone(quiet);
  company.agents = [
    { id: 'x', name: 'X', position: { x: 0, y: 0 }, status: 'idle' },
  ];
  await provider.decide(company, options);
  assert.equal(calls, 2);
});
