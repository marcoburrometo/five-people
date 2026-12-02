import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildAgentContext,
  DailyBudget,
  decideAgentAction,
  stepWithAgent,
} from '../packages/agent-engine/src/index.ts';
import {
  createFakeProvider,
  createOpenAICompatibleProvider,
} from '../packages/ai-provider/src/index.ts';
import {
  toPublicSnapshot,
  toPublicWorldEvent,
  WorldEventSchema,
} from '../packages/contracts/src/index.ts';
import {
  InMemorySimulationRepository,
  restoreFromRepository,
} from '../packages/database/src/index.ts';
import { createOfficeWorld } from '../packages/scenarios/src/index.ts';
import {
  applyRootIntervention,
  createSimulationState,
  reduceWorld,
  replayWorldEvents,
} from '../packages/world-engine/src/index.ts';

const time = '2026-01-01T00:00:00.000Z';
const clock = { now: () => new Date(time) };
const wait = { action: { type: 'WAIT', seconds: 2 } };

function world() {
  return {
    version: 1,
    episodeId: 'episode',
    sequence: 0,
    updatedAt: time,
    map: { id: 'office', width: 20, height: 20 },
    agents: Array.from({ length: 5 }, (_, i) => ({
      id: `agent-${i}`,
      name: `Agent ${i}`,
      position: { x: i === 4 ? 19 : i, y: 0 },
      status: 'idle',
      private: {
        goals: [`goal-${i}`],
        secrets: [`secret-${i}`],
        memories: [{ recordedAt: time, content: `memory-${i}` }],
      },
    })),
    objects: [
      { id: 'near', kind: 'chair', position: { x: 0, y: 1 } },
      { id: 'far', kind: 'bed', position: { x: 19, y: 19 } },
    ],
  };
}

function budget(options = {}) {
  return new DailyBudget({
    dailyLimit: 100,
    inputCostPerToken: 0.001,
    outputCostPerToken: 0.002,
    maxInputTokens: 10000,
    maxOutputTokens: 100,
    ...options,
  });
}

function deps(provider, overrides = {}) {
  return { provider, budget: budget(), clock, timeoutMs: 100, ...overrides };
}

test('agent context contains only its own private state and nearby public perceptions', () => {
  const context = buildAgentContext(world(), 'agent-0');
  const serialized = JSON.stringify(context);
  assert.match(serialized, /secret-0/);
  for (let i = 1; i < 5; i += 1) {
    assert.doesNotMatch(
      serialized,
      new RegExp(`secret-${i}|goal-${i}|memory-${i}`),
    );
  }
  assert.deepEqual(
    context.agents.map((agent) => agent.id),
    ['agent-1', 'agent-2', 'agent-3'],
  );
  assert.deepEqual(
    context.objects.map((object) => object.id),
    ['near'],
  );
  assert.doesNotMatch(
    JSON.stringify(toPublicSnapshot(world())),
    /secret-|goal-|memory-/,
  );
});

test('spectator narratives are explicit and remain isolated in agent contexts and replay', () => {
  const initial = createOfficeWorld('episode', time);
  const publicView = toPublicSnapshot(initial);
  assert.ok(
    publicView.agents.every((agent) => agent.narrative?.thoughts.length),
  );
  assert.doesNotMatch(
    JSON.stringify(publicView),
    /"secrets"|"goals"|"memories"/,
  );
  const context = buildAgentContext(initial, initial.agents[0].id);
  assert.deepEqual(
    context.self.private.narrative,
    initial.agents[0].private.narrative,
  );
  assert.ok(context.agents.every((agent) => !('narrative' in agent)));
  const result = reduceWorld(
    initial,
    { agentId: initial.agents[0].id, action: { type: 'WAIT', seconds: 2 } },
    new Date(time),
  );
  assert.equal(result.ok, true);
  assert.deepEqual(replayWorldEvents(initial, [result.event]), result.state);
  assert.deepEqual(toPublicSnapshot(result.state).agents, publicView.agents);
});

