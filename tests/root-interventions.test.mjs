import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';
import {
  diagnosticIssues,
  diagnosticOutputShape,
  diagnosticSerializedOutputShape,
} from '../apps/api/src/diagnostic-output.ts';
import { createLiveDiagnostics } from '../apps/api/src/diagnostics.ts';
import { parseDirectInteraction } from '../apps/api/src/direct-interaction.ts';
import {
  createDirector,
  createFakeDirector,
} from '../apps/api/src/director.ts';
import { createLiveProvider } from '../apps/api/src/provider.ts';
import { LiveRoom } from '../apps/api/src/room.ts';
import {
  assertLocalRootEnvironment,
  createRootApi as createRootApiWithModeration,
  localEmulatorHost,
} from '../apps/api/src/root-api.ts';
import { createRootDiagnostics } from '../apps/api/src/root-diagnostics.ts';
import {
  createFakeSuggestionAssessor,
  createSuggestionAssessor,
} from '../apps/api/src/suggestion-assessment.ts';
import {
  hasAmbiguousAnimalRemoval,
  preflightSuggestionPlan,
} from '../apps/api/src/suggestion-execution.ts';
import {
  createFakeSuggestionPlanner,
  createSuggestionPlanner,
} from '../apps/api/src/suggestion-plan.ts';
import {
  buildAgentContext,
  DailyBudget,
} from '../packages/agent-engine/src/index.ts';
import { createFakeProvider } from '../packages/ai-provider/src/index.ts';
import {
  PublicSuggestionQueueSchema,
  RootDiagnosticsSchema,
  toPublicSnapshot,
  toPublicWorldEvent,
} from '../packages/contracts/src/index.ts';
import {
  EpisodeRestartConflictError,
  InterventionQueueError,
} from '../packages/database/src/index.ts';
import { createOfficeWorld } from '../packages/scenarios/src/index.ts';
import {
  applyRootIntervention,
  reduceWorld,
  replayWorldEvents,
} from '../packages/world-engine/src/index.ts';

const settings = {
  projectId: 'demo-five-people-live',
  authHost: '127.0.0.1:9199',
  firestoreHost: '127.0.0.1:8180',
  bindHost: '127.0.0.1',
  nodeEnv: 'test',
};
const request = {
  idempotencyKey: 'ad3276d2-8e27-47e0-8d3c-6e15de6c1f19',
  text: 'A new colleague arrives.',
};
const createRootApi = (auth, queue, environment, diagnostics, restart) =>
  createRootApiWithModeration(
    auth,
    queue,
    environment,
    diagnostics,
    restart,
    async () => true,
  );

async function waitForSuggestionPlanning(repository, episodeId) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const job = await repository.nextDirectorJob(episodeId);
    if (!job || job.phase === 'plan') return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('Suggestion planning did not finish');
}

test('direct gesture recognition requires unambiguous actors and the entire request', () => {
  const snapshot = toPublicSnapshot(
    createOfficeWorld('direct-gesture', '2035-05-01T00:00:00.000Z'),
  );
  assert.deepEqual(
    parseDirectInteraction('Mara Chen kisses Jules Bennett.', snapshot),
    {
      agentName: 'Mara Chen',
      targetName: 'Jules Bennett',
      interaction: 'kiss',
    },
  );
  assert.deepEqual(parseDirectInteraction('Jules hugs Mara', snapshot), {
    agentName: 'Jules Bennett',
    targetName: 'Mara Chen',
    interaction: 'hug',
  });
  for (const text of [
    'Mara kisses Jules and Inez hugs Noah',
    'Mara does not kiss Jules',
    'Imagine Mara kisses Jules',
    'Mara kisses Mara',
  ])
    assert.equal(parseDirectInteraction(text, snapshot), undefined);
  snapshot.agents[1].name = 'Mara Ortega';
  assert.equal(
    parseDirectInteraction('Mara kisses Jules', snapshot),
    undefined,
  );
});

test('model plans require a complete, schema-valid and independently assessed proposal', async () => {
  const snapshot = toPublicSnapshot(
    createOfficeWorld('plan-provider', '2035-05-01T00:00:00.000Z'),
  );
  const calls = [];
  const outputs = [
    {
      outcome: 'plan',
      steps: [
        {
          type: 'action',
          command: {
            agentId: 'mara-chen',
            action: {
              type: 'INTERACT',
              targetAgentId: 'jules-bennett',
              interaction: 'kiss',
            },
          },
        },
      ],
    },
    { related: false },
  ];
  const planner = createSuggestionPlanner({
    clock: { now: () => new Date('2035-05-01T00:00:00.000Z') },
    budget: new DailyBudget({
      dailyLimit: 1,
      inputCostPerToken: 0,
      outputCostPerToken: 0,
      maxInputTokens: 10000,
      maxOutputTokens: 1000,
    }),
    timeoutMs: 2000,
    async request(messages) {
      calls.push(messages);
      return {
        output: outputs.shift(),
        usage: { inputTokens: 10, outputTokens: 10 },
      };
    },
  });
  const result = await planner(
    {
      sequence: 1,
      source: 'root',
      text: 'Mara kisses Jules and a dog appears',
    },
    snapshot,
  );
  assert.deepEqual(result, { outcome: 'error', reason: 'unrelated' });
  assert.equal(calls.length, 2);
  const context = JSON.parse(calls[0][1].content);
  assert.ok(context.agents.every((agent) => !('private' in agent)));
  assert.doesNotMatch(JSON.stringify(context), /memories|secrets|credentials/);
});

test('plan prompts permit creative additions without relaxing completion', async () => {
  const now = new Date('2035-05-01T00:00:00.000Z');
  const world = createOfficeWorld('creative-plan', now.toISOString());
  const snapshot = toPublicSnapshot(world);
  const job = { sequence: 1, source: 'root', text: 'It rains' };
  const steps = [
    { type: 'scene', changes: [{ type: 'weather', weather: 'rain' }] },
    { type: 'scene', changes: [{ type: 'lighting', lighting: 'outage' }] },
  ];
  const prompts = [];
  const options = {
    clock: { now: () => now },
    budget: new DailyBudget({
      dailyLimit: 1,
      inputCostPerToken: 0,
      outputCostPerToken: 0,
      maxInputTokens: 16000,
      maxOutputTokens: 1024,
    }),
    timeoutMs: 2000,
    async request(messages) {
      prompts.push(messages[0].content);
      return {
        output:
          prompts.length === 1 ? { outcome: 'plan', steps } : { related: true },
        usage: { inputTokens: 10, outputTokens: 10 },
      };
    },
  };
  const plan = await createSuggestionPlanner(options)(job, snapshot);
  assert.deepEqual(plan, { outcome: 'plan', steps });
  const checked = preflightSuggestionPlan(world, steps, now);
  assert.equal(checked.ok, true);
  const assessment = await createSuggestionAssessor(options)(job, snapshot, {
    type: 'plan',
    steps,
    events: checked.events.map(toPublicWorldEvent),
    previousEvents: [],
    finalSnapshot: toPublicSnapshot(checked.state),
  });
  assert.equal(assessment, 'related');
  assert.equal(prompts.length, 3);
  for (const prompt of prompts) {
    assert.match(prompt, /playful, scene-appropriate/);
    assert.match(prompt, /contradict or undo requested consequences/);
    assert.match(
      prompt,
      /ALL requested consequences|ALL clauses|every requested consequence/,
    );
  }
  for (const prompt of prompts.slice(1)) {
    assert.match(
      prompt,
      /do not reject a complete plan merely because it includes them/,
    );
    assert.match(prompt, /without repeating previously committed consequences/);
  }
  assert.deepEqual(replayWorldEvents(world, checked.events), checked.state);
});

test('both plan assessments still honor rejection of incomplete or contradictory proposals', async () => {
  const now = new Date('2035-05-01T00:00:00.000Z');
  const world = createOfficeWorld('creative-rejection', now.toISOString());
  const snapshot = toPublicSnapshot(world);
  const job = { sequence: 1, source: 'root', text: 'It rains' };
  for (const steps of [
    [{ type: 'scene', changes: [{ type: 'lighting', lighting: 'outage' }] }],
    [
      { type: 'scene', changes: [{ type: 'weather', weather: 'rain' }] },
      { type: 'scene', changes: [{ type: 'weather', weather: 'clear' }] },
    ],
  ]) {
    let calls = 0;
    const options = {
      clock: { now: () => now },
      budget: new DailyBudget({
        dailyLimit: 1,
        inputCostPerToken: 0,
        outputCostPerToken: 0,
        maxInputTokens: 16000,
        maxOutputTokens: 1024,
      }),
      timeoutMs: 2000,
      async request() {
        calls++;
        return {
          output: calls === 1 ? { outcome: 'plan', steps } : { related: false },
          usage: { inputTokens: 10, outputTokens: 10 },
        };
      },
    };
    assert.deepEqual(await createSuggestionPlanner(options)(job, snapshot), {
      outcome: 'error',
      reason: 'unrelated',
    });
    const checked = preflightSuggestionPlan(world, steps, now);
    assert.equal(checked.ok, true);
    assert.equal(
      await createSuggestionAssessor(options)(job, snapshot, {
        type: 'plan',
        steps,
        events: checked.events.map(toPublicWorldEvent),
        previousEvents: [],
        finalSnapshot: toPublicSnapshot(checked.state),
      }),
      'unrelated',
    );
  }
});

test('model planner supports a generic animal without exposing its species in the plan', async () => {
  const snapshot = toPublicSnapshot(
    createOfficeWorld('animal-provider', '2035-05-01T00:00:00.000Z'),
  );
  const calls = [];
  const outputs = [
    {
      outcome: 'plan',
      steps: [
        {
          type: 'scene',
          changes: [
            {
              type: 'add-object',
              object: {
                id: 'animal-1',
                kind: 'animal',
                position: { x: 0, y: 0 },
              },
            },
          ],
        },
      ],
    },
    { related: true },
  ];
  const planner = createSuggestionPlanner({
    clock: { now: () => new Date('2035-05-01T00:00:00.000Z') },
    budget: new DailyBudget({
      dailyLimit: 1,
      inputCostPerToken: 0,
      outputCostPerToken: 0,
      maxInputTokens: 16000,
      maxOutputTokens: 1024,
    }),
    timeoutMs: 2000,
    async request(messages) {
      calls.push(messages);
      return {
        output: outputs.shift(),
        usage: { inputTokens: 10, outputTokens: 10 },
      };
    },
  });
  const result = await planner(
    { sequence: 1, source: 'root', text: 'A giraffe appears.' },
    snapshot,
  );
  assert.equal(result.outcome, 'plan');
  assert.equal(result.steps[0].changes[0].object.kind, 'animal');
  assert.doesNotMatch(JSON.stringify(result), /giraffe/);
  assert.match(calls[0][0].content, /generic animal kind/);
  assert.match(calls[1][0].content, /generic animal may represent/);
});

test('model planner retries invalid structured output with the authoritative schema', async () => {
  const snapshot = toPublicSnapshot(
    createOfficeWorld('plan-retry', '2035-05-01T00:00:00.000Z'),
  );
  const calls = [];
  const diagnostics = [];
  const outputs = [
    {
      outcome: 'plan',
      steps: [{ type: 'scene', changes: [{ type: 'weather' }] }],
    },
    {
      outcome: 'plan',
      steps: [
        { type: 'scene', changes: [{ type: 'weather', weather: 'rain' }] },
      ],
    },
    { related: 'yes' },
    { related: true },
  ];
  const planner = createSuggestionPlanner({
    clock: { now: () => new Date('2035-05-01T00:00:00.000Z') },
    budget: new DailyBudget({
      dailyLimit: 1,
      inputCostPerToken: 0,
      outputCostPerToken: 0,
      maxInputTokens: 16000,
      maxOutputTokens: 1024,
    }),
    timeoutMs: 2000,
    async request(messages) {
      calls.push(messages);
      return {
        output: outputs.shift(),
        usage: { inputTokens: 10, outputTokens: 10 },
      };
    },
  });
  const result = await planner(
    { sequence: 1, source: 'root', text: 'It rains' },
    snapshot,
    undefined,
    undefined,
    (diagnostic) => diagnostics.push(diagnostic),
    true,
  );
  assert.equal(result.outcome, 'plan');
  assert.equal(calls.length, 4);
  assert.match(calls[0][0].content, /"additionalProperties":false/);
  assert.match(calls[0][0].content, /"weather"/);
  assert.match(calls[1][0].content, /previous response was invalid/);
  assert.match(calls[3][0].content, /previous response was invalid/);
  assert.match(JSON.parse(calls[0][1].content).feedback, /failed world-rule/);
  assert.equal(diagnostics.length, 2);
  assert.match(diagnostics[0].detail, /proposal attempt 1/);
  assert.match(diagnostics[0].outputShape, /"weather"/);
  assert.match(diagnostics[1].detail, /assessment attempt 1/);
});

test('model planner retains only an allowed unsupported category', async () => {
  const snapshot = toPublicSnapshot(
    createOfficeWorld('unsupported-reason', '2035-05-01T00:00:00.000Z'),
  );
  const planner = createSuggestionPlanner({
    clock: { now: () => new Date('2035-05-01T00:00:00.000Z') },
    budget: new DailyBudget({
      dailyLimit: 1,
      inputCostPerToken: 0,
      outputCostPerToken: 0,
      maxInputTokens: 16000,
      maxOutputTokens: 1024,
    }),
    timeoutMs: 2000,
    async request() {
      return {
        output: { outcome: 'unsupported', reason: 'unsupported-consequence' },
        usage: { inputTokens: 10, outputTokens: 10 },
      };
    },
  });
  assert.deepEqual(
    await planner(
      { sequence: 1, source: 'root', text: 'A story cue' },
      snapshot,
    ),
    { outcome: 'unsupported', reason: 'unsupported-consequence' },
  );
});

test('unsupported reason text outside the allowlist is rejected and redacted', async () => {
  const secret = 'private-model-output-123';
  const diagnostics = [];
  const planner = createSuggestionPlanner({
    clock: { now: () => new Date('2035-05-01T00:00:00.000Z') },
    budget: new DailyBudget({
      dailyLimit: 1,
      inputCostPerToken: 0,
      outputCostPerToken: 0,
      maxInputTokens: 16000,
      maxOutputTokens: 1024,
    }),
    timeoutMs: 2000,
    async request() {
      return {
        output: { outcome: 'unsupported', reason: secret },
        usage: { inputTokens: 10, outputTokens: 10 },
      };
    },
  });
  const result = await planner(
    { sequence: 1, source: 'root', text: 'A story cue' },
    toPublicSnapshot(
      createOfficeWorld('reason-test', '2035-05-01T00:00:00.000Z'),
    ),
    undefined,
    undefined,
    (diagnostic) => diagnostics.push(diagnostic),
  );
  assert.equal(result.reason, 'invalid-output');
  assert.equal(diagnostics.length, 2);
  assert.equal(JSON.stringify(diagnostics).includes(secret), false);
});

test('diagnostic output preserves structure without revealing private values or unknown keys', () => {
  const secret = 'private-secret-or-token-123456789';
  const output = {
    outcome: 'plan',
    steps: [
      {
        type: 'action',
        command: { agentId: secret, action: { type: 'SPEAK', text: secret } },
      },
    ],
    [secret]: secret,
  };
  const shape = diagnosticOutputShape(output);
  assert.match(shape, /"SPEAK"/);
  assert.ok(shape.includes('"[unrecognized fields]"'));
  assert.doesNotMatch(shape, new RegExp(secret));
  assert.doesNotMatch(
    diagnosticSerializedOutputShape(JSON.stringify(output)),
    new RegExp(secret),
  );
  assert.doesNotMatch(
    diagnosticSerializedOutputShape(secret),
    new RegExp(secret),
  );
  assert.doesNotMatch(
    diagnosticIssues([{ code: 'custom', path: [secret], message: secret }]),
    new RegExp(secret),
  );
  const oversized = diagnosticOutputShape({
    steps: Array.from({ length: 20 }, () => ({
      changes: Array.from({ length: 20 }, () => ({ text: secret })),
    })),
  });
  assert.ok(oversized.length <= 1500);
  assert.doesNotMatch(oversized, new RegExp(secret));
});

test('model planner rejects repeatedly invalid output and identifies its stage', async () => {
  const snapshot = toPublicSnapshot(
    createOfficeWorld('plan-invalid', '2035-05-01T00:00:00.000Z'),
  );
  let calls = 0;
  const planner = createSuggestionPlanner({
    clock: { now: () => new Date('2035-05-01T00:00:00.000Z') },
    budget: new DailyBudget({
      dailyLimit: 1,
      inputCostPerToken: 0,
      outputCostPerToken: 0,
      maxInputTokens: 16000,
      maxOutputTokens: 1024,
    }),
    timeoutMs: 2000,
    async request() {
      calls++;
      return {
        output: { outcome: 'plan', steps: [] },
        usage: { inputTokens: 10, outputTokens: 10 },
      };
    },
  });
  assert.deepEqual(
    await planner({ sequence: 1, source: 'root', text: 'It rains' }, snapshot),
    { outcome: 'error', reason: 'invalid-output', stage: 'proposal' },
  );
  assert.equal(calls, 2);
});

test('model planner does not retry past its daily budget', async () => {
  const snapshot = toPublicSnapshot(
    createOfficeWorld('plan-budget', '2035-05-01T00:00:00.000Z'),
  );
  let calls = 0;
  const planner = createSuggestionPlanner({
    clock: { now: () => new Date('2035-05-01T00:00:00.000Z') },
    budget: new DailyBudget({
      dailyLimit: 3,
      inputCostPerToken: 1,
      outputCostPerToken: 1,
      maxInputTokens: 1,
      maxOutputTokens: 1,
    }),
    timeoutMs: 2000,
    async request() {
      calls++;
      return {
        output: { outcome: 'plan', steps: [] },
        usage: { inputTokens: 1, outputTokens: 1 },
      };
    },
  });
  assert.deepEqual(
    await planner({ sequence: 1, source: 'root', text: 'It rains' }, snapshot),
    { outcome: 'error', reason: 'budget', stage: 'proposal' },
  );
  assert.equal(calls, 1);
});

test('fake planning rejects scene keywords embedded in unsupported consequences', async () => {
  const snapshot = toPublicSnapshot(
    createOfficeWorld('fake-plan', '2035-05-01T00:00:00.000Z'),
  );
  const planner = createFakeSuggestionPlanner();
  assert.equal(
    (await planner({ sequence: 1, source: 'root', text: 'It rains' }, snapshot))
      .outcome,
    'plan',
  );
  for (const text of [
    'A fire starts while someone disappears',
    'A dog appears carrying a secret message',
    'The fire hurts everyone',
  ]) {
    assert.equal(
      (await planner({ sequence: 1, source: 'root', text }, snapshot)).outcome,
      'unsupported',
    );
  }
});

test("the suggestion there's a cow creates a replayable passive scene animal", async () => {
  const initial = createOfficeWorld(
    'cow-suggestion',
    '2035-05-01T00:00:00.000Z',
  );
  const snapshot = toPublicSnapshot(initial);
  const planner = createFakeSuggestionPlanner();
  const job = { sequence: 1, source: 'root', text: "there's a cow!" };
  const plan = await planner(job, snapshot);
  assert.equal(plan.outcome, 'plan');
  assert.equal(plan.steps[0].changes[0].object.kind, 'cow');
  const assessor = createFakeSuggestionAssessor();
  assert.equal(
    await assessor(job, snapshot, { type: 'plan', steps: plan.steps }),
    'related',
  );
  const result = preflightSuggestionPlan(
    initial,
    plan.steps,
    new Date(initial.updatedAt),
  );
  assert.equal(result.ok, true);
  assert.equal(toPublicSnapshot(result.state).objects.at(-1).kind, 'cow');
  assert.deepEqual(replayWorldEvents(initial, result.events), result.state);
  const cow = result.state.objects.at(-1);
  assert.equal(
    reduceWorld(
      result.state,
      {
        agentId: result.state.agents[0].id,
        action: { type: 'USE_OBJECT', objectId: cow.id },
      },
      new Date(initial.updatedAt),
    ).ok,
    false,
  );
  assert.equal(
    (
      await planner(
        { ...job, text: "there's a cow carrying a secret" },
        snapshot,
      )
    ).outcome,
    'unsupported',
  );
  assert.equal(
    (await planner({ ...job, text: "there isn't a cow" }, snapshot)).outcome,
    'unsupported',
  );
});

test('expanded animals and generic fallback are passive and replayable', async () => {
  const initial = createOfficeWorld(
    'animal-catalog',
    '2035-05-01T00:00:00.000Z',
  );
  const snapshot = toPublicSnapshot(initial);
  const planner = createFakeSuggestionPlanner();
  for (const [word, kind] of [
    ['horse', 'horse'],
    ['sheep', 'sheep'],
    ['pig', 'pig'],
    ['goat', 'goat'],
    ['chicken', 'chicken'],
    ['duck', 'duck'],
    ['turtle', 'turtle'],
    ['fox', 'fox'],
    ['elephant', 'elephant'],
    ['lion', 'lion'],
    ['tiger', 'tiger'],
    ['bear', 'bear'],
    ['monkey', 'monkey'],
    ['penguin', 'penguin'],
    ['deer', 'deer'],
    ['frog', 'frog'],
    ['giraffe', 'animal'],
  ]) {
    const result = await planner(
      { sequence: 1, source: 'root', text: `A ${word} arrives.` },
      snapshot,
    );
    assert.equal(result.outcome, 'plan', word);
    assert.equal(result.steps[0].changes[0].object.kind, kind, word);
    const applied = preflightSuggestionPlan(
      initial,
      result.steps,
      new Date(initial.updatedAt),
    );
    assert.equal(applied.ok, true, word);
    const animal = applied.state.objects.at(-1);
    assert.equal(animal.kind, kind, word);
    assert.deepEqual(replayWorldEvents(initial, applied.events), applied.state);
    assert.equal(
      reduceWorld(
        applied.state,
        {
          agentId: applied.state.agents[0].id,
          action: { type: 'USE_OBJECT', objectId: animal.id },
        },
        new Date(initial.updatedAt),
      ).ok,
      false,
      word,
    );
  }
  for (const text of [
    'A toaster arrives carrying a giraffe.',
    'A giraffe dances.',
    'A madeupthing arrives.',
  ]) {
    assert.equal(
      (await planner({ sequence: 1, source: 'root', text }, snapshot)).outcome,
      'unsupported',
    );
  }
});

test('generic animals cannot be removed as an identified species', async () => {
  const initial = createOfficeWorld(
    'animal-removal',
    '2035-05-01T00:00:00.000Z',
  );
  const snapshot = toPublicSnapshot(initial);
  snapshot.objects.push({
    id: 'generic-1',
    kind: 'animal',
    position: { x: 0, y: 0 },
  });
  const removal = [
    {
      type: 'scene',
      changes: [{ type: 'remove-object', objectId: 'generic-1' }],
    },
  ];
  assert.equal(
    hasAmbiguousAnimalRemoval(removal, snapshot, 'A giraffe leaves.'),
    true,
  );
  assert.equal(
    hasAmbiguousAnimalRemoval(removal, snapshot, 'An animal leaves.'),
    false,
  );
  assert.equal(
    (
      await createFakeSuggestionPlanner()(
        { sequence: 1, source: 'root', text: 'A giraffe leaves.' },
        snapshot,
      )
    ).outcome,
    'unsupported',
  );
});

for (const [text, kind] of [
  ["there's a cow!", 'cow'],
  ['A tiger arrives.', 'tiger'],
  ['A giraffe arrives.', 'animal'],
])
  test(
    `queued animal suggestion ${text} commits and completes`,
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
        { projectId: `demo-animal-${randomUUID()}` },
        `animal-${randomUUID()}`,
      );
      const repository = new FirestoreSimulationRepository(getFirestore(app), {
        enforceCurrentEpisode: true,
      });
      const clock = { now: () => new Date('2035-05-01T12:00:00.000Z') };
      const settings = createLiveProvider({ LIVE_AI_PROVIDER: 'fake' });
      const room = new LiveRoom(
        repository,
        clock,
        settings.provider,
        'animal-worker',
        {
          ...settings,
          rootInterventions: true,
        },
      );
      try {
        await repository.enqueueRootIntervention('root', {
          idempotencyKey: randomUUID(),
          text,
        });
        await room.tick();
        const episode = await room.currentEpisode();
        await waitForSuggestionPlanning(repository, episode.id);
        await room.tick();
        await room.stop();
        const events = await repository.readEventsAfter(episode.id, 0);
        assert.ok(
          events.some(
            (event) =>
              event.type === 'world.context_changed' &&
              event.payload.change.type === 'add-object' &&
              event.payload.change.object.kind === kind,
          ),
        );
        assert.equal(
          (await repository.publicSuggestionQueue()).followThrough[0].status,
          'completed',
        );
        assert.deepEqual(
          replayWorldEvents(
            createOfficeWorld(episode.id, episode.startsAt),
            events,
          ),
          await repository.loadCurrentState(episode.id),
        );
      } finally {
        await room.stop();
        await deleteApp(app);
      }
    },
  );

test('preflight records the actual extinguisher outcome rather than assuming fire is cleared', () => {
  const now = new Date('2035-05-01T00:00:00.000Z');
  const world = createOfficeWorld('object-effect', now.toISOString());
  world.agents[0].position = { x: 1, y: 4 };
  const steps = [
    {
      type: 'action',
      command: {
        agentId: world.agents[0].id,
        action: { type: 'USE_OBJECT', objectId: 'office-extinguisher' },
      },
    },
  ];
  for (const [fire, expected] of [
    [{ x: 1, y: 5 }, null],
    [
      { x: 15, y: 8 },
      { x: 15, y: 8 },
    ],
  ]) {
    world.environment = {
      weather: 'clear',
      lighting: 'normal',
      fire,
      smoke: true,
    };
    const result = preflightSuggestionPlan(world, steps, now);
    assert.equal(result.ok, true);
    assert.deepEqual(result.state.environment.fire, expected);
    assert.equal(
      result.events[0].payload.objectEffect,
      expected ? 'interact' : 'extinguish-fire',
    );
  }
});

test(
  'planned dialogue rejects private secrets, credentials and failed moderation before any effects',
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
    for (const scenario of [
      {
        text: createOfficeWorld('dialogue', '2035-05-01T12:00:00.000Z')
          .agents[0].private.secrets[0],
        moderate: async () => true,
        status: 'unsupported',
      },
      {
        text: 'password: abcdefgh123',
        moderate: async () => true,
        status: 'unsupported',
      },
      {
        text: 'A dangerous statement',
        moderate: async () => false,
        status: 'unsupported',
      },
      {
        text: 'An ordinary statement',
        moderate: async () => {
          throw new Error('unavailable');
        },
        status: 'retrying',
      },
    ]) {
      const app = initializeApp(
        { projectId: `demo-dialogue-plan-${randomUUID()}` },
        randomUUID(),
      );
      const repository = new FirestoreSimulationRepository(getFirestore(app));
      const settings = createLiveProvider({ LIVE_AI_PROVIDER: 'fake' });
      const clock = { now: () => new Date('2035-05-01T12:00:00.000Z') };
      const room = new LiveRoom(
        repository,
        clock,
        settings.provider,
        'worker',
        {
          ...settings,
          rootInterventions: true,
          planSpeechModerator: scenario.moderate,
          suggestionAssessor: async () => 'related',
          suggestionPlanner: async () => ({
            outcome: 'plan',
            steps: [
              {
                type: 'scene',
                changes: [{ type: 'weather', weather: 'rain' }],
              },
              {
                type: 'action',
                command: {
                  agentId: 'mara-chen',
                  action: { type: 'SPEAK', text: scenario.text },
                },
              },
            ],
          }),
        },
      );
      try {
        await repository.enqueueRootIntervention('root', {
          idempotencyKey: randomUUID(),
          text: 'It rains and Mara says hello',
        });
        await room.tick();
        await room.stop();
        const episode = await room.currentEpisode();
        assert.deepEqual(
          (await repository.readEventsAfter(episode.id, 0)).map(
            (event) => event.type,
          ),
          ['root.intervention'],
        );
        assert.equal(
          (await repository.publicSuggestionQueue()).followThrough[0].status,
          scenario.status,
        );
      } finally {
        await room.stop();
        await deleteApp(app);
      }
    }
  },
);

test(
  'direct kiss persists across worker changes and completes only on the matching interaction',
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
      { projectId: `demo-direct-${Date.now()}` },
      `direct-${randomUUID()}`,
    );
    const repository = new FirestoreSimulationRepository(getFirestore(app), {
      enforceCurrentEpisode: true,
    });
    const clock = { now: () => new Date('2035-05-01T12:00:00.000Z') };
    const options = {
      ...createLiveProvider({ LIVE_AI_PROVIDER: 'fake' }),
      rootInterventions: true,
    };
    const provider = {
      async decide() {
        throw new Error(
          'Direct gestures must not depend on character decisions',
        );
      },
    };
    const workers = Array.from(
      { length: 3 },
      (_, index) =>
        new LiveRoom(repository, clock, provider, `direct-${index}`, options),
    );
    try {
      await repository.enqueueRootIntervention('root', {
        idempotencyKey: randomUUID(),
        text: 'Mara Chen kisses Jules Bennett',
      });
      await workers[0].tick();
      await workers[0].stop();
      const episode = await workers[0].currentEpisode();
      const job = await repository.nextDirectorJob(episode.id);
      assert.deepEqual(job.plan.steps[0], {
        type: 'action',
        command: {
          agentId: 'mara-chen',
          action: {
            type: 'INTERACT',
            targetAgentId: 'jules-bennett',
            interaction: 'kiss',
          },
        },
      });
      const current = await repository.loadCurrentState(episode.id);
      const speech = reduceWorld(
        current,
        {
          agentId: 'mara-chen',
          action: { type: 'SPEAK', text: 'I will kiss Jules.' },
        },
        clock.now(),
      );
      assert.equal(speech.ok, true);
      const lease = await repository.acquireWorkerLease(
        episode.id,
        'direct-forgery',
        15_000,
        clock.now().getTime(),
      );
      assert.ok(lease);
      await assert.rejects(
        repository.commitEvent(
          speech.event,
          speech.state,
          toPublicSnapshot(speech.state),
          lease.fencingToken,
          {},
          clock.now().getTime(),
          undefined,
          { job, planAdvance: true },
        ),
        /Event does not match suggestion plan step/,
      );
      await repository.releaseWorkerLease(
        episode.id,
        'direct-forgery',
        lease.fencingToken,
        clock.now().getTime(),
      );
      await workers[1].tick();
      await workers[1].stop();
      const before = await repository.readEventsAfter(episode.id, 0);
      assert.equal(before.at(-1).payload.action.type, 'MOVE_TO');
      assert.equal(
        (await repository.publicSuggestionQueue()).followThrough[0].status,
        'executing',
      );
      await workers[2].tick();
      await workers[2].stop();
      const events = await repository.readEventsAfter(episode.id, 0);
      const final = events.at(-1);
      assert.equal(final.type, 'action.applied');
      assert.equal(final.payload.agentId, 'mara-chen');
      assert.deepEqual(final.payload.action, {
        type: 'INTERACT',
        targetAgentId: 'jules-bennett',
        interaction: 'kiss',
      });
      const status = (await repository.publicSuggestionQueue())
        .followThrough[0];
      assert.equal(status.status, 'completed');
      assert.equal(status.response.eventId, final.eventId);
      assert.deepEqual(
        replayWorldEvents(
          createOfficeWorld(episode.id, episode.startsAt),
          events,
        ),
        await repository.loadCurrentState(episode.id),
      );
    } finally {
      for (const worker of workers) await worker.stop();
      await deleteApp(app);
    }
  },
);