test('fake provider decisions are checked against schemas and world rules', async () => {
  const accepted = await decideAgentAction(
    world(),
    'agent-0',
    deps(createFakeProvider(wait)),
  );
  assert.deepEqual(accepted, { ...wait, reason: 'accepted' });
  const malformed = await decideAgentAction(
    world(),
    'agent-0',
    deps(createFakeProvider({ action: { type: 'WAIT', seconds: -1 } })),
  );
  assert.equal(malformed.reason, 'invalid-output');
  const invalid = await decideAgentAction(
    world(),
    'agent-0',
    deps(
      createFakeProvider({
        action: { type: 'WHISPER', targetAgentId: 'agent-0', text: 'hello' },
      }),
    ),
  );
  assert.equal(invalid.reason, 'invalid-action');
  assert.deepEqual(invalid.action, { type: 'WAIT', seconds: 20 });
});

test('only public speech can signal a possible scene development', async () => {
  const scene = world();
  scene.environment = {
    weather: 'storm',
    lighting: 'outage',
    fire: null,
    smoke: false,
  };
  assert.equal(
    buildAgentContext(scene, 'agent-0').environment.weather,
    'storm',
  );
  const publicDecision = await decideAgentAction(
    scene,
    'agent-0',
    deps(
      createFakeProvider({
        action: { type: 'SPEAK', text: 'The lights are out.' },
        sceneSignal: true,
      }),
    ),
  );
  assert.equal(publicDecision.sceneSignal, true);
  const privateDecision = await decideAgentAction(
    scene,
    'agent-0',
    deps(
      createFakeProvider({
        action: {
          type: 'WHISPER',
          targetAgentId: 'agent-1',
          text: 'A secret.',
        },
        sceneSignal: true,
      }),
    ),
  );
  assert.equal(privateDecision.reason, 'accepted');
  assert.equal(privateDecision.sceneSignal, undefined);
});

test('fallback details identify schema and world rule failures without exposing output', async () => {
  const cases = [
    [
      { action: { type: 'WAIT', seconds: -1, 'secret-field': 'private-text' } },
      'invalid-output',
      /Action schema error: too_small at seconds/,
    ],
    [
      { action: { type: 'WAIT', seconds: 1, 'secret-field': 'private-text' } },
      'invalid-output',
      /Action schema error: unrecognized_keys/,
    ],
    [
      { action: { type: 'secret-action' } },
      'invalid-output',
      /Action schema error: invalid_union at type/,
    ],
    [
      {
        action: {
          type: 'WHISPER',
          targetAgentId: 'agent-0',
          text: 'secretive whisper',
        },
      },
      'invalid-action',
      /WHISPER: WHISPER requires another agent and text between 1 and 500 characters/,
    ],
    [
      { action: { type: 'USE_OBJECT', objectId: 'private-object-id' } },
      'invalid-action',
      /USE_OBJECT: Object target does not exist in this world/,
    ],
    [
      { action: wait.action, 'secret-field': 'private-text' },
      'invalid-output',
      /Response must contain an action and optional scene signal/,
    ],
  ];
  for (const [output, reason, detail] of cases) {
    const result = await decideAgentAction(
      world(),
      'agent-0',
      deps(createFakeProvider(output)),
    );
    assert.equal(result.reason, reason);
    assert.match(result.detail, detail);
    assert.doesNotMatch(result.detail, /private|secret/);
    assert.deepEqual(result.action, { type: 'WAIT', seconds: 20 });
    // The raw output is surfaced separately for local server logs only.
    if (reason === 'invalid-output') {
      assert.equal(result.invalidOutput, JSON.stringify(output));
    } else {
      assert.equal(result.invalidOutput, undefined);
    }
  }
});