test(
  'compound plans persist each consequence and never complete after only a partial result',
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
      { projectId: `demo-plan-${Date.now()}` },
      `plan-${randomUUID()}`,
    );
    const repository = new FirestoreSimulationRepository(getFirestore(app), {
      enforceCurrentEpisode: true,
    });
    const clock = { now: () => new Date('2035-05-01T12:00:00.000Z') };
    const settings = createLiveProvider({ LIVE_AI_PROVIDER: 'fake' });
    const workers = Array.from(
      { length: 4 },
      (_, index) =>
        new LiveRoom(repository, clock, settings.provider, `plan-${index}`, {
          ...settings,
          rootInterventions: true,
        }),
    );
    try {
      await repository.enqueueRootIntervention('root', {
        idempotencyKey: randomUUID(),
        text: 'A dog appears and Mara kisses Jules',
      });
      await workers[0].tick();
      await workers[0].stop();
      const episode = await workers[0].currentEpisode();
      assert.equal(
        (await repository.nextDirectorJob(episode.id)).plan.steps.length,
        2,
      );
      await workers[1].tick();
      await workers[1].stop();
      const pending = await repository.nextDirectorJob(episode.id);
      assert.equal(pending.plan.nextStep, 1);
      assert.equal(
        (await repository.publicSuggestionQueue()).followThrough[0].status,
        'executing',
      );
      const partial = await repository.readEventsAfter(episode.id, 0);
      assert.equal(
        partial.filter((event) => event.type === 'world.context_changed')
          .length,
        1,
      );
      await workers[2].tick();
      await workers[2].stop();
      assert.equal(
        (await repository.nextDirectorJob(episode.id)).plan.nextStep,
        1,
      );
      await workers[3].tick();
      await workers[3].stop();
      const events = await repository.readEventsAfter(episode.id, 0);
      const interactions = events.filter(
        (event) =>
          event.type === 'action.applied' &&
          event.payload.action.type === 'INTERACT',
      );
      assert.equal(interactions.length, 1);
      assert.deepEqual(interactions[0].payload.action, {
        type: 'INTERACT',
        targetAgentId: 'jules-bennett',
        interaction: 'kiss',
      });
      assert.equal(
        (await repository.publicSuggestionQueue()).followThrough[0].status,
        'completed',
      );
      assert.deepEqual(
        replayWorldEvents(
          createOfficeWorld(episode.id, episode.startsAt),
          events,
        ),
        await repository.loadCurrentState(episode.id),
      );
    } finally {
      for (const worker of workers) await worker.stop();
      await deleteApp(app);
    }
  },
);

test(
  'restarting discards a partially executed plan without changing its archived events',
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
      { projectId: `demo-partial-restart-${Date.now()}` },
      `partial-restart-${randomUUID()}`,
    );
    const repository = new FirestoreSimulationRepository(getFirestore(app), {
      enforceCurrentEpisode: true,
    });
    const clock = { now: () => new Date('2035-05-01T12:00:00.000Z') };
    const settings = createLiveProvider({ LIVE_AI_PROVIDER: 'fake' });
    const room = new LiveRoom(repository, clock, settings.provider, 'partial', {
      ...settings,
      rootInterventions: true,
      episodeRestarts: true,
    });
    try {
      await repository.enqueueRootIntervention('root', {
        idempotencyKey: randomUUID(),
        text: 'A dog appears and Mara kisses Jules',
      });
      await room.tick();
      const old = await room.currentEpisode();
      await waitForSuggestionPlanning(repository, old.id);
      await room.tick();
      const job = await repository.nextDirectorJob(old.id);
      assert.equal(job.plan.nextStep, 1);
      const oldEvents = await repository.readEventsAfter(old.id, 0);
      assert.equal(
        oldEvents.filter((event) => event.type === 'world.context_changed')
          .length,
        1,
      );
      const restarted = await room.restartEpisode('root', {
        idempotencyKey: randomUUID(),
        expectedEpisodeId: old.id,
      });
      assert.deepEqual(await repository.readEventsAfter(old.id, 0), oldEvents);
      assert.equal(
        await repository.nextDirectorJob(restarted.episodeId),
        undefined,
      );
      assert.equal(
        (await repository.publicSuggestionQueue()).followThrough[0].status,
        'discarded',
      );
      assert.deepEqual(
        await repository.readEventsAfter(restarted.episodeId, 0),
        [],
      );
    } finally {
      await room.stop();
      await deleteApp(app);
    }
  },
);

test(
  'a failed plan preflight is replanned once before committing a valid consequence',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async () => {
    const require = createRequire(
      new URL('../packages/database/package.json', import.meta.url),
    );
    const { initializeApp, deleteApp } = require('firebase-admin/app');
    const { getFirestore } = require('firebase-admin/firestore');
    const app = initializeApp(
      { projectId: `demo-preflight-retry-${randomUUID()}` },
      randomUUID(),
    );
    const { FirestoreSimulationRepository } = await import(
      '../packages/database/src/index.ts'
    );
    const repository = new FirestoreSimulationRepository(getFirestore(app));
    const clock = { now: () => new Date('2035-05-01T12:00:00.000Z') };
    const settings = createLiveProvider({ LIVE_AI_PROVIDER: 'fake' });
    const feedback = [];
    const room = new LiveRoom(repository, clock, settings.provider, 'worker', {
      ...settings,
      rootInterventions: true,
      suggestionAssessor: async () => 'related',
      suggestionPlanner: async (
        _job,
        _snapshot,
        _usage,
        _previous,
        _invalid,
        retry,
      ) => {
        feedback.push(retry);
        return {
          outcome: 'plan',
          steps: retry
            ? [
                {
                  type: 'scene',
                  changes: [{ type: 'weather', weather: 'rain' }],
                },
              ]
            : [
                {
                  type: 'action',
                  command: {
                    agentId: 'mara-chen',
                    action: {
                      type: 'INTERACT',
                      targetAgentId: 'missing',
                      interaction: 'kiss',
                    },
                  },
                },
              ],
        };
      },
    });
    try {
      await repository.enqueueRootIntervention('root', {
        idempotencyKey: randomUUID(),
        text: 'It rains',
      });
      await room.tick();
      const episode = await room.currentEpisode();
      await waitForSuggestionPlanning(repository, episode.id);
      assert.deepEqual(feedback, [false, true]);
      assert.equal(
        (await repository.publicSuggestionQueue()).followThrough[0].status,
        'executing',
      );
      await room.tick();
      await room.stop();
      assert.equal(
        (await repository.publicSuggestionQueue()).followThrough[0].status,
        'completed',
      );
      const events = await repository.readEventsAfter(episode.id, 0);
      assert.deepEqual(
        events.map((event) => event.type),
        ['root.intervention', 'world.context_changed'],
      );
    } finally {
      await room.stop();
      await deleteApp(app);
    }
  },
);

test(
  'complete creative plans are recorded and replayed through the durable workflow',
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
      { projectId: `demo-creative-${randomUUID()}` },
      randomUUID(),
    );
    const repository = new FirestoreSimulationRepository(getFirestore(app));
    const clock = { now: () => new Date('2035-05-01T12:00:00.000Z') };
    const settings = createLiveProvider({ LIVE_AI_PROVIDER: 'fake' });
    const steps = [
      { type: 'scene', changes: [{ type: 'weather', weather: 'rain' }] },
      { type: 'scene', changes: [{ type: 'lighting', lighting: 'outage' }] },
    ];
    let calls = 0;
    const options = {
      budget: settings.budget,
      clock,
      timeoutMs: 2000,
      async request() {
        calls++;
        return {
          output: calls === 1 ? { outcome: 'plan', steps } : { related: true },
          usage: { inputTokens: 1, outputTokens: 1 },
        };
      },
    };
    const room = new LiveRoom(repository, clock, settings.provider, 'worker', {
      ...settings,
      rootInterventions: true,
      suggestionPlanner: createSuggestionPlanner(options),
      suggestionAssessor: createSuggestionAssessor(options),
    });
    try {
      await repository.enqueueRootIntervention('root', {
        idempotencyKey: randomUUID(),
        text: 'It rains',
      });
      await room.tick();
      const episode = await room.currentEpisode();
      await waitForSuggestionPlanning(repository, episode.id);
      assert.equal(calls, 3);
      await room.tick();
      assert.equal(
        (await repository.publicSuggestionQueue()).followThrough[0].status,
        'executing',
      );
      await room.tick();
      await room.stop();
      assert.equal(
        (await repository.publicSuggestionQueue()).followThrough[0].status,
        'completed',
      );
      const events = await repository.readEventsAfter(episode.id, 0);
      assert.deepEqual(
        events
          .filter((event) => event.type === 'world.context_changed')
          .map((event) => event.payload.change),
        [steps[0].changes[0], steps[1].changes[0]],
      );
      assert.deepEqual(
        replayWorldEvents(
          createOfficeWorld(episode.id, episode.startsAt),
          events,
        ),
        await repository.loadCurrentState(episode.id),
      );
    } finally {
      await room.stop();
      await deleteApp(app);
    }
  },
);

test(
  'an unrelated durable plan retries with safe diagnostic details',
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
      { projectId: `demo-unrelated-${randomUUID()}` },
      randomUUID(),
    );
    const repository = new FirestoreSimulationRepository(getFirestore(app));
    const clock = { now: () => new Date('2035-05-01T12:00:00.000Z') };
    const settings = createLiveProvider({ LIVE_AI_PROVIDER: 'fake' });
    const trace = createRootDiagnostics(clock);
    const room = new LiveRoom(repository, clock, settings.provider, 'worker', {
      ...settings,
      rootInterventions: true,
      rootDiagnostics: trace,
      suggestionAssessor: async () => 'unrelated',
      suggestionPlanner: async () => ({
        outcome: 'plan',
        steps: [
          { type: 'scene', changes: [{ type: 'weather', weather: 'rain' }] },
        ],
      }),
    });
    try {
      await repository.enqueueRootIntervention('root', {
        idempotencyKey: randomUUID(),
        text: 'It snows',
      });
      await room.tick();
      await room.stop();
      const episode = await room.currentEpisode();
      assert.equal(
        (await repository.publicSuggestionQueue()).followThrough[0].status,
        'retrying',
      );
      const diagnostic = trace
        .snapshot()
        .entries.find((entry) => entry.kind === 'director-finished');
      assert.equal(diagnostic.reason, 'provider-error');
      assert.equal(diagnostic.queueSequence, 1);
      assert.equal(diagnostic.directorSequence, 1);
      assert.equal(diagnostic.episodeId, episode.id);
      assert.equal(
        diagnostic.suggestionFailure,
        'Plan did not pass the relevance assessment',
      );
      assert.equal(
        diagnostic.detail,
        'Plan did not pass relevance assessment; retrying',
      );
    } finally {
      await room.stop();
      await deleteApp(app);
    }
  },
);

test(
  'an invalid later plan step prevents earlier consequences from committing',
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
      { projectId: `demo-impossible-${Date.now()}` },
      `impossible-${randomUUID()}`,
    );
    const repository = new FirestoreSimulationRepository(getFirestore(app), {
      enforceCurrentEpisode: true,
    });
    const clock = { now: () => new Date('2035-05-01T12:00:00.000Z') };
    const settings = createLiveProvider({ LIVE_AI_PROVIDER: 'fake' });
    const trace = createRootDiagnostics(clock);
    let planningAttempts = 0;
    const room = new LiveRoom(
      repository,
      clock,
      settings.provider,
      'invalid-plan',
      {
        ...settings,
        rootInterventions: true,
        rootDiagnostics: trace,
        async suggestionPlanner() {
          planningAttempts += 1;
          return {
            outcome: 'plan',
            steps: [
              {
                type: 'scene',
                changes: [{ type: 'weather', weather: 'rain' }],
              },
              {
                type: 'action',
                command: {
                  agentId: 'mara-chen',
                  action: {
                    type: 'INTERACT',
                    targetAgentId: 'missing',
                    interaction: 'kiss',
                  },
                },
              },
            ],
          };
        },
      },
    );
    try {
      await repository.enqueueRootIntervention('root', {
        idempotencyKey: randomUUID(),
        text: 'It rains and Mara kisses an absent person',
      });
      await room.tick();
      await room.stop();
      const episode = await room.currentEpisode();
      assert.equal(
        (await repository.publicSuggestionQueue()).followThrough[0].status,
        'impossible',
      );
      assert.equal(planningAttempts, 2);
      const diagnostic = trace
        .snapshot()
        .entries.find((entry) => entry.kind === 'director-finished');
      assert.equal(diagnostic.reason, 'impossible');
      assert.equal(
        diagnostic.suggestionFailure,
        'Proposed plan failed world-rule preflight',
      );
      assert.equal(diagnostic.queueSequence, 1);
      assert.equal(diagnostic.episodeId, episode.id);
      assert.deepEqual(
        (await repository.readEventsAfter(episode.id, 0)).map(
          (event) => event.type,
        ),
        ['root.intervention'],
      );
    } finally {
      await room.stop();
      await deleteApp(app);
    }
  },
);

test(
  'an episode change cannot turn a partially executed plan into a completion',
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
      { projectId: `demo-plan-rollover-${Date.now()}` },
      randomUUID(),
    );
    const repository = new FirestoreSimulationRepository(getFirestore(app), {
      enforceCurrentEpisode: true,
    });
    let time = Date.parse('2035-05-01T12:00:00.000Z');
    const clock = { now: () => new Date(time) };
    const settings = createLiveProvider({ LIVE_AI_PROVIDER: 'fake' });
    const workers = Array.from(
      { length: 3 },
      (_, index) =>
        new LiveRoom(
          repository,
          clock,
          settings.provider,
          `rollover-plan-${index}`,
          {
            ...settings,
            rootInterventions: true,
          },
        ),
    );
    try {
      await repository.enqueueRootIntervention('root', {
        idempotencyKey: randomUUID(),
        text: 'A dog appears and Mara kisses Jules',
      });
      await workers[0].tick();
      await workers[0].stop();
      const old = await workers[0].currentEpisode();
      await workers[1].tick();
      await workers[1].stop();
      assert.equal((await repository.nextDirectorJob(old.id)).plan.nextStep, 1);
      time += 86_400_000;
      await workers[2].tick();
      await workers[2].stop();
      const current = await workers[2].currentEpisode();
      const status = (await repository.publicSuggestionQueue())
        .followThrough[0];
      assert.equal(status.status, 'impossible');
      assert.equal(status.physicalResponse.episodeId, old.id);
      assert.equal((await repository.readEventsAfter(current.id, 0)).length, 0);
    } finally {
      for (const worker of workers) await worker.stop();
      await deleteApp(app);
    }
  },
);

test('director rejects unsupported, hypothetical and invalid model output without fabricating events', async () => {
  const snapshot = toPublicSnapshot(
    createOfficeWorld('director-test', '2035-05-01T00:00:00.000Z'),
  );
  const fake = createFakeDirector();
  assert.equal(
    (
      await fake(
        { sequence: 1, source: 'root', text: 'Imagine a fire.' },
        snapshot,
      )
    ).outcome,
    'none',
  );
  assert.equal(
    (
      await fake(
        { sequence: 2, source: 'root', text: 'A dragon lands.' },
        snapshot,
      )
    ).outcome,
    'unsupported',
  );
  const fire = await fake(
    { sequence: 3, source: 'root', text: 'A fire starts.' },
    snapshot,
  );
  assert.equal(fire.change.type, 'fire');
  assert.ok(
    [...snapshot.agents, ...snapshot.objects].every(
      ({ position }) =>
        position.x !== fire.change.position.x ||
        position.y !== fire.change.position.y,
    ),
  );
  const elongatedFire = await fake(
    { sequence: 4, source: 'root', text: 'fireeeee!' },
    snapshot,
  );
  assert.equal(elongatedFire.outcome, 'change');
  assert.equal(elongatedFire.change.type, 'fire');
  assert.deepEqual(
    await fake({ sequence: 5, source: 'root', text: 'no fireeeee' }, snapshot),
    {
      outcome: 'change',
      change: { type: 'fire', position: null, smoke: false },
    },
  );
  const budget = new DailyBudget({
    dailyLimit: 1,
    inputCostPerToken: 0,
    outputCostPerToken: 0,
    maxInputTokens: 10000,
    maxOutputTokens: 100,
  });
  const director = createDirector({
    budget,
    clock: { now: () => new Date('2035-05-01T00:00:00.000Z') },
    timeoutMs: 100,
    async request() {
      return {
        output: {
          outcome: 'change',
          change: { type: 'run-code', code: 'bad' },
        },
        usage: { inputTokens: 1, outputTokens: 1 },
      };
    },
  });
  assert.deepEqual(
    await director({ sequence: 1, source: 'root', text: 'Test' }, snapshot),
    { outcome: 'error', reason: 'invalid-output' },
  );
});

test('fake director routes intimacy and lap-pose suggestions to social response', async () => {
  const fake = createFakeDirector();
  const snapshot = toPublicSnapshot(
    createOfficeWorld('director-social-test', '2035-05-01T00:00:00.000Z'),
  );
  assert.deepEqual(
    await fake(
      { sequence: 1, source: 'root', text: 'Everybody starts making love.' },
      snapshot,
    ),
    { outcome: 'social' },
  );
  assert.deepEqual(
    await fake(
      { sequence: 2, source: 'root', text: 'Inez is undressing.' },
      snapshot,
    ),
    { outcome: 'social' },
  );
  assert.deepEqual(
    await fake(
      {
        sequence: 3,
        source: 'root',
        text: '#83 Clara Vance has to sit on the chair, Elias Thorne on her legs, and Dr. Aris Thorne again on the legs of the last',
      },
      snapshot,
    ),
    { outcome: 'social' },
  );
});