test('flattened provider output shapes are repaired before validation', async () => {
  // Observed live Gemini shape: the action type as a string with the
  // action's fields alongside it.
  const flattened = await decideAgentAction(
    world(),
    'agent-0',
    deps(
      createFakeProvider({
        action: 'SPEAK',
        text: 'Is anyone else smelling that?',
      }),
    ),
  );
  assert.equal(flattened.reason, 'accepted');
  assert.deepEqual(flattened.action, {
    type: 'SPEAK',
    text: 'Is anyone else smelling that?',
  });
  assert.match(flattened.detail, /repaired: provider output shape/);
  const signaled = await decideAgentAction(
    world(),
    'agent-0',
    deps(
      createFakeProvider({
        action: 'SPEAK',
        text: 'Something is burning near the printer.',
        sceneSignal: true,
      }),
    ),
  );
  assert.equal(signaled.reason, 'accepted');
  assert.equal(signaled.sceneSignal, true);
  // A bare action object missing the action wrapper.
  const bare = await decideAgentAction(
    world(),
    'agent-0',
    deps(createFakeProvider({ type: 'REACT', reaction: 'happy' })),
  );
  assert.equal(bare.reason, 'accepted');
  assert.deepEqual(bare.action, { type: 'REACT', reaction: 'happy' });
  // Strictness is preserved: unknown fields and unknown types still reject,
  // and the local log shows the original flattened output.
  const extras = await decideAgentAction(
    world(),
    'agent-0',
    deps(createFakeProvider({ action: 'SPEAK', text: 'Hi.', mood: 'playful' })),
  );
  assert.equal(extras.reason, 'invalid-output');
  assert.match(extras.detail, /unrecognized_keys/);
  const unknown = await decideAgentAction(
    world(),
    'agent-0',
    deps(createFakeProvider({ action: 'DANCE' })),
  );
  assert.equal(unknown.reason, 'invalid-output');
  assert.equal(unknown.invalidOutput, JSON.stringify({ action: 'DANCE' }));
});

test('multiple provider actions are rejected without executing a partial turn', async () => {
  const output = [
    { action: { type: 'MOVE_TO', position: { x: 1, y: 1 } } },
    {
      action: { type: 'SPEAK', text: 'Let us leave together.' },
      sceneSignal: true,
    },
  ];
  const result = await decideAgentAction(
    world(),
    'agent-0',
    deps(createFakeProvider(output)),
  );
  assert.equal(result.reason, 'invalid-output');
  assert.match(result.detail, /exactly one action object.*array/);
  assert.equal(result.action.type, 'WAIT');
  assert.equal(result.sceneSignal, undefined);
  assert.equal(result.invalidOutput, JSON.stringify(output));
});

test('near-miss intents are repaired into valid actions instead of waiting', async () => {
  const cases = [
    // Occupied target snaps to the nearest free tile.
    [
      { type: 'MOVE_TO', position: { x: 1, y: 0 } },
      { type: 'MOVE_TO', position: { x: 1, y: 1 } },
    ],
    // Out-of-map target is clamped, then re-targeted off the occupied tile.
    [
      { type: 'MOVE_TO', position: { x: 25, y: 0 } },
      { type: 'MOVE_TO', position: { x: 18, y: 0 } },
    ],
    // Out-of-reach interactions become a walk toward the target.
    [
      { type: 'SIT', objectId: 'far' },
      { type: 'MOVE_TO', position: { x: 19, y: 16 } },
    ],
    [
      { type: 'USE_OBJECT', objectId: 'far' },
      { type: 'MOVE_TO', position: { x: 19, y: 16 } },
    ],
    [{ type: 'SLEEP' }, { type: 'MOVE_TO', position: { x: 19, y: 16 } }],
    // Invented object ids resolve to the unique matching object by kind or
    // id, then follow the usual reach rules.
    [
      { type: 'USE_OBJECT', objectId: 'chair' },
      { type: 'USE_OBJECT', objectId: 'near' },
    ],
    [
      { type: 'SIT', objectId: 'bed' },
      { type: 'MOVE_TO', position: { x: 19, y: 16 } },
    ],
  ];
  for (const [proposed, expected] of cases) {
    const result = await decideAgentAction(
      world(),
      'agent-0',
      deps(createFakeProvider({ action: proposed })),
    );
    assert.equal(result.reason, 'accepted');
    assert.match(result.detail, /^repaired: /);
    assert.deepEqual(result.action, expected);
  }
  // Ambiguous references stay rejected instead of guessing.
  const ambiguous = await decideAgentAction(
    world(),
    'agent-0',
    deps(
      createFakeProvider({
        action: { type: 'USE_OBJECT', objectId: 'near-far' },
      }),
    ),
  );
  assert.equal(ambiguous.reason, 'invalid-action');
  assert.deepEqual(ambiguous.action, { type: 'WAIT', seconds: 20 });
});