test('a phone call is a social suggestion, not a new phone object', async () => {
  const snapshot = toPublicSnapshot(
    createOfficeWorld('call-test', '2035-05-01T00:00:00.000Z'),
  );
  const text = 'Mara gets a phone call from her son: he won $100000.';
  assert.deepEqual(
    await createFakeDirector()({ sequence: 1, source: 'root', text }, snapshot),
    { outcome: 'social' },
  );
});

test('fake director adds and removes recognizable scene entities from suggestions', async () => {
  const fake = createFakeDirector();
  const snapshot = toPublicSnapshot(
    createOfficeWorld('director-test', '2035-05-01T00:00:00.000Z'),
  );
  for (const [text, kind] of [
    ['Un cucciolo entra nella stanza', 'dog'],
    ['A kitten arrives', 'cat'],
    ['A visitor enters', 'person'],
    ['Un uccello entra nella stanza', 'bird'],
    ['A rabbit arrives', 'rabbit'],
    ['A child enters', 'child'],
    ['Un lavoratore entra', 'worker'],
    ['A bicycle appears', 'bicycle'],
    ['Un cactus arriva', 'cactus'],
    ['Una pianta alta arriva', 'tall-plant'],
    ['A shelf appears', 'shelf'],
    ['A rug appears', 'rug'],
    ['Aggiungi un divano', 'sofa'],
    ['A treadmill appears', 'treadmill'],
    ['A coffee machine appears', 'coffee-machine'],
    ['Un pianoforte arriva', 'piano'],
    ['A fire extinguisher appears', 'extinguisher'],
    ['Aggiungi una scatola', 'box'],
  ]) {
    const result = await fake({ sequence: 1, source: 'root', text }, snapshot);
    assert.equal(result.outcome, 'change');
    assert.equal(result.change.object.kind, kind);
    assert.ok(
      [...snapshot.agents, ...snapshot.objects].every(
        ({ position }) =>
          position.x !== result.change.object.position.x ||
          position.y !== result.change.object.position.y,
      ),
    );
  }
  const withDog = {
    ...snapshot,
    objects: [
      ...snapshot.objects,
      { id: 'puppy', kind: 'dog', position: { x: 8, y: 5 } },
    ],
  };
  assert.deepEqual(
    await fake(
      { sequence: 2, source: 'root', text: 'Il cucciolo esce' },
      withDog,
    ),
    {
      outcome: 'change',
      change: { type: 'remove-object', objectId: 'puppy' },
    },
  );
  assert.deepEqual(
    await fake({ sequence: 3, source: 'speech', text: 'A puppy!' }, snapshot),
    { outcome: 'none' },
  );
  const spontaneousBird = await fake(
    { sequence: 4, source: 'speech', text: 'A bird appears at the window.' },
    snapshot,
  );
  assert.equal(spontaneousBird.outcome, 'change');
  assert.equal(spontaneousBird.change.object.kind, 'bird');
});

test('only root scene requests restore lighting; spoken claims are not world effects', async () => {
  const fake = createFakeDirector();
  const snapshot = toPublicSnapshot(
    createOfficeWorld('director-test', '2035-05-01T00:00:00.000Z'),
  );
  assert.deepEqual(
    await fake(
      { sequence: 1, source: 'root', text: 'The power is restored' },
      snapshot,
    ),
    {
      outcome: 'change',
      change: { type: 'lighting', lighting: 'normal' },
    },
  );
  for (const text of [
    'Mara fixed the outage',
    'If power is restored we can work',
    'The fire is extinguished',
  ]) {
    assert.deepEqual(
      await fake({ sequence: 2, source: 'speech', text }, snapshot),
      { outcome: 'none' },
    );
  }
});

test('offline live agents repair an outage through a real visible power-switch interaction', async () => {
  const world = createOfficeWorld('repair', '2035-05-01T00:00:00.000Z');
  world.environment = {
    weather: 'clear',
    lighting: 'outage',
    fire: null,
    smoke: false,
  };
  const settings = createLiveProvider({ LIVE_AI_PROVIDER: 'fake' });
  const decision = await settings.provider.decide(
    buildAgentContext(world, 'noah-patel'),
    {
      signal: new AbortController().signal,
      maxOutputTokens: 200,
    },
  );
  assert.deepEqual(decision.output.action, {
    type: 'USE_OBJECT',
    objectId: 'office-power',
  });
  const result = reduceWorld(
    world,
    { agentId: 'noah-patel', action: decision.output.action },
    new Date(world.updatedAt),
  );
  assert.equal(result.ok, true);
  assert.equal(result.state.environment.lighting, 'normal');
  assert.equal(result.event.payload.environment.lighting, 'normal');
});

test('fake director returns every supported consequence for compound suggestions', async () => {
  const fake = createFakeDirector();
  const snapshot = toPublicSnapshot(
    createOfficeWorld('director-test', '2035-05-01T00:00:00.000Z'),
  );
  const result = await fake(
    {
      sequence: 1,
      source: 'root',
      text: 'power outage and Mara loses her mind and a dog appears',
    },
    snapshot,
  );
  assert.equal(result.outcome, 'change-and-social');
  assert.equal(result.changes.length, 2);
  assert.ok(
    result.changes.some(
      (change) => change.type === 'lighting' && change.lighting === 'outage',
    ),
  );
  assert.ok(
    result.changes.some(
      (change) => change.type === 'add-object' && change.object.kind === 'dog',
    ),
  );
});

test('compound planning reserves distinct object positions, retains one-change social work and never truncates', async () => {
  const director = createFakeDirector();
  const snapshot = toPublicSnapshot(
    createOfficeWorld('plans', '2035-05-01T00:00:00.000Z'),
  );
  const mixed = await director(
    { sequence: 1, source: 'root', text: 'power outage and Inez panics' },
    snapshot,
  );
  assert.equal(mixed.outcome, 'change-and-social');
  assert.equal(mixed.changes.length, 1);
  const objects = await director(
    {
      sequence: 2,
      source: 'root',
      text: 'a dog appears and a cat appears and a rabbit appears',
    },
    snapshot,
  );
  assert.equal(objects.outcome, 'change-multiple');
  assert.equal(
    new Set(objects.changes.map((change) => change.object.id)).size,
    3,
  );
  assert.equal(
    new Set(
      objects.changes.map((change) => JSON.stringify(change.object.position)),
    ).size,
    3,
  );
  for (const text of [
    'a dog appears and a dragon arrives',
    'a dog appears and a cat appears and a rabbit appears and a bird appears and a bicycle appears and a lamp appears',
  ]) {
    assert.deepEqual(
      await director({ sequence: 3, source: 'root', text }, snapshot),
      { outcome: 'unsupported' },
    );
  }
  const assessor = createFakeSuggestionAssessor();
  const job = {
    sequence: 4,
    source: 'root',
    text: 'a dog appears and a cat appears and a rabbit appears',
  };
  assert.equal(
    await assessor(job, snapshot, {
      type: 'scenes',
      changes: objects.changes,
      social: false,
    }),
    'related',
  );
  assert.equal(
    await assessor(job, snapshot, {
      type: 'scenes',
      changes: objects.changes.slice(0, 1),
      social: false,
    }),
    'unrelated',
  );
  const social = {
    sequence: 5,
    source: 'root',
    text: 'power outage and Inez panics',
    phase: 'social',
  };
  assert.equal(
    await assessor(social, snapshot, {
      type: 'speech',
      agentId: 'inez-ortega',
      text: 'I heard the suggestion.',
    }),
    'unrelated',
  );
  assert.equal(
    await assessor(social, snapshot, {
      type: 'speech',
      agentId: 'mara-chen',
      text: 'I am terrified!',
    }),
    'unrelated',
  );
  assert.equal(
    await assessor(social, snapshot, {
      type: 'speech',
      agentId: 'inez-ortega',
      text: 'I am terrified!',
    }),
    'related',
  );
  const interactionSuggestion = {
    sequence: 6,
    source: 'root',
    text: 'Inez Ortega gives Noah Patel a high-five',
    phase: 'social',
  };
  assert.equal(
    await assessor(interactionSuggestion, snapshot, {
      type: 'interaction',
      agentId: 'inez-ortega',
      targetAgentId: 'noah-patel',
      interaction: 'high-five',
    }),
    'related',
  );
  assert.equal(
    await assessor(interactionSuggestion, snapshot, {
      type: 'interaction',
      agentId: 'inez-ortega',
      targetAgentId: 'mara-chen',
      interaction: 'high-five',
    }),
    'unrelated',
  );
  assert.equal(
    await assessor(interactionSuggestion, snapshot, {
      type: 'interaction',
      agentId: 'inez-ortega',
      targetAgentId: 'noah-patel',
      interaction: 'punch',
    }),
    'unrelated',
  );
  assert.equal(
    await assessor(
      { ...interactionSuggestion, text: 'Give Noah Patel a hug' },
      snapshot,
      {
        type: 'interaction',
        agentId: 'inez-ortega',
        targetAgentId: 'noah-patel',
        interaction: 'hug',
      },
    ),
    'related',
  );
});

test(
  'unsupported compound clauses do not commit a partial physical consequence',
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
      { projectId: `demo-compound-${Date.now()}` },
      randomUUID(),
    );
    const repository = new FirestoreSimulationRepository(getFirestore(app), {
      enforceCurrentEpisode: true,
    });
    const clock = { now: () => new Date('2035-05-01T12:00:00.000Z') };
    const settings = createLiveProvider({ LIVE_AI_PROVIDER: 'fake' });
    const room = new LiveRoom(
      repository,
      clock,
      createFakeProvider({ action: { type: 'WAIT', seconds: 1 } }),
      'compound-worker',
      { ...settings, rootInterventions: true },
    );
    try {
      await repository.enqueueRootIntervention('root', {
        idempotencyKey: randomUUID(),
        text: 'power outage and Inez panics and a dog appears and a cat appears',
      });
      await room.tick();
      await room.stop();
      const { episode, snapshot } = await room.snapshot();
      assert.notEqual(snapshot.environment?.lighting, 'outage');
      assert.equal(
        snapshot.objects.filter((object) =>
          ['dog', 'cat'].includes(object.kind),
        ).length,
        0,
      );
      const events = await repository.readEventsAfter(episode.id, 0);
      assert.equal(
        events.filter((event) => event.type === 'world.context_changed').length,
        0,
      );
      const queue = await repository.publicSuggestionQueue();
      assert.equal(queue.followThrough[0].status, 'unsupported');
    } finally {
      await room.stop();
      await deleteApp(app);
    }
  },
);

test('director accepts recognizable entities but rejects generic objects', async () => {
  let kind = 'dog';
  const director = createDirector({
    budget: new DailyBudget({
      dailyLimit: 1,
      inputCostPerToken: 0,
      outputCostPerToken: 0,
      maxInputTokens: 10000,
      maxOutputTokens: 100,
    }),
    clock: { now: () => new Date('2035-05-01T00:00:00.000Z') },
    timeoutMs: 100,
    async request() {
      return {
        output: {
          outcome: 'change',
          change: {
            type: 'add-object',
            object: { id: 'proposed', kind, position: { x: 5, y: 5 } },
          },
        },
        usage: { inputTokens: 1, outputTokens: 1 },
      };
    },
  });
  const snapshot = toPublicSnapshot(
    createOfficeWorld('director-test', '2035-05-01T00:00:00.000Z'),
  );
  const puppy = await director(
    { sequence: 1, source: 'root', text: 'A puppy arrives.' },
    snapshot,
  );
  assert.equal(puppy.outcome, 'change');
  assert.equal(puppy.change.object.kind, 'dog');
  kind = 'other';
  assert.deepEqual(
    await director(
      { sequence: 2, source: 'root', text: 'A dragon arrives.' },
      snapshot,
    ),
    { outcome: 'unsupported' },
  );
});

test('suggestion relevance assessment is bounded, validates output and uses only public context', async () => {
  const budget = new DailyBudget({
    dailyLimit: 1,
    inputCostPerToken: 0.001,
    outputCostPerToken: 0.002,
    maxInputTokens: 100,
    maxOutputTokens: 100,
  });
  let output = { related: true };
  const assessor = createSuggestionAssessor({
    budget,
    clock: { now: () => new Date('2035-05-01T00:00:00.000Z') },
    timeoutMs: 100,
    async request(messages) {
      assert.doesNotMatch(messages[1].content, /private|memories|secret/);
      return { output, usage: { inputTokens: 10, outputTokens: 5 } };
    },
  });
  const snapshot = toPublicSnapshot(
    createOfficeWorld('assessment-test', '2035-05-01T00:00:00.000Z'),
  );
  const job = { sequence: 1, source: 'root', text: 'A fire starts.' };
  const candidate = {
    type: 'scene',
    change: { type: 'fire', position: { x: 1, y: 1 }, smoke: true },
  };
  assert.equal(await assessor(job, snapshot, candidate), 'related');
  output = { related: false };
  assert.equal(await assessor(job, snapshot, candidate), 'unrelated');
  output = { related: 'true' };
  assert.equal(await assessor(job, snapshot, candidate), 'unavailable');
  assert.ok(Math.abs(budget.total('2035-05-01') - 0.06) < 1e-10);
});

async function dispatch(
  handler,
  token,
  body = request,
  path = '/api/root/interventions',
  method = 'POST',
) {
  let status = 200;
  let result;
  const headers = {};
  await handler(
    {
      originalUrl: path,
      method,
      headers: token ? { authorization: `Bearer ${token}` } : {},
      body,
    },
    {
      status(code) {
        status = code;
        return this;
      },
      json(value) {
        result = value;
      },
      setHeader(name, value) {
        headers[name] = value;
      },
    },
    () => assert.fail('Unexpected next'),
  );
  return { status, result, headers };
}

test('initial setup is available only to verified local root without caching', async () => {
  const world = createOfficeWorld(
    'episode-2035-05-01',
    '2035-05-01T00:00:00.000Z',
  );
  const setup = {
    episode: {
      id: world.episodeId,
      scenarioId: 'the-open-office',
      scenario: 'The Open Office',
      startsAt: '2035-05-01T00:00:00.000Z',
      endsAt: '2035-05-02T00:00:00.000Z',
    },
    suggestion: 'A private suggestion.',
    agents: world.agents.map(({ id, name, private: state }) => ({
      id,
      name,
      goals: state.goals,
      secrets: state.secrets,
      narrative: state.narrative,
    })),
  };
  let reads = 0;
  const handler = createRootApi(
    {
      async verifyIdToken(token) {
        return { uid: token, root: token === 'root' };
      },
    },
    { async enqueueRootIntervention() {}, async publicSuggestionQueue() {} },
    settings,
    undefined,
    {
      async restartEpisode() {},
      async initialSetup() {
        reads += 1;
        return setup;
      },
    },
  );
  const get = (token) =>
    dispatch(handler, token, undefined, '/api/root/initial-setup', 'GET');
  assert.equal((await get()).status, 401);
  assert.equal((await get('spectator')).status, 403);
  assert.equal(reads, 0);
  const response = await get('root');
  assert.equal(response.status, 200);
  assert.equal(response.headers['Cache-Control'], 'no-store');
  assert.equal(response.result.suggestion, setup.suggestion);
  assert.deepEqual(response.result.agents[0].secrets, setup.agents[0].secrets);
});

test('only a verified root can publish a reviewed, moderated initial plot', async () => {
  const publications = [];
  const handler = createRootApiWithModeration(
    {
      async verifyIdToken(token) {
        return { uid: token, root: token === 'root' };
      },
    },
    {},
    settings,
    undefined,
    {
      async restartEpisode() {},
      async validatePublicPremise(value) {
        return value;
      },
      async publishPremise(value) {
        publications.push(value);
        return { episodeId: value.expectedEpisodeId, text: value.text };
      },
    },
    async (text) => text !== 'reject',
  );
  const input = {
    expectedEpisodeId: 'episode-2035-05-01',
    text: 'Five colleagues plan a surprise.',
  };
  const path = '/api/root/publish-premise';
  assert.equal((await dispatch(handler, null, input, path)).status, 401);
  assert.equal((await dispatch(handler, 'viewer', input, path)).status, 403);
  assert.equal(
    (await dispatch(handler, 'root', { ...input, text: 'reject' }, path))
      .status,
    422,
  );
  assert.equal((await dispatch(handler, 'root', input, path)).status, 200);
  assert.deepEqual(publications, [input]);
});