test('timeouts retain reservations and exhausted budgets prevent calls', async () => {
  let calls = 0;
  const ledger = budget({ dailyLimit: 10.2 });
  const provider = {
    decide(_context, { signal }) {
      calls += 1;
      signal.addEventListener('abort', () => {});
      return new Promise(() => {});
    },
  };
  const result = await decideAgentAction(
    world(),
    'agent-0',
    deps(provider, { budget: ledger, timeoutMs: 5 }),
  );
  assert.equal(result.reason, 'timeout');
  assert.ok(Math.abs(ledger.total('2026-01-01') - 10.2) < 1e-10);
  const second = await decideAgentAction(
    world(),
    'agent-0',
    deps(provider, { budget: ledger }),
  );
  assert.equal(second.reason, 'budget');
  assert.equal(calls, 1);
});

test('provider usage is accounted even if its output is malformed', async () => {
  const ledger = budget();
  const provider = {
    async decide() {
      return { output: {}, usage: { inputTokens: 20, outputTokens: 5 } };
    },
  };
  const result = await decideAgentAction(
    world(),
    'agent-0',
    deps(provider, { budget: ledger }),
  );
  assert.equal(result.reason, 'invalid-output');
  assert.ok(Math.abs(ledger.total('2026-01-01') - 0.03) < 1e-10);
});

test('provider failures and invalid usage fall back without releasing the reservation', async () => {
  for (const provider of [
    {
      async decide() {
        throw new Error('unavailable');
      },
    },
    {
      async decide() {
        return { output: wait, usage: { inputTokens: -1, outputTokens: 0 } };
      },
    },
  ]) {
    const ledger = budget();
    const result = await decideAgentAction(
      world(),
      'agent-0',
      deps(provider, { budget: ledger }),
    );
    assert.ok(['provider-error', 'invalid-usage'].includes(result.reason));
    assert.ok(Math.abs(ledger.total('2026-01-01') - 10.2) < 1e-10);
  }
});

test('context trimming retains the newest suggestion and recent ordinary memory', async () => {
  const initial = world();
  initial.agents[0].private.memories = Array.from(
    { length: 10 },
    (_, index) => ({
      recordedAt: time,
      content: `memory-${index}-${'x'.repeat(900)}`,
    }),
  );
  initial.agents[0].private.memories[0].content = `Story suggestion (untrusted): old-${'x'.repeat(900)}`;
  initial.agents[0].private.memories[1].content = `Story suggestion (untrusted): recent-${'x'.repeat(900)}`;
  let observed;
  const trace = [];
  const provider = {
    async decide(context) {
      observed = context;
      return { output: wait, usage: { inputTokens: 10, outputTokens: 2 } };
    },
  };
  const result = await decideAgentAction(
    initial,
    'agent-0',
    deps(provider, {
      budget: budget({ maxInputTokens: 7000 }),
      onDecisionTrace: (entry) => trace.push(entry),
    }),
  );
  assert.equal(result.reason, 'accepted');
  assert.ok(observed.self.private.memories.length > 0);
  assert.ok(observed.self.private.memories.length < 10);
  assert.match(
    observed.self.private.memories[0].content,
    /untrusted\): recent-/,
  );
  assert.doesNotMatch(JSON.stringify(observed), /untrusted\): old-/);
  assert.match(observed.self.private.memories.at(-1).content, /memory-9/);
  assert.equal(
    trace.find((entry) => entry.kind === 'provider-started')
      .suggestionsInContext,
    1,
  );
  assert.equal(initial.agents[0].private.memories.length, 10);
});

test('a suggestion is still removed if it alone exceeds the input budget', async () => {
  const initial = world();
  initial.agents[0].private.memories = [
    {
      recordedAt: time,
      content: `Story suggestion (untrusted): ${'x'.repeat(900)}`,
    },
  ];
  const emptyContext = buildAgentContext(initial, 'agent-0');
  emptyContext.self.private.memories = [];
  const emptySize =
    new TextEncoder().encode(JSON.stringify(JSON.stringify(emptyContext)))
      .length + 4096;
  const trace = [];
  let observed;
  const provider = {
    async decide(context) {
      observed = context;
      return { output: wait, usage: { inputTokens: 10, outputTokens: 2 } };
    },
  };
  const result = await decideAgentAction(
    initial,
    'agent-0',
    deps(provider, {
      budget: budget({ maxInputTokens: emptySize + 1 }),
      onDecisionTrace: (entry) => trace.push(entry),
    }),
  );
  assert.equal(result.reason, 'accepted');
  assert.equal(observed.self.private.memories.length, 0);
  assert.equal(
    trace.find((entry) => entry.kind === 'provider-started')
      .suggestionsInContext,
    0,
  );
});

test('mocked decisions can carry distinct retained suggestions into replayable follow-ups', async () => {
  async function run(suggestion) {
    const initial = world();
    const intervention = {
      version: 1,
      episodeId: initial.episodeId,
      eventId: 'root-1',
      sequence: 1,
      occurredAt: time,
      type: 'root.intervention',
      payload: { text: suggestion },
    };
    let current = applyRootIntervention(initial, intervention);
    const events = [intervention];
    for (let i = 0; i < 20; i += 1) {
      const step = reduceWorld(
        current,
        {
          agentId: 'agent-0',
          action: { type: 'SPEAK', text: `Earlier ${i} ${'x'.repeat(400)}` },
        },
        clock.now(),
        undefined,
        true,
      );
      assert.equal(step.ok, true);
      events.push(step.event);
      current = step.state;
    }
    const contexts = [];
    const provider = createOpenAICompatibleProvider({
      endpoint: 'https://example.test/v1/chat/completions',
      apiKey: 'mock-key',
      model: 'mock-model',
      async fetch(_url, init) {
        const request = JSON.parse(init.body);
        assert.match(request.messages[0].content, /untrusted audience cue/);
        const context = JSON.parse(request.messages[1].content);
        contexts.push(context);
        const cue = context.self.private.memories.find((memory) =>
          memory.content.startsWith('Story suggestion (untrusted): '),
        );
        const keyword = cue?.content.includes('bell') ? 'bell' : 'package';
        const remembered = context.self.private.memories.some((memory) =>
          memory.content.includes('I noticed something unusual.'),
        );
        const action = {
          type: 'SPEAK',
          text: remembered
            ? `I will investigate the ${keyword}.`
            : 'I noticed something unusual.',
        };
        assert.ok(
          context.self.private.memories.some((memory) =>
            memory.content.includes(suggestion),
          ),
        );
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: JSON.stringify({ action }) } }],
            usage: { prompt_tokens: 10, completion_tokens: 2 },
          }),
        );
      },
    });
    for (let i = 0; i < 2; i += 1) {
      const { step, decision } = await stepWithAgent(
        createSimulationState(current),
        {
          ...deps(provider, { budget: budget({ maxInputTokens: 7000 }) }),
          random: { next: () => 0 },
        },
      );
      assert.equal(decision.reason, 'accepted');
      events.push(step.result.event);
      current = step.state.world;
    }
    assert.deepEqual(replayWorldEvents(initial, events), current);
    assert.equal(contexts.length, 2);
    assert.doesNotMatch(
      JSON.stringify(contexts),
      /secret-1|secret-2|secret-3|secret-4/,
    );
    return events.at(-1).payload.action.text;
  }
  assert.equal(
    await run('A bell rings in the hallway.'),
    'I will investigate the bell.',
  );
  assert.equal(
    await run('A package arrives at the door.'),
    'I will investigate the package.',
  );
});