test('local root cast publication requires authentication and moderation', async () => {
  const publications = [];
  const handler = createRootApiWithModeration(
    {
      async verifyIdToken(token) {
        return { uid: token, root: token === 'root' };
      },
    },
    {},
    settings,
    undefined,
    {
      async restartEpisode() {},
      async validatePublicCast(value) {
        return value;
      },
      async publishCast(value) {
        publications.push(value);
        return value;
      },
    },
    async (text) => !text.includes('denied-profile'),
  );
  const input = {
    expectedEpisodeId: 'episode-2035-05-01',
    profiles: Array.from({ length: 5 }, (_, i) => ({
      agentId: `agent-${i + 1}`,
      role: 'Artist',
      traits: ['Curious'],
      history: 'A fictional artist joined the team.',
    })),
  };
  const path = '/api/root/publish-cast';
  assert.equal((await dispatch(handler, null, input, path)).status, 401);
  assert.equal((await dispatch(handler, 'viewer', input, path)).status, 403);
  const rejected = structuredClone(input);
  rejected.profiles[0].publicGoal = 'denied-profile';
  assert.equal((await dispatch(handler, 'root', rejected, path)).status, 422);
  input.profiles[0].age = 35;
  input.profiles[0].publicGoal = 'Support the team.';
  assert.equal((await dispatch(handler, 'root', input, path)).status, 200);
  assert.deepEqual(publications, [input]);
});

test(
  'generated restarts persist their setup, replay it, and retain fallback warnings',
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
      { projectId: `demo-generated-${Date.now()}` },
      `generated-${randomUUID()}`,
    );
    const repository = new FirestoreSimulationRepository(getFirestore(app), {
      enforceCurrentEpisode: true,
    });
    const now = new Date('2035-05-01T12:00:00.000Z');
    let fail = false;
    const setup = {
      premise: 'A new fictional story.',
      roomTheme: 'cafe',
      cast: ['Ava', 'Bea', 'Cora', 'Dara', 'Eva'].map((name, index) => ({
        name,
        age: 30 + index,
        role: `Role ${index}`,
        goal: `Goal ${index}`,
        secret: `Private secret ${index}`,
        traits: [`Trait ${index}`],
      })),
    };
    const room = new LiveRoom(
      repository,
      { now: () => now },
      createFakeProvider({ action: { type: 'WAIT', seconds: 1 } }),
      'generated-worker',
      {
        episodeRestarts: true,
        officeSetupProvider: async () => {
          if (fail) throw new Error('test failure');
          return setup;
        },
      },
    );
    try {
      const request = {
        expectedEpisodeId: (await room.currentEpisode()).id,
        idempotencyKey: randomUUID(),
      };
      const generated = await room.restartEpisode('root', request);
      assert.equal((await room.initialSetup()).agents[0].name, 'Ava');
      await room.tick();
      assert.equal((await room.replay()).snapshot.agents[0].name, 'Ava');
      assert.equal(
        (await repository.loadInitialCheckpoint(generated.episodeId)).agents[0]
          .private.setup.premise,
        setup.premise,
      );
      const firstWorld = await repository.loadInitialCheckpoint(
        generated.episodeId,
      );
      const second = await room.restartEpisode('root', {
        expectedEpisodeId: generated.episodeId,
        idempotencyKey: randomUUID(),
      });
      const secondWorld = await repository.loadInitialCheckpoint(
        second.episodeId,
      );
      assert.match(secondWorld.map.id, /^room-cafe-/);
      assert.notEqual(firstWorld.map.id, secondWorld.map.id);
      assert.notDeepEqual(firstWorld.objects, secondWorld.objects);
      assert.deepEqual(
        (await room.replay()).snapshot.objects,
        secondWorld.objects,
      );
      fail = true;
      const fallbackRequest = {
        expectedEpisodeId: second.episodeId,
        idempotencyKey: randomUUID(),
        text: 'A fictional surprise.',
      };
      const fallback = await room.restartEpisode('root', fallbackRequest);
      assert.equal(fallback.setupFallback, true);
      assert.equal(
        (await room.restartEpisode('root', fallbackRequest)).setupFallback,
        true,
      );
      const initial = await room.initialSetup();
      assert.equal(initial.suggestion, fallbackRequest.text);
      assert.equal(initial.agents[0].name, 'Mara Chen');
      assert.doesNotMatch(
        JSON.stringify(await room.snapshot()),
        /fictional surprise/,
      );
    } finally {
      await room.stop();
      await deleteApp(app);
    }
  },
);

test('public queue endpoint returns only the repository projection without authentication', async () => {
  const projection = {
    entries: [{ sequence: 4, text: 'A phone rings.' }],
    nextEligibleAt: null,
  };
  const handler = createRootApi(
    {
      async verifyIdToken() {
        assert.fail('Public queue must not require authentication');
      },
    },
    {
      async enqueueRootIntervention() {
        assert.fail('Unexpected enqueue');
      },
      async publicSuggestionQueue(episodeId) {
        assert.equal(episodeId, 'episode-current');
        return projection;
      },
    },
    settings,
    undefined,
    {
      async currentEpisode() {
        return { id: 'episode-current' };
      },
    },
  );
  const response = await dispatch(
    handler,
    undefined,
    undefined,
    '/api/suggestions/queue',
    'GET',
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers['Cache-Control'], 'no-store');
  assert.deepEqual(
    PublicSuggestionQueueSchema.parse(response.result),
    projection,
  );
  assert.equal(
    (
      await dispatch(
        handler,
        undefined,
        undefined,
        '/api/suggestions/queue',
        'POST',
      )
    ).status,
    405,
  );
  const failing = createRootApi(
    { async verifyIdToken() {} },
    {
      async enqueueRootIntervention() {},
      async publicSuggestionQueue() {
        throw new Error('unavailable');
      },
    },
    settings,
  );
  assert.equal(
    (
      await dispatch(
        failing,
        undefined,
        undefined,
        '/api/suggestions/queue',
        'GET',
      )
    ).status,
    503,
  );
});

test(
  'recent suggestion responses are scoped to their originating episode while pending entries remain global',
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
      { projectId: `demo-queue-episode-${randomUUID()}` },
      `queue-episode-${randomUUID()}`,
    );
    const firestore = getFirestore(app);
    const repository = new FirestoreSimulationRepository(firestore);
    try {
      const state = firestore.collection('suggestionDirector').doc('state');
      const batch = firestore.batch();
      batch.set(state, { lastEnqueued: 3, lastApplied: 2 });
      for (const [sequence, originEpisodeId, status] of [
        [1, 'episode-old', 'done'],
        [2, 'episode-current', 'done'],
        [3, 'episode-old', 'pending'],
      ]) {
        const id = String(sequence).padStart(16, '0');
        batch.set(state.collection('jobs').doc(id), {
          sequence,
          source: 'root',
          text: `Suggestion ${sequence}`,
          durable: true,
          state: status,
          originEpisodeId,
          queueSequence: sequence,
        });
        if (status === 'done')
          batch.set(state.collection('outcomes').doc(id), {
            outcome: 'unsupported',
            at: 1,
          });
      }
      await batch.commit();
      await repository.enqueueRootIntervention('root', {
        idempotencyKey: randomUUID(),
        text: 'Still waiting',
      });
      const current = await repository.publicSuggestionQueue('episode-current');
      assert.deepEqual(
        current.entries.map((entry) => entry.text),
        ['Still waiting'],
      );
      assert.deepEqual(
        current.followThrough.map((entry) => entry.sequence),
        [2],
      );
      const next = await repository.publicSuggestionQueue('episode-next');
      assert.equal(next.followThrough, undefined);
      assert.equal(next.entries.length, 1);
      assert.deepEqual(
        (
          await repository.publicSuggestionQueue('episode-old')
        ).followThrough.map((entry) => entry.sequence),
        [3, 1],
      );
    } finally {
      await deleteApp(app);
    }
  },
);

test('simulation status is public but only root can pause and resume', async () => {
  let running = true;
  const handler = createRootApi(
    {
      async verifyIdToken(token) {
        if (token === 'invalid') throw new Error('Invalid token');
        return { uid: 'user', root: token === 'root' };
      },
    },
    {
      async enqueueRootIntervention() {},
      async publicSuggestionQueue() {},
    },
    settings,
    undefined,
    {
      async restartEpisode() {},
      async simulationControl() {
        return { running, waitingForViewers: true };
      },
      async setSimulationRunning(value) {
        running = value;
        return { running };
      },
    },
  );
  const status = await dispatch(
    handler,
    undefined,
    {},
    '/api/simulation',
    'GET',
  );
  assert.deepEqual(status.result, { running: true, waitingForViewers: true });
  assert.equal(status.headers['Cache-Control'], 'no-store');
  const change = (token, body = { running: false }) =>
    dispatch(handler, token, body, '/api/root/simulation', 'POST');
  assert.equal((await change()).status, 401);
  assert.equal((await change('invalid')).status, 401);
  assert.equal((await change('spectator')).status, 403);
  assert.equal((await change('root', { running: 'no' })).status, 400);
  assert.deepEqual((await change('root')).result, { running: false });
  assert.deepEqual((await change('root', { running: true })).result, {
    running: true,
  });
});

test('diagnostic history is bounded, local and requires a verified root claim', async () => {
  const trace = createRootDiagnostics({
    now: () => new Date('2035-05-01T12:00:00.000Z'),
  });
  const auth = {
    async verifyIdToken(token, checkRevoked) {
      assert.equal(checkRevoked, true);
      if (token === 'invalid') throw new Error('invalid');
      return { uid: 'user', root: token === 'root' };
    },
  };
  const queue = {
    async enqueueRootIntervention() {
      return { sequence: 1, duplicate: false };
    },
  };
  const handler = createRootApi(auth, queue, settings, trace);
  const read = (token, method = 'GET') =>
    dispatch(handler, token, undefined, '/api/root/diagnostics', method);
  assert.equal((await read()).status, 401);
  assert.equal((await read('invalid')).status, 401);
  assert.equal((await read('viewer')).status, 403);
  assert.equal((await read('root', 'POST')).status, 405);
  assert.throws(() =>
    createRootApi(auth, queue, { ...settings, nodeEnv: 'production' }, trace),
  );
  assert.equal((await dispatch(handler, 'root')).status, 200);
  const first = await read('root');
  assert.equal(first.headers['Cache-Control'], 'no-store');
  assert.equal(
    RootDiagnosticsSchema.parse(first.result).entries[0].kind,
    'queued',
  );
  assert.equal(JSON.stringify(first.result).includes(request.text), false);
  const outputShape = diagnosticOutputShape({
    outcome: 'plan',
    steps: [{ text: 'private model output' }],
  });
  trace.record({
    kind: 'director-finished',
    reason: 'invalid-output',
    detail: 'proposal attempt 1: $.steps: invalid_type',
    outputShape,
  });
  const invalidEntry = RootDiagnosticsSchema.parse(
    (await read('root')).result,
  ).entries.at(-1);
  assert.equal(invalidEntry.outputShape, outputShape);
  assert.equal(
    invalidEntry.outputShape.includes('private model output'),
    false,
  );
  const failing = createRootApi(
    auth,
    {
      async enqueueRootIntervention() {
        throw new InterventionQueueError('full');
      },
    },
    settings,
    trace,
  );
  assert.equal((await dispatch(failing, 'root')).status, 409);
  assert.equal(trace.snapshot().entries.at(-1).queueError, 'full');
  for (let i = 0; i < 201; i += 1) trace.record({ kind: 'worker-error' });
  const bounded = RootDiagnosticsSchema.parse((await read('root')).result);
  assert.equal(bounded.entries.length, 200);
  assert.equal(bounded.history, 'current-process-only');
  const unavailable = createRootApi(auth, queue, settings);
  assert.equal(
    (
      await dispatch(
        unavailable,
        'root',
        undefined,
        '/api/root/diagnostics',
        'GET',
      )
    ).status,
    503,
  );
});

test('root API fails closed, authorizes verified claims, and validates input', async () => {
  for (const alteration of [
    { projectId: 'real-project' },
    { authHost: 'example.com:9199' },
    { authHost: '127.0.0.1:0' },
    { authHost: '127.0.0.1:65536' },
    { firestoreHost: undefined },
    { bindHost: '0.0.0.0' },
    { nodeEnv: 'production' },
  ]) {
    assert.throws(() =>
      assertLocalRootEnvironment({ ...settings, ...alteration }),
    );
  }
  assert.equal(localEmulatorHost('9297'), '127.0.0.1:9297');
  for (const port of ['0', '65536', 'localhost:9297', '1e3']) {
    assert.throws(() => localEmulatorHost(port));
  }
  const calls = [];
  const auth = {
    async verifyIdToken(token, checkRevoked) {
      assert.equal(checkRevoked, true);
      if (token === 'invalid') throw new Error('invalid');
      return { uid: 'verified', root: token === 'root' };
    },
  };
  const queue = {
    async enqueueRootIntervention(uid, value) {
      calls.push({ uid, value });
      return { sequence: 1, duplicate: false };
    },
  };
  const handler = createRootApi(auth, queue, settings);
  assert.equal((await dispatch(handler)).status, 401);
  assert.equal((await dispatch(handler, 'invalid')).status, 401);
  assert.equal(
    (await dispatch(handler, 'spectator', { ...request, root: true })).status,
    403,
  );
  assert.equal(
    (await dispatch(handler, 'root', { ...request, text: 'a'.repeat(501) }))
      .status,
    400,
  );
  assert.equal(
    (await dispatch(handler, 'root', { ...request, text: 'hello\nworld' }))
      .status,
    400,
  );
  assert.equal(
    (await dispatch(handler, 'root', { ...request, userId: 'attacker' }))
      .status,
    400,
  );
  assert.equal((await dispatch(handler, 'root')).status, 200);
  assert.deepEqual(calls, [{ uid: 'verified', value: request }]);
});

test('only a verified root can restart with a valid optional suggestion', async () => {
  const calls = [];
  const auth = {
    async verifyIdToken(token) {
      if (token === 'invalid') throw new Error('invalid');
      return { uid: 'verified', root: token === 'root' };
    },
  };
  const handler = createRootApi(
    auth,
    { async enqueueRootIntervention() {} },
    settings,
    undefined,
    {
      async restartEpisode(uid, value) {
        calls.push({ uid, value });
        if (value.expectedEpisodeId === 'stale')
          throw new EpisodeRestartConflictError();
        return { episodeId: 'new-episode', duplicate: false };
      },
    },
  );
  const restart = {
    idempotencyKey: randomUUID(),
    expectedEpisodeId: 'episode-current',
    text: 'A new situation.',
  };
  const send = (token, body = restart) =>
    dispatch(handler, token, body, '/api/root/restart');
  assert.equal((await send()).status, 401);
  assert.equal((await send('invalid')).status, 401);
  assert.equal((await send('spectator')).status, 403);
  assert.equal((await send('root', { ...restart, text: 'a\nb' })).status, 400);
  assert.equal(
    (await send('root', { ...restart, userId: 'other' })).status,
    400,
  );
  assert.equal(
    (await send('root', { ...restart, expectedEpisodeId: 'stale' })).status,
    409,
  );
  assert.equal((await send('root')).result.episodeId, 'new-episode');
  assert.deepEqual(calls.at(-1), { uid: 'verified', value: restart });
});

test('root suggestions and initial restart text fail closed when moderation rejects or fails', async () => {
  const auth = {
    async verifyIdToken() {
      return { uid: 'root', root: true };
    },
  };
  let enqueues = 0;
  let restarts = 0;
  const queue = {
    async enqueueRootIntervention() {
      enqueues += 1;
      return { sequence: 1, duplicate: false };
    },
  };
  const restart = {
    async restartEpisode() {
      restarts += 1;
      return { episodeId: 'new', duplicate: false };
    },
  };
  const command = {
    idempotencyKey: randomUUID(),
    expectedEpisodeId: 'old',
    text: 'A new situation.',
  };
  for (const [moderate, expected] of [
    [async () => false, 422],
    [
      async () => {
        throw new Error('offline');
      },
      503,
    ],
    [undefined, 503],
  ]) {
    const handler = createRootApiWithModeration(
      auth,
      queue,
      settings,
      undefined,
      restart,
      moderate,
    );
    assert.equal((await dispatch(handler, 'root')).status, expected);
    assert.equal(
      (await dispatch(handler, 'root', command, '/api/root/restart')).status,
      expected,
    );
  }
  assert.equal(enqueues, 0);
  assert.equal(restarts, 0);
  const handler = createRootApiWithModeration(
    auth,
    queue,
    settings,
    undefined,
    restart,
  );
  const { text: _text, ...emptyRestart } = command;
  assert.equal(
    (await dispatch(handler, 'root', emptyRestart, '/api/root/restart')).status,
    200,
  );
  assert.equal(restarts, 1);
});