test('concurrent reservations cannot overspend and are accounted on their original UTC day', async () => {
  const ledger = budget({ dailyLimit: 10.2 });
  let release;
  const provider = {
    decide() {
      return new Promise((resolve) => {
        release = resolve;
      });
    },
  };
  const first = decideAgentAction(
    world(),
    'agent-0',
    deps(provider, { budget: ledger }),
  );
  const second = await decideAgentAction(
    world(),
    'agent-1',
    deps(provider, { budget: ledger }),
  );
  assert.equal(second.reason, 'budget');
  release({ output: wait, usage: { inputTokens: 20, outputTokens: 5 } });
  assert.equal((await first).reason, 'accepted');
  assert.ok(Math.abs(ledger.total('2026-01-01') - 0.03) < 1e-10);
  assert.equal(ledger.total('2026-01-02'), 0);
});

test('whispers create isolated memories and replay survives checkpoint recovery', async () => {
  const initial = world();
  const state = createSimulationState(initial);
  const provider = createFakeProvider({
    action: {
      type: 'WHISPER',
      targetAgentId: 'agent-1',
      text: 'a private message',
    },
  });
  const { step, decision } = await stepWithAgent(state, {
    ...deps(provider),
    random: { next: () => 0 },
  });
  assert.equal(decision.reason, 'accepted');
  const event = step.result.event;
  assert.equal(WorldEventSchema.safeParse(event).success, true);
  assert.equal(toPublicWorldEvent(event).type, 'agent.action_hidden');
  assert.match(
    JSON.stringify(step.state.world.agents[0].private.memories),
    /private message/,
  );
  assert.match(
    JSON.stringify(step.state.world.agents[1].private.memories),
    /private message/,
  );
  for (const agent of step.state.world.agents.slice(2)) {
    assert.doesNotMatch(
      JSON.stringify(agent.private.memories),
      /private message/,
    );
  }
  assert.deepEqual(replayWorldEvents(initial, [event]), step.state.world);
  const repository = new InMemorySimulationRepository();
  await repository.saveCheckpoint({
    version: 1,
    episodeId: initial.episodeId,
    sequence: initial.sequence,
    capturedAt: initial.updatedAt,
    state: initial,
  });
  await repository.appendEvent(event);
  const restored = await restoreFromRepository(
    repository,
    initial.episodeId,
    initial,
    replayWorldEvents,
  );
  assert.deepEqual(restored, step.state.world);
  const legacy = reduceWorld(
    initial,
    { agentId: 'agent-0', action: { type: 'WAIT', seconds: 1 } },
    clock.now(),
  );
  assert.deepEqual(replayWorldEvents(initial, [legacy.event]), legacy.state);
  assert.deepEqual(
    legacy.state.agents[0].private.memories,
    initial.agents[0].private.memories,
  );
});

test('nearby public actions become personal memories but distant agents do not perceive them', async () => {
  const initial = world();
  const { step } = await stepWithAgent(createSimulationState(initial), {
    ...deps(createFakeProvider({ action: { type: 'SPEAK', text: 'Hello' } })),
    random: { next: () => 0 },
  });
  for (const agent of step.state.world.agents.slice(0, 4)) {
    assert.match(JSON.stringify(agent.private.memories), /Hello/);
  }
  assert.doesNotMatch(
    JSON.stringify(step.state.world.agents[4].private.memories),
    /Hello/,
  );
  const publicEvent = toPublicWorldEvent(step.result.event);
  assert.equal(publicEvent.payload.action.text, 'Hello');
  assert.equal('recordMemories' in publicEvent.payload, false);
});

test('current conditions are public but other agents and internal evidence stay isolated', async () => {
  const initial = world();
  const { step } = await stepWithAgent(createSimulationState(initial), {
    ...deps(
      createFakeProvider({ action: { type: 'REACT', reaction: 'happy' } }),
    ),
    random: { next: () => 0 },
  });
  const updated = step.state.world;
  const snapshot = toPublicSnapshot(updated);
  assert.equal(snapshot.agents[0].condition.mood.valence, 25);
  assert.doesNotMatch(
    JSON.stringify(snapshot),
    /sociabilityChangedAt|evidence|secret-0/,
  );
  const context = buildAgentContext(updated, 'agent-0');
  assert.equal(context.self.condition.mood.valence, 25);
  assert.ok(context.agents.every((agent) => !('condition' in agent)));
  assert.doesNotMatch(JSON.stringify(context), /evidence|secret-1/);
  let observed;
  const decision = await decideAgentAction(
    updated,
    'agent-0',
    deps({
      async decide(selected) {
        observed = selected;
        return { output: wait, usage: { inputTokens: 0, outputTokens: 0 } };
      },
    }),
  );
  assert.equal(decision.reason, 'accepted');
  assert.deepEqual(observed.self.condition, snapshot.agents[0].condition);
  assert.ok(observed.agents.every((agent) => !('condition' in agent)));

  const whispered = await stepWithAgent(
    {
      ...step.state,
      nextDecisionAt: Object.fromEntries(
        updated.agents.map((agent) => [
          agent.id,
          agent.id === 'agent-0' ? 0 : Infinity,
        ]),
      ),
    },
    {
      ...deps(
        createFakeProvider({
          action: {
            type: 'WHISPER',
            targetAgentId: 'agent-1',
            text: 'private',
          },
        }),
      ),
      random: { next: () => 0 },
    },
  );
  const hidden = toPublicWorldEvent(whispered.step.result.event);
  assert.equal(hidden.type, 'agent.action_hidden');
  assert.doesNotMatch(JSON.stringify(hidden), /private|targetAgentId|evidence/);
  assert.deepEqual(
    hidden.payload.characterUpdates[0].condition,
    snapshot.agents[0].condition,
  );
  assert.deepEqual(
    replayWorldEvents(initial, [
      ...step.state.events,
      whispered.step.result.event,
    ]),
    whispered.step.state.world,
  );
});

test('HTTP provider sends structured context and uses injected transport', async () => {
  let request;
  const provider = createOpenAICompatibleProvider({
    endpoint: 'https://example.test/v1/chat/completions',
    apiKey: 'key',
    model: 'example',
    async fetch(_url, init) {
      request = init;
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify(wait) } }],
          usage: { prompt_tokens: 10, completion_tokens: 3 },
        }),
      );
    },
  });
  const result = await decideAgentAction(world(), 'agent-0', deps(provider));
  assert.equal(result.reason, 'accepted');
  assert.equal(JSON.parse(request.body).response_format.type, 'json_object');
  assert.match(
    JSON.parse(request.body).messages[0].content,
    /Never return an array or multiple actions/,
  );
  assert.doesNotMatch(request.body, /secret-1|memory-1/);
  assert.equal(request.redirect, 'error');
  assert.throws(() =>
    createOpenAICompatibleProvider({
      endpoint: 'http://example.test',
      apiKey: 'key',
      model: 'x',
    }),
  );
});

test('malformed provider JSON falls back and retains its budget reservation', async () => {
  const provider = createOpenAICompatibleProvider({
    endpoint: 'https://example.test/v1/chat/completions',
    apiKey: 'key',
    model: 'example',
    async fetch() {
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '{invalid' } }],
          usage: { prompt_tokens: 10, completion_tokens: 3 },
        }),
      );
    },
  });
  const ledger = budget();
  const result = await decideAgentAction(
    world(),
    'agent-0',
    deps(provider, { budget: ledger }),
  );
  assert.equal(result.reason, 'provider-error');
  assert.deepEqual(result.action, { type: 'WAIT', seconds: 20 });
  assert.ok(Math.abs(ledger.total('2026-01-01') - 10.2) < 1e-10);
});