test(
  'restarting archives the story, fences in-flight work and persists a private prompt',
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
      { projectId: `demo-restart-${Date.now()}` },
      `restart-${randomUUID()}`,
    );
    const repository = new FirestoreSimulationRepository(getFirestore(app), {
      enforceCurrentEpisode: true,
    });
    let time = Date.parse('2035-05-01T12:00:00.000Z');
    const clock = { now: () => new Date(time) };
    let release;
    let signalStarted;
    const started = new Promise((resolve) => {
      signalStarted = resolve;
    });
    const pending = new Promise((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const provider = {
      async decide() {
        calls += 1;
        if (calls === 2) {
          signalStarted();
          await pending;
        }
        return {
          output: { action: { type: 'SPEAK', text: 'A public action.' } },
          usage: { inputTokens: 0, outputTokens: 0 },
        };
      },
    };
    const room = new LiveRoom(repository, clock, provider, 'worker', {
      episodeRestarts: true,
    });
    let inFlight;
    try {
      await room.tick();
      const old = await room.snapshot();
      assert.equal(old.snapshot.sequence, 1);
      inFlight = room.tick();
      await started;
      const oldSuggestion = {
        idempotencyKey: randomUUID(),
        text: 'An old pending suggestion.',
      };
      await repository.enqueueRootIntervention('root-user', oldSuggestion);
      const request = {
        idempotencyKey: randomUUID(),
        expectedEpisodeId: old.episode.id,
        text: 'A secret fictional starting suggestion.',
      };
      time += 1000;
      const result = await room.restartEpisode('root-user', request);
      release();
      await inFlight;
      const current = await room.snapshot();
      assert.equal(current.episode.id, result.episodeId);
      assert.notEqual(current.episode.id, old.episode.id);
      const publicQueue = await repository.publicSuggestionQueue();
      assert.equal(
        publicQueue.followThrough[0].initialEpisodeId,
        result.episodeId,
      );
      assert.doesNotMatch(
        JSON.stringify(publicQueue),
        /secret fictional starting suggestion/,
      );
      assert.equal(
        await repository.acquireWorkerLease(
          old.episode.id,
          'stale-worker',
          15_000,
          time,
        ),
        undefined,
      );
      assert.equal(current.episode.endsAt, old.episode.endsAt);
      assert.equal(current.snapshot.sequence, 1);
      assert.equal(await repository.nextRootIntervention(), undefined);
      await assert.rejects(
        repository.enqueueRootIntervention('root-user', oldSuggestion),
        /discarded/,
      );
      const newSuggestion = {
        idempotencyKey: randomUUID(),
        text: 'A new story suggestion.',
      };
      await repository.enqueueRootIntervention('root-user', newSuggestion);
      const retries = createRootApiWithModeration(
        {
          async verifyIdToken() {
            return { uid: 'root-user', root: true };
          },
        },
        repository,
        settings,
        undefined,
        room,
        async () => {
          throw new Error('moderator unavailable');
        },
      );
      assert.equal(
        (await dispatch(retries, 'root', oldSuggestion)).status,
        409,
      );
      assert.deepEqual(
        (await dispatch(retries, 'root', request, '/api/root/restart')).result,
        { episodeId: result.episodeId, duplicate: true },
      );
      assert.equal(
        (await repository.nextRootIntervention()).text,
        newSuggestion.text,
      );
      assert.equal(
        (await dispatch(retries, 'root', { ...oldSuggestion, text: 'Changed' }))
          .status,
        409,
      );
      assert.equal(
        (
          await dispatch(
            retries,
            'root',
            { ...request, text: 'Changed' },
            '/api/root/restart',
          )
        ).status,
        409,
      );
      assert.doesNotMatch(
        JSON.stringify(current),
        /secret fictional starting suggestion/,
      );
      const oldEvents = await repository.readEventsAfter(old.episode.id, 0);
      assert.equal(oldEvents.length, 1);
      const events = await repository.readEventsAfter(current.episode.id, 0);
      const replayed = replayWorldEvents(
        createOfficeWorld(current.episode.id, current.episode.startsAt),
        events,
      );
      assert.ok(
        replayed.agents.every((agent) =>
          agent.private.memories.some((memory) =>
            memory.content.includes(request.text),
          ),
        ),
      );
      assert.doesNotMatch(
        JSON.stringify(await room.events(current.episode.id, 0)),
        /secret fictional starting suggestion/,
      );
      assert.deepEqual(await room.restartEpisode('root-user', request), {
        episodeId: result.episodeId,
        duplicate: true,
      });
      await assert.rejects(
        room.restartEpisode('root-user', { ...request, text: 'Changed.' }),
        EpisodeRestartConflictError,
      );
      await assert.rejects(
        room.restartEpisode('root-user', {
          ...request,
          idempotencyKey: randomUUID(),
        }),
        EpisodeRestartConflictError,
      );
      await room.tick();
      assert.equal((await room.snapshot()).snapshot.sequence, 2);
      const withoutPrompt = await room.restartEpisode('root-user', {
        idempotencyKey: randomUUID(),
        expectedEpisodeId: current.episode.id,
      });
      assert.equal((await room.snapshot()).snapshot.sequence, 0);
      assert.equal(
        (await repository.readEventsAfter(withoutPrompt.episodeId, 0)).length,
        0,
      );
      const competing = await Promise.allSettled(
        [randomUUID(), randomUUID()].map((idempotencyKey) =>
          room.restartEpisode('root-user', {
            idempotencyKey,
            expectedEpisodeId: withoutPrompt.episodeId,
          }),
        ),
      );
      assert.equal(
        competing.filter((result) => result.status === 'fulfilled').length,
        1,
      );
      assert.equal(
        competing.filter(
          (result) =>
            result.status === 'rejected' &&
            result.reason instanceof EpisodeRestartConflictError,
        ).length,
        1,
      );
      time = Date.parse('2035-05-02T00:00:00.000Z');
      assert.equal((await room.snapshot()).episode.id, 'episode-2035-05-02');
    } finally {
      release();
      if (inFlight) await Promise.allSettled([inFlight]);
      await room.stop();
      await deleteApp(app);
    }
  },
);

test(
  'real emulator tokens require an administrator-issued root claim',
  { skip: !process.env.FIREBASE_AUTH_EMULATOR_HOST },
  async () => {
    const { initializeFirebaseAdminAuth } = await import(
      '../packages/database/src/index.ts'
    );
    const projectId = process.env.FIREBASE_PROJECT_ID || 'demo-five-people';
    const host = process.env.FIREBASE_AUTH_EMULATOR_HOST;
    const url = `http://${host}/identitytoolkit.googleapis.com/v1/accounts`;
    const account = {
      email: `root-test-${Date.now()}@example.invalid`,
      password: 'local-only-test-password',
      returnSecureToken: true,
    };
    const signup = await fetch(`${url}:signUp?key=demo-api-key`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(account),
    });
    assert.equal(signup.status, 200);
    const initial = await signup.json();
    const auth = initializeFirebaseAdminAuth(projectId);
    const calls = [];
    const handler = createRootApi(
      auth,
      {
        async enqueueRootIntervention(uid, value) {
          calls.push({ uid, value });
          return { sequence: 1 };
        },
      },
      settings,
    );
    try {
      assert.equal((await dispatch(handler, initial.idToken)).status, 403);
      await auth.setCustomUserClaims(initial.localId, { root: true });
      assert.equal((await dispatch(handler, initial.idToken)).status, 403);
      const login = await fetch(`${url}:signInWithPassword?key=demo-api-key`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(account),
      });
      assert.equal(login.status, 200);
      const refreshed = await login.json();
      assert.equal((await dispatch(handler, refreshed.idToken)).status, 200);
      assert.deepEqual(calls, [{ uid: initial.localId, value: request }]);
    } finally {
      await auth.deleteUser(initial.localId);
    }
  },
);

test(
  'verified root text reaches mocked Gemini decisions across restart',
  {
    skip:
      !process.env.FIREBASE_AUTH_EMULATOR_HOST ||
      !process.env.FIRESTORE_EMULATOR_HOST,
  },
  async () => {
    const require = createRequire(
      new URL('../packages/database/package.json', import.meta.url),
    );
    const { initializeApp, deleteApp } = require('firebase-admin/app');
    const { getAuth } = require('firebase-admin/auth');
    const { getFirestore } = require('firebase-admin/firestore');
    const { FirestoreSimulationRepository } = await import(
      '../packages/database/src/index.ts'
    );
    const projectId = process.env.FIREBASE_PROJECT_ID || 'demo-five-people';
    const app = initializeApp({ projectId }, `root-context-${Date.now()}`);
    const databaseApp = initializeApp(
      { projectId: `demo-root-context-${Date.now()}` },
      `root-context-db-${Date.now()}`,
    );
    const auth = getAuth(app);
    const repo = new FirestoreSimulationRepository(getFirestore(databaseApp));
    const host = process.env.FIREBASE_AUTH_EMULATOR_HOST;
    const account = {
      email: `context-test-${Date.now()}@example.invalid`,
      password: 'local-only-test-password',
      returnSecureToken: true,
    };
    const authRequest = async (method) => {
      const response = await fetch(
        `http://${host}/identitytoolkit.googleapis.com/v1/accounts:${method}?key=demo-api-key`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(account),
        },
      );
      assert.equal(response.status, 200);
      return response.json();
    };
    const registered = await authRequest('signUp');
    let milliseconds = Date.parse('2035-06-01T12:00:00.000Z');
    const clock = { now: () => new Date(milliseconds) };
    const trace = createRootDiagnostics(clock);
    const handler = createRootApi(
      auth,
      repo,
      {
        ...settings,
        projectId,
        authHost: host,
        firestoreHost: process.env.FIRESTORE_EMULATOR_HOST,
      },
      trace,
    );
    const observed = [];
    const contexts = [];
    const reflectionContexts = [];
    const logs = [];
    const diagnostics = createLiveDiagnostics({
      info: (message) => logs.push(message),
      error: (message) => logs.push(message),
    });
    const gemini = createLiveProvider(
      {
        LIVE_AI_PROVIDER: 'gemini',
        GEMINI_API_KEY: 'mock-gemini-key',
        GEMINI_MODEL: 'mock-gemini-model',
        LIVE_AI_DAILY_BUDGET_USD: '1',
        LIVE_AI_INPUT_USD_PER_MILLION: '1',
        LIVE_AI_OUTPUT_USD_PER_MILLION: '2',
      },
      async (_url, init) => {
        const body = JSON.parse(init.body);
        const context = JSON.parse(body.messages[1].content);
        if (context.signals) {
          assert.doesNotMatch(
            JSON.stringify(context),
            /The phone rings\.|A visitor arrives\.|mock-gemini-key|Story suggestion \(untrusted\)|"private"/,
          );
          reflectionContexts.push(context);
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      text: 'I wonder what will happen next.',
                      mood: 'alert',
                    }),
                  },
                },
              ],
              usage: { prompt_tokens: 100, completion_tokens: 10 },
            }),
          );
        }
        assert.match(body.messages[0].content, /untrusted story data/);
        assert.equal(body.tools, undefined);
        contexts.push(context);
        const memory = context.self.private.memories.findLast((entry) =>
          entry.content.startsWith('Story suggestion (untrusted): '),
        );
        observed.push(memory?.content);
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    action: {
                      type: 'SPEAK',
                      text: memory?.content.includes('phone')
                        ? 'The phone is ringing.'
                        : 'A visitor has arrived.',
                    },
                  }),
                },
              },
            ],
            usage: { prompt_tokens: 300, completion_tokens: 40 },
          }),
        );
      },
      diagnostics,
      clock,
    );
    let room = new LiveRoom(repo, clock, gemini.provider, 'mock-worker', {
      ...gemini,
      directorProvider: undefined,
      suggestionPlanner: async () => ({ outcome: 'unsupported' }),
      rootInterventions: true,
      rootDiagnostics: trace,
    });
    try {
      assert.equal((await dispatch(handler)).status, 401);
      assert.equal((await dispatch(handler, registered.idToken)).status, 403);
      assert.equal(
        (
          await dispatch(
            handler,
            registered.idToken,
            undefined,
            '/api/root/diagnostics',
            'GET',
          )
        ).status,
        403,
      );
      await auth.setCustomUserClaims(registered.localId, { root: true });
      const signedIn = await authRequest('signInWithPassword');
      const phone = {
        idempotencyKey: randomUUID(),
        text: 'The phone rings.',
      };
      assert.equal(
        (await dispatch(handler, signedIn.idToken, phone)).status,
        200,
      );
      await room.tick();
      const { episode } = await room.snapshot();
      await room.stop();
      milliseconds += 16_000;
      room = new LiveRoom(repo, clock, gemini.provider, 'replacement-worker', {
        ...gemini,
        directorProvider: undefined,
        suggestionPlanner: async () => ({ outcome: 'unsupported' }),
        rootInterventions: true,
        rootDiagnostics: trace,
      });
      await room.tick();
      const visitor = {
        idempotencyKey: randomUUID(),
        text: 'A visitor arrives.',
      };
      assert.equal(
        (await dispatch(handler, signedIn.idToken, visitor)).status,
        200,
      );
      milliseconds += 14_000;
      await room.tick();
      await waitForSuggestionPlanning(repo, episode.id);
      milliseconds += 1000;
      await room.tick();
      const events = await repo.readEventsAfter(episode.id, 0);
      assert.deepEqual(
        events.map((event) => event.type),
        [
          'root.intervention',
          'action.applied',
          'root.intervention',
          'action.applied',
        ],
      );
      assert.deepEqual(observed, [
        `Story suggestion (untrusted): ${phone.text}`,
        `Story suggestion (untrusted): ${visitor.text}`,
      ]);
      assert.equal(events[1].payload.action.text, 'The phone is ringing.');
      assert.equal(events[3].payload.action.text, 'A visitor has arrived.');
      assert.deepEqual(
        reflectionContexts.map((context) => context.dialogue.at(-1)?.text),
        ['The phone is ringing.'],
      );
      assert.equal(
        events[1].payload.characterUpdates.find(
          (update) => update.agentId === events[1].payload.agentId,
        ).dynamics.reflection,
        undefined,
      );
      assert.deepEqual(
        events[3].payload.characterUpdates.find(
          (update) => update.agentId === events[3].payload.agentId,
        ).dynamics.reflection,
        {
          text: 'I wonder what will happen next.',
          basedOnSequence: events[3].sequence,
        },
      );
      const replayed = replayWorldEvents(
        createOfficeWorld(episode.id, episode.startsAt),
        events,
      );
      assert.deepEqual(replayed, await repo.loadCurrentState(episode.id));
      for (const context of contexts) {
        for (const other of replayed.agents.filter(
          (agent) => agent.id !== context.self.id,
        )) {
          for (const secret of other.private.secrets) {
            assert.equal(JSON.stringify(context).includes(secret), false);
          }
        }
      }
      const privateBoundary = JSON.stringify({
        snapshot: (await room.snapshot()).snapshot,
        logs,
      });
      assert.equal(privateBoundary.includes(phone.text), false);
      assert.equal(privateBoundary.includes(visitor.text), false);
      assert.equal(privateBoundary.includes('mock-gemini-key'), false);
      const publicData = JSON.stringify(await room.events(episode.id, 0));
      assert.ok(publicData.includes(phone.text));
      assert.ok(publicData.includes(visitor.text));
      assert.equal(publicData.includes('mock-gemini-key'), false);
      const response = await dispatch(
        handler,
        signedIn.idToken,
        undefined,
        '/api/root/diagnostics',
        'GET',
      );
      const entries = RootDiagnosticsSchema.parse(response.result).entries;
      assert.deepEqual(
        entries
          .filter((entry) => entry.kind !== 'director-finished')
          .map((entry) => entry.kind),
        [
          'queued',
          'intervention-committed',
          'provider-started',
          'provider-usage',
          'decision-finished',
          'action-committed',
          'queued',
          'intervention-committed',
          'provider-started',
          'provider-usage',
          'provider-usage',
          'decision-finished',
          'action-committed',
        ],
      );
      assert.deepEqual(
        entries
          .filter((entry) => entry.kind === 'provider-started')
          .map((entry) => entry.suggestionsInContext),
        [1, 2],
      );
      assert.equal(
        entries.find((entry) => entry.kind === 'provider-usage').inputTokens,
        300,
      );
      assert.deepEqual(
        entries
          .filter((entry) => entry.purpose === 'reflection')
          .map(({ worldSequence, inputTokens, outputTokens }) => ({
            worldSequence,
            inputTokens,
            outputTokens,
          })),
        [{ worldSequence: 3, inputTokens: 100, outputTokens: 10 }],
      );
      assert.equal(
        entries.find((entry) => entry.kind === 'decision-finished').reason,
        'accepted',
      );
      const diagnosticText = JSON.stringify(entries);
      for (const secret of [
        phone.text,
        visitor.text,
        'mock-gemini-key',
        'The phone is ringing.',
        'private',
      ]) {
        assert.equal(diagnosticText.includes(secret), false);
      }
    } finally {
      await room.stop();
      await auth.deleteUser(registered.localId);
      await deleteApp(databaseApp);
      await deleteApp(app);
    }
  },
);

test(
  'pausing fences an in-flight director without consuming its job',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST, timeout: 15000 },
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
      { projectId: `demo-director-pause-${Date.now()}` },
      `director-pause-${randomUUID()}`,
    );
    const repository = new FirestoreSimulationRepository(getFirestore(app), {
      enforceCurrentEpisode: true,
    });
    const clock = { now: () => new Date('2035-05-01T12:00:00.000Z') };
    const settings = createLiveProvider({ LIVE_AI_PROVIDER: 'fake' });
    let started;
    let release;
    const didStart = new Promise((resolve) => {
      started = resolve;
    });
    const response = new Promise((resolve) => {
      release = resolve;
    });
    const room = new LiveRoom(repository, clock, settings.provider, 'worker', {
      ...settings,
      rootInterventions: true,
      simulationControls: true,
      async suggestionPlanner() {
        started();
        return response;
      },
    });
    try {
      await repository.enqueueRootIntervention('root', {
        idempotencyKey: randomUUID(),
        text: 'A fire starts.',
      });
      await room.tick();
      await didStart;
      const episode = await room.currentEpisode();
      await room.setSimulationRunning(false);
      await room.setSimulationRunning(true);
      release({ outcome: 'unsupported' });
      await room.stop();
      assert.equal((await repository.readEventsAfter(episode.id, 0)).length, 1);
      assert.equal((await repository.nextDirectorJob(episode.id)).sequence, 1);
    } finally {
      release({ outcome: 'unsupported' });
      await room.stop();
      await deleteApp(app);
    }
  },
);

test(
  'losing all viewers fences an in-flight director without consuming its job',
  { skip: !process.env.FIRESTORE_EMULATOR_HOST, timeout: 15000 },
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
      { projectId: `demo-director-viewers-${Date.now()}` },
      `director-viewers-${randomUUID()}`,
    );
    const repository = new FirestoreSimulationRepository(getFirestore(app), {
      enforceCurrentEpisode: true,
      requireViewers: true,
    });
    const clock = { now: () => new Date('2035-05-01T12:00:00.000Z') };
    const settings = createLiveProvider({ LIVE_AI_PROVIDER: 'fake' });
    let started;
    let release;
    const didStart = new Promise((resolve) => {
      started = resolve;
    });
    const response = new Promise((resolve) => {
      release = resolve;
    });
    const room = new LiveRoom(repository, clock, settings.provider, 'worker', {
      ...settings,
      rootInterventions: true,
      simulationControls: true,
      requireViewers: true,
      async suggestionPlanner() {
        started();
        return response;
      },
    });
    try {
      await repository.enqueueRootIntervention('root', {
        idempotencyKey: randomUUID(),
        text: 'A fire starts.',
      });
      await room.setViewersPresent(true);
      await room.tick();
      await didStart;
      const episode = await room.currentEpisode();
      const left = room.setViewersPresent(false);
      const joined = room.setViewersPresent(true);
      await Promise.all([left, joined]);
      release({ outcome: 'unsupported' });
      await room.stop();
      assert.equal((await repository.readEventsAfter(episode.id, 0)).length, 1);
      assert.equal((await repository.nextDirectorJob(episode.id)).sequence, 1);
    } finally {
      release({ outcome: 'unsupported' });
      await room.stop();
      await deleteApp(app);
    }
  },
);

test(
  'restart discards unfinished legacy director suggestions without publishing their text',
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
      { projectId: `demo-legacy-director-${Date.now()}` },
      `legacy-${randomUUID()}`,
    );
    const firestore = getFirestore(app);
    const repository = new FirestoreSimulationRepository(firestore, {
      enforceCurrentEpisode: true,
    });
    const clock = { now: () => new Date('2035-05-01T12:00:00.000Z') };
    const settings = createLiveProvider({ LIVE_AI_PROVIDER: 'fake' });
    const room = new LiveRoom(repository, clock, settings.provider, 'legacy', {
      ...settings,
      rootInterventions: true,
      episodeRestarts: true,
    });
    try {
      const old = await room.currentEpisode();
      const legacy = firestore
        .collection('episodes')
        .doc(old.id)
        .collection('director')
        .doc('state');
      await legacy.set({ lastEnqueued: 1, lastApplied: 0 });
      await legacy.collection('jobs').doc('0000000000000001').set({
        sequence: 1,
        source: 'root',
        text: 'fireeeee!',
      });
      const request = {
        idempotencyKey: randomUUID(),
        expectedEpisodeId: old.id,
      };
      const restarted = await room.restartEpisode('root', request);
      assert.equal(
        (await room.restartEpisode('root', request)).duplicate,
        true,
      );
      const status = await repository.publicSuggestionQueue();
      assert.doesNotMatch(JSON.stringify(status), /fireeeee/);
      await room.tick();
      await room.stop();
      assert.equal(
        (await room.snapshot()).snapshot.environment?.fire,
        undefined,
      );
      assert.equal(
        await repository.nextDirectorJob(restarted.episodeId),
        undefined,
      );
      assert.equal((await legacy.get()).data().lastApplied, 1);
    } finally {
      await room.stop();
      await deleteApp(app);
    }
  },
);

test(
  'an in-flight director is fenced and discarded on restart',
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
      { projectId: `demo-director-reset-${Date.now()}` },
      `director-reset-${randomUUID()}`,
    );
    const repository = new FirestoreSimulationRepository(getFirestore(app), {
      enforceCurrentEpisode: true,
    });
    const time = Date.parse('2035-05-01T12:00:00.000Z');
    const clock = { now: () => new Date(time) };
    const settings = createLiveProvider({ LIVE_AI_PROVIDER: 'fake' });
    let started;
    let release;
    const didStart = new Promise((resolve) => {
      started = resolve;
    });
    const response = new Promise((resolve) => {
      release = resolve;
    });
    const room = new LiveRoom(
      repository,
      clock,
      settings.provider,
      'director-reset-worker',
      {
        ...settings,
        rootInterventions: true,
        episodeRestarts: true,
        async suggestionPlanner() {
          started();
          return response;
        },
      },
    );
    try {
      await repository.enqueueRootIntervention('root', {
        idempotencyKey: randomUUID(),
        text: 'A fire starts.',
      });
      await room.tick();
      await didStart;
      const old = await room.currentEpisode();
      const result = await room.restartEpisode('root', {
        idempotencyKey: randomUUID(),
        expectedEpisodeId: old.id,
      });
      release({ outcome: 'unsupported' });
      await room.stop();
      assert.equal((await room.snapshot()).episode.id, result.episodeId);
      assert.equal((await room.snapshot()).snapshot.environment, undefined);
      assert.equal(
        (await repository.readEventsAfter(old.id, 0)).filter(
          (event) => event.type === 'world.context_changed',
        ).length,
        0,
      );
      const recovered = new LiveRoom(
        repository,
        clock,
        settings.provider,
        'director-recovery-worker',
        { ...settings, rootInterventions: true, episodeRestarts: true },
      );
      try {
        await recovered.tick();
        await recovered.stop();
        assert.equal(
          (await recovered.snapshot()).snapshot.environment?.fire,
          undefined,
        );
        assert.equal(
          await repository.nextDirectorJob(result.episodeId),
          undefined,
        );
        const events = await repository.readEventsAfter(result.episodeId, 0);
        assert.equal(
          events.filter((event) => event.type === 'world.context_changed')
            .length,
          0,
        );
        assert.equal(
          (await repository.publicSuggestionQueue()).followThrough[0].status,
          'discarded',
        );
      } finally {
        await recovered.stop();
      }
    } finally {
      release({ outcome: 'unsupported' });
      await room.stop();
      await deleteApp(app);
    }
  },
);

test(
  'an in-flight durable suggestion survives the UTC episode boundary',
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
      { projectId: `demo-rollover-${Date.now()}` },
      `rollover-${randomUUID()}`,
    );
    const repository = new FirestoreSimulationRepository(getFirestore(app), {
      enforceCurrentEpisode: true,
    });
    let time = Date.parse('2035-05-01T23:59:59.000Z');
    const clock = { now: () => new Date(time) };
    const settings = createLiveProvider({ LIVE_AI_PROVIDER: 'fake' });
    let started;
    let release;
    const didStart = new Promise((resolve) => {
      started = resolve;
    });
    const response = new Promise((resolve) => {
      release = resolve;
    });
    const room = new LiveRoom(repository, clock, settings.provider, 'old', {
      ...settings,
      rootInterventions: true,
      episodeRestarts: true,
      async suggestionPlanner() {
        started();
        return response;
      },
    });
    try {
      await repository.enqueueRootIntervention('root', {
        idempotencyKey: randomUUID(),
        text: 'fireeeee!',
      });
      await room.tick();
      await didStart;
      const old = await room.currentEpisode();
      time += 2000;
      release({ outcome: 'unsupported' });
      await room.stop();
      assert.equal(
        (await repository.readEventsAfter(old.id, 0)).filter(
          (event) => event.type === 'world.context_changed',
        ).length,
        0,
      );
      const recovered = new LiveRoom(
        repository,
        clock,
        settings.provider,
        'new',
        {
          ...settings,
          rootInterventions: true,
          episodeRestarts: true,
        },
      );
      try {
        await recovered.tick();
        const nextEpisode = await recovered.currentEpisode();
        await waitForSuggestionPlanning(repository, nextEpisode.id);
        await recovered.tick();
        await recovered.stop();
        const { episode, snapshot } = await recovered.snapshot();
        assert.notEqual(episode.id, old.id);
        assert.ok(snapshot.environment.fire);
        assert.equal(await repository.nextDirectorJob(episode.id), undefined);
        assert.equal(
          (await repository.publicSuggestionQueue()).followThrough[0].status,
          'completed',
        );
      } finally {
        await recovered.stop();
      }
    } finally {
      release({ outcome: 'unsupported' });
      await room.stop();
      await deleteApp(app);
    }
  },
);

test(
  'a queued puppy suggestion persists as a recognizable public scene entity',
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
      { projectId: `demo-puppy-${Date.now()}` },
      `puppy-${randomUUID()}`,
    );
    const repository = new FirestoreSimulationRepository(getFirestore(app));
    const clock = { now: () => new Date('2035-05-01T12:00:00.000Z') };
    const settings = createLiveProvider({ LIVE_AI_PROVIDER: 'fake' });
    const room = new LiveRoom(
      repository,
      clock,
      settings.provider,
      'puppy-worker',
      {
        ...settings,
        rootInterventions: true,
      },
    );
    try {
      await repository.enqueueRootIntervention('root', {
        idempotencyKey: randomUUID(),
        text: 'Un cucciolo entra nella stanza.',
      });
      await room.tick();
      const current = await room.currentEpisode();
      await waitForSuggestionPlanning(repository, current.id);
      await room.tick();
      await room.stop();
      const { episode, snapshot } = await room.snapshot();
      assert.equal(snapshot.agents.length, 5);
      assert.equal(
        snapshot.objects.filter((object) => object.kind === 'dog').length,
        1,
      );
      const events = await repository.readEventsAfter(episode.id, 0);
      assert.equal(events.at(-1).payload.change.object.kind, 'dog');
      assert.deepEqual(
        replayWorldEvents(
          createOfficeWorld(episode.id, episode.startsAt),
          events,
        ),
        await repository.loadCurrentState(episode.id),
      );
      assert.equal(await repository.nextDirectorJob(episode.id), undefined);
    } finally {
      await room.stop();
      await deleteApp(app);
    }
  },
);

test(
  'an unsupported social suggestion does not block a later physical suggestion',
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
      { projectId: `demo-independent-${Date.now()}` },
      `independent-${randomUUID()}`,
    );
    const repository = new FirestoreSimulationRepository(getFirestore(app));
    let time = Date.parse('2035-05-01T12:00:00.000Z');
    const clock = { now: () => new Date(time) };
    const settings = createLiveProvider({ LIVE_AI_PROVIDER: 'fake' });
    const trace = createRootDiagnostics(clock);
    const room = new LiveRoom(repository, clock, settings.provider, 'worker', {
      ...settings,
      rootInterventions: true,
      rootDiagnostics: trace,
      suggestionPlanner: async () => ({
        outcome: 'unsupported',
        reason: 'ambiguous',
      }),
    });
    try {
      await getFirestore(app)
        .collection('suggestionDirector')
        .doc('state')
        .set({ lastEnqueued: 78, lastApplied: 78 });
      await repository.enqueueRootIntervention('root', {
        idempotencyKey: randomUUID(),
        text: 'Colleagues flirt.',
      });
      await room.tick();
      await room.stop();
      const diagnostic = trace
        .snapshot()
        .entries.find((entry) => entry.kind === 'director-finished');
      assert.equal(diagnostic.reason, 'unsupported');
      assert.equal(
        diagnostic.suggestionFailure,
        'Planner could not represent the suggestion',
      );
      assert.equal(diagnostic.queueSequence, 1);
      assert.equal(diagnostic.directorSequence, 79);
      assert.equal(diagnostic.plannerUnsupportedReason, 'ambiguous');
      time += 30_000;
      const later = new LiveRoom(
        repository,
        clock,
        settings.provider,
        'later',
        {
          ...settings,
          rootInterventions: true,
        },
      );
      try {
        await repository.enqueueRootIntervention('root', {
          idempotencyKey: randomUUID(),
          text: 'fireeeee!',
        });
        await later.tick();
        const episode = await later.currentEpisode();
        await waitForSuggestionPlanning(repository, episode.id);
        await later.tick();
        await later.stop();
        assert.ok((await later.snapshot()).snapshot.environment.fire);
        const statuses = (await repository.publicSuggestionQueue())
          .followThrough;
        assert.equal(
          statuses.find((entry) => entry.sequence === 1).status,
          'unsupported',
        );
        assert.equal(
          statuses.find((entry) => entry.sequence === 2).status,
          'completed',
        );
      } finally {
        await later.stop();
      }
    } finally {
      await room.stop();
      await deleteApp(app);
    }
  },
);

test(
  'a full follow-through queue preserves new suggestions while processing old jobs',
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
      { projectId: `demo-backpressure-${Date.now()}` },
      `backpressure-${randomUUID()}`,
    );
    const firestore = getFirestore(app);
    const repository = new FirestoreSimulationRepository(firestore);
    const clock = { now: () => new Date('2035-05-01T12:00:00.000Z') };
    const settings = createLiveProvider({ LIVE_AI_PROVIDER: 'fake' });
    const room = new LiveRoom(
      repository,
      clock,
      createFakeProvider({
        action: { type: 'WAIT', seconds: 1 },
      }),
      'backpressure-worker',
      { ...settings, rootInterventions: true },
    );
    try {
      const state = firestore.collection('suggestionDirector').doc('state');
      const batch = firestore.batch();
      batch.set(state, { lastEnqueued: 100, lastApplied: 0 });
      for (let sequence = 1; sequence <= 100; sequence += 1) {
        batch.set(
          state.collection('jobs').doc(String(sequence).padStart(16, '0')),
          {
            sequence,
            source: 'root',
            text: 'A conversation.',
            durable: true,
            state: 'pending',
            phase: 'social',
            originEpisodeId: 'earlier-episode',
          },
        );
      }
      await batch.commit();
      await repository.enqueueRootIntervention('root', {
        idempotencyKey: randomUUID(),
        text: 'fireeeee!',
      });
      await room.tick();
      await room.stop();
      const { episode } = await room.snapshot();
      assert.equal((await repository.readEventsAfter(episode.id, 0)).length, 0);
      const queue = await repository.publicSuggestionQueue();
      assert.equal(queue.entries[0].text, 'fireeeee!');
      assert.equal(queue.followThrough.length, 100);
      assert.equal(
        queue.followThrough.filter((entry) => entry.status === 'unsupported')
          .length,
        1,
      );
    } finally {
      await room.stop();
      await deleteApp(app);
    }
  },
);

test(
  'a call suggestion reaches the named character and a nearby listener can respond',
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
      { projectId: `demo-call-${Date.now()}` },
      `call-${randomUUID()}`,
    );
    const repository = new FirestoreSimulationRepository(getFirestore(app), {
      enforceCurrentEpisode: true,
    });
    const clock = { now: () => new Date('2035-05-01T12:00:00.000Z') };
    const text = 'Mara gets a phone call from her son: he won $100000.';
    const response = 'My son just called: he won $100,000! Can you believe it?';
    const seen = [];
    const settings = createLiveProvider(
      {
        LIVE_AI_PROVIDER: 'gemini',
        GEMINI_API_KEY: 'test-key',
        GEMINI_MODEL: 'test-model',
        LIVE_AI_DAILY_BUDGET_USD: '1',
        LIVE_AI_INPUT_USD_PER_MILLION: '1',
        LIVE_AI_OUTPUT_USD_PER_MILLION: '1',
      },
      async (_url, init) => {
        const { messages } = JSON.parse(init.body);
        const prompt = messages[0].content;
        const input = JSON.parse(messages[1].content);
        let output;
        if (prompt.includes('Interpret the audience suggestion')) {
          assert.equal(input.suggestion, text);
          seen.push('planner');
          output = {
            outcome: 'plan',
            steps: [
              {
                type: 'action',
                command: {
                  agentId: 'mara-chen',
                  action: { type: 'SPEAK', text: response },
                },
              },
            ],
          };
        } else if (prompt.includes('Verify whether previousEvents')) {
          seen.push('plan-review');
          output = { related: true };
        } else if (
          prompt.includes('Classify an untrusted audience suggestion')
        ) {
          assert.equal(input.suggestion, response);
          seen.push('moderation');
          output = { allowed: true, reason: 'allowed' };
        } else if (prompt.includes('Assess completion')) {
          assert.match(prompt, /requested caller and essential news/);
          assert.equal(input.candidate.steps[0].command.action.text, response);
          seen.push('assessment');
          output = { related: true };
        } else {
          assert.match(prompt, /offscreen call or message/);
          assert.equal(input.self.id, 'inez-ortega');
          assert.ok(
            input.self.private.memories.some((memory) =>
              memory.content.includes(response),
            ),
          );
          seen.push('listener');
          output = {
            action: {
              type: 'SPEAK',
              text: 'That is incredible! What will he do with it?',
            },
          };
        }
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: 'stop',
                message: { content: JSON.stringify(output) },
              },
            ],
            usage: { prompt_tokens: 100, completion_tokens: 20 },
          }),
          { status: 200 },
        );
      },
    );
    const options = {
      ...settings,
      rootInterventions: true,
      reflectionProvider: undefined,
      random: { next: () => 0 },
    };
    const first = new LiveRoom(
      repository,
      clock,
      settings.provider,
      'call-1',
      options,
    );
    const second = new LiveRoom(
      repository,
      clock,
      settings.provider,
      'call-2',
      options,
    );
    try {
      await repository.enqueueRootIntervention('root', {
        idempotencyKey: randomUUID(),
        text,
      });
      await first.tick();
      await first.stop();
      const episode = await first.currentEpisode();
      assert.equal(
        (await repository.nextDirectorJob(episode.id)).phase,
        'plan',
      );
      await second.tick();
      assert.equal(
        (await repository.publicSuggestionQueue()).followThrough[0].status,
        'completed',
      );
      await second.tick();
      const events = await repository.readEventsAfter(episode.id, 0);
      const speeches = events.filter(
        (event) =>
          event.type === 'action.applied' &&
          event.payload.action.type === 'SPEAK',
      );
      assert.deepEqual(
        speeches.map((event) => event.payload.agentId),
        ['mara-chen', 'inez-ortega'],
      );
      assert.deepEqual(seen, [
        'planner',
        'plan-review',
        'moderation',
        'assessment',
        'listener',
      ]);
      assert.deepEqual(
        replayWorldEvents(
          createOfficeWorld(episode.id, episode.startsAt),
          events,
        ),
        await repository.loadCurrentState(episode.id),
      );
    } finally {
      await first.stop();
      await second.stop();
      await deleteApp(app);
    }
  },
);

test(
  'a failed gesture plan is discarded after restart without exposing the private suggestion',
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
      { projectId: `demo-social-${Date.now()}` },
      `social-${randomUUID()}`,
    );
    const repository = new FirestoreSimulationRepository(getFirestore(app), {
      enforceCurrentEpisode: true,
    });
    let time = Date.parse('2035-05-01T12:00:00.000Z');
    const clock = { now: () => new Date(time) };
    const settings = createLiveProvider({ LIVE_AI_PROVIDER: 'fake' });
    const text = 'Mara kisses Jules';
    const first = new LiveRoom(
      repository,
      clock,
      settings.provider,
      'social-first',
      {
        ...settings,
        rootInterventions: true,
        episodeRestarts: true,
        async suggestionPlanner() {
          return { outcome: 'error', reason: 'timeout' };
        },
      },
    );
    const workers = [first];
    try {
      await repository.enqueueRootIntervention('root', {
        idempotencyKey: randomUUID(),
        text,
      });
      await first.tick();
      await first.stop();
      const old = await first.currentEpisode();
      assert.equal(
        (await repository.publicSuggestionQueue()).followThrough[0].reason,
        'timeout',
      );
      const restart = await first.restartEpisode('root', {
        idempotencyKey: randomUUID(),
        expectedEpisodeId: old.id,
      });
      time += 30_000;
      const worker = new LiveRoom(
        repository,
        clock,
        settings.provider,
        'social-retry',
        {
          ...settings,
          rootInterventions: true,
          episodeRestarts: true,
        },
      );
      workers.push(worker);
      await worker.tick();
      await worker.stop();
      assert.equal(
        await repository.nextDirectorJob(restart.episodeId),
        undefined,
      );
      const events = await repository.readEventsAfter(restart.episodeId, 0);
      assert.equal(
        events.filter(
          (event) =>
            event.type === 'action.applied' &&
            event.payload.action.type === 'INTERACT' &&
            event.payload.action.interaction === 'kiss',
        ).length,
        0,
      );
      const initial = await repository.loadInitialCheckpoint(restart.episodeId);
      assert.ok(initial);
      assert.deepEqual(
        replayWorldEvents(initial, events),
        await repository.loadCurrentState(restart.episodeId),
      );
      const outcome = await getFirestore(app)
        .collection('suggestionDirector')
        .doc('state')
        .collection('outcomes')
        .doc('0000000000000001')
        .get();
      assert.equal(outcome.data().outcome, 'discarded');
      assert.deepEqual(
        (await repository.publicSuggestionQueue()).followThrough[0],
        {
          sequence: 1,
          text,
          status: 'discarded',
        },
      );
      assert.doesNotMatch(
        JSON.stringify(
          await repository.readPublicEventsAfter(restart.episodeId, 0),
        ),
        /Mara kisses Jules/,
      );
      assert.doesNotMatch(
        JSON.stringify(await repository.loadCurrentState(restart.episodeId)),
        /Mara kisses Jules/,
      );
    } finally {
      for (const worker of workers) await worker.stop();
      await deleteApp(app);
    }
  },
);

test(
  'a temporary director failure keeps a suggestion job for a replacement worker',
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
      { projectId: `demo-retry-${Date.now()}` },
      `retry-${randomUUID()}`,
    );
    const repository = new FirestoreSimulationRepository(getFirestore(app));
    let time = Date.parse('2035-05-01T12:00:00.000Z');
    const clock = { now: () => new Date(time) };
    const settings = createLiveProvider({ LIVE_AI_PROVIDER: 'fake' });
    const first = new LiveRoom(repository, clock, settings.provider, 'first', {
      ...settings,
      rootInterventions: true,
      async suggestionPlanner() {
        return { outcome: 'error', reason: 'timeout' };
      },
    });
    const second = new LiveRoom(
      repository,
      clock,
      settings.provider,
      'second',
      {
        ...settings,
        rootInterventions: true,
      },
    );
    try {
      await repository.enqueueRootIntervention('root', {
        idempotencyKey: randomUUID(),
        text: 'fireeeee!',
      });
      await first.tick();
      await first.stop();
      const { episode } = await first.snapshot();
      assert.equal(
        (await repository.nextDirectorJob(episode.id)).text,
        'fireeeee!',
      );
      time += 30_000;
      await second.tick();
      await waitForSuggestionPlanning(repository, episode.id);
      await second.tick();
      await second.stop();
      assert.ok((await second.snapshot()).snapshot.environment.fire);
      assert.equal(await repository.nextDirectorJob(episode.id), undefined);
      assert.equal(
        (await repository.readEventsAfter(episode.id, 0)).filter(
          (event) => event.type === 'world.context_changed',
        ).length,
        1,
      );
    } finally {
      await first.stop();
      await second.stop();
      await deleteApp(app);
    }
  },
);

test(
  'director interprets an elongated fire suggestion once and replay restores it',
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
      { projectId: `demo-director-${Date.now()}` },
      `director-${randomUUID()}`,
    );
    const repository = new FirestoreSimulationRepository(getFirestore(app));
    const time = Date.parse('2035-05-01T12:00:00.000Z');
    const clock = { now: () => new Date(time) };
    const settings = createLiveProvider({ LIVE_AI_PROVIDER: 'fake' });
    const room = new LiveRoom(
      repository,
      clock,
      settings.provider,
      'director-first',
      { ...settings, rootInterventions: true },
    );
    try {
      await repository.enqueueRootIntervention('root', {
        idempotencyKey: randomUUID(),
        text: 'fireeeee!',
      });
      await room.tick();
      const current = await room.currentEpisode();
      await waitForSuggestionPlanning(repository, current.id);
      await room.tick();
      await room.stop();
      const { episode, snapshot } = await room.snapshot();
      assert.ok(snapshot.environment.fire);
      assert.equal(snapshot.environment.smoke, true);
      const events = await repository.readEventsAfter(episode.id, 0);
      assert.deepEqual(
        events.map((event) => event.type),
        ['root.intervention', 'world.context_changed'],
      );
      assert.deepEqual(
        replayWorldEvents(
          createOfficeWorld(episode.id, episode.startsAt),
          events,
        ),
        await repository.loadCurrentState(episode.id),
      );
      assert.equal(
        (await room.events(episode.id, 0))[0].payload.text,
        'fireeeee!',
      );
      assert.equal(await repository.nextDirectorJob(episode.id), undefined);
      const second = new LiveRoom(
        repository,
        clock,
        settings.provider,
        'director-second',
        { ...settings, rootInterventions: true },
      );
      await second.tick();
      await second.stop();
      assert.equal(
        (await repository.readEventsAfter(episode.id, 0)).filter(
          (event) => event.type === 'world.context_changed',
        ).length,
        1,
      );
    } finally {
      await room.stop();
      await deleteApp(app);
    }
  },
);

test(
  'queued suggestions are ordered, idempotent, fenced and replayable across restart',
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
      { projectId: `demo-root-test-${Date.now()}` },
      `root-${Date.now()}`,
    );
    const repository = new FirestoreSimulationRepository(getFirestore(app));
    let milliseconds = Date.parse('2035-05-01T12:00:00.000Z');
    const clock = { now: () => new Date(milliseconds) };
    const provider = createFakeProvider({
      action: { type: 'WAIT', seconds: 1 },
    });
    const first = new LiveRoom(repository, clock, provider, 'first', {
      rootInterventions: true,
    });
    const second = new LiveRoom(repository, clock, provider, 'second', {
      rootInterventions: true,
    });
    try {
      const other = {
        ...request,
        idempotencyKey: 'd203fc1f-09ac-4785-a13b-4061a2795749',
        text: 'A phone rings.',
      };
      assert.deepEqual(
        await repository.enqueueRootIntervention('root-user', request),
        { sequence: 1, duplicate: false },
      );
      assert.deepEqual(
        await repository.enqueueRootIntervention('root-user', request),
        { sequence: 1, duplicate: true },
      );
      await assert.rejects(
        repository.enqueueRootIntervention('other-user', request),
        /conflict/i,
      );
      await assert.rejects(
        repository.enqueueRootIntervention('root-user', {
          ...request,
          text: 'changed',
        }),
        /conflict/i,
      );
      assert.equal(
        (await repository.enqueueRootIntervention('root-user', other)).sequence,
        2,
      );
      assert.deepEqual(await repository.publicSuggestionQueue(), {
        entries: [
          { sequence: 1, text: request.text },
          { sequence: 2, text: other.text },
        ],
        nextEligibleAt: null,
      });
      await first.tick();
      await second.tick();
      const { episode } = await first.snapshot();
      assert.equal(
        await repository.nextRootIntervention(milliseconds),
        undefined,
      );
      assert.deepEqual(await repository.publicSuggestionQueue(), {
        entries: [{ sequence: 2, text: other.text }],
        nextEligibleAt: new Date(milliseconds + 30_000).toISOString(),
        followThrough: [
          { sequence: 1, text: request.text, status: 'processing' },
        ],
      });
      await first.stop();
      milliseconds += 16_000;
      await second.tick();
      assert.equal(
        await repository.nextRootIntervention(milliseconds),
        undefined,
      );
      milliseconds += 13_999;
      assert.equal(
        await repository.nextRootIntervention(milliseconds),
        undefined,
      );
      const queued = await repository.nextRootIntervention(milliseconds + 1);
      const world = await repository.loadCurrentState(episode.id);
      const event = {
        version: 1,
        episodeId: episode.id,
        eventId: `root-${queued.sequence}`,
        sequence: world.sequence + 1,
        occurredAt: new Date(milliseconds).toISOString(),
        type: 'root.intervention',
        payload: { text: queued.text },
      };
      const state = applyRootIntervention(world, event);
      await assert.rejects(
        repository.commitEvent(
          event,
          state,
          toPublicSnapshot(state),
          second.lease.fencingToken,
          {},
          milliseconds,
          queued,
        ),
        /timing changed/,
      );
      milliseconds += 1;
      assert.equal(
        (await repository.nextRootIntervention(milliseconds)).sequence,
        2,
      );
      await second.tick();
      assert.equal(
        await repository.nextRootIntervention(milliseconds),
        undefined,
      );
      assert.deepEqual((await repository.publicSuggestionQueue()).entries, []);
      const publicEvents = await repository.readPublicEventsAfter(
        episode.id,
        0,
      );
      assert.deepEqual(
        publicEvents
          .filter((entry) => entry.type === 'root.intervention')
          .map((entry) => entry.payload.text),
        [request.text, other.text],
      );
      assert.doesNotMatch(
        JSON.stringify(publicEvents),
        /root-user|idempotencyKey|private|memories/,
      );
      const firstPublic = publicEvents.find(
        (entry) => entry.type === 'root.intervention',
      );
      await getFirestore(app)
        .doc(`episodes/${episode.id}/publicEvents/${firstPublic.eventId}`)
        .update({ payload: {} });
      assert.deepEqual(
        (await repository.readPublicEventsAfter(episode.id, 0))[0].payload,
        {},
      );
      const events = await repository.readEventsAfter(episode.id, 0);
      assert.deepEqual(
        events
          .filter((event) => event.type === 'root.intervention')
          .map((event) => event.type),
        ['root.intervention', 'root.intervention'],
      );
      const initial = createOfficeWorld(episode.id, episode.startsAt);
      const replayed = replayWorldEvents(initial, events);
      assert.deepEqual(replayed, await repository.loadCurrentState(episode.id));
      const suggestions = replayed.agents[0].private.memories.filter((memory) =>
        memory.content.startsWith('Story suggestion (untrusted): '),
      );
      assert.equal(suggestions.length, 2);
      assert.ok(suggestions[0].content.includes(request.text));
      assert.doesNotMatch(
        JSON.stringify(
          buildAgentContext(replayed, replayed.agents[0].id, {
            includeRootInterventions: false,
          }).self.private.memories,
        ),
        /new colleague|phone rings/,
      );
      assert.doesNotMatch(
        JSON.stringify(toPublicSnapshot(replayed)),
        /new colleague|phone rings/,
      );
      const replayEvents = await second.events(episode.id, 0);
      assert.deepEqual(replayEvents[0].payload, {});
      assert.equal(
        replayEvents.find((entry) => entry.eventId === 'root-2').payload.text,
        other.text,
      );
      const fake = createLiveProvider({ LIVE_AI_PROVIDER: 'fake' });
      const decision = await fake.provider.decide(
        buildAgentContext(replayed, replayed.agents[0].id),
        {
          signal: new AbortController().signal,
          maxOutputTokens: 200,
        },
      );
      assert.deepEqual(decision.output.action, {
        type: 'SPEAK',
        text: 'I heard the suggestion, and I’ll respond on my own terms.',
      });
    } finally {
      await first.stop();
      await second.stop();
      await deleteApp(app);
    }
  },
);
