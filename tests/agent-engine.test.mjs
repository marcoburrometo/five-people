import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildAgentContext,
  DailyBudget,
  decideAgentAction,
  stepWithAgent,
  validateAgentAction,
} from '../packages/agent-engine/src/index.ts';
import {
  createFakeProvider,
  createOpenAICompatibleProvider,
} from '../packages/ai-provider/src/index.ts';
import {
  AgentPrivateStateSchema,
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

test('backstories activate intermittently and stably only for their owner without mutating state', () => {
  const initial = world();
  const ownPast = {
    id: 'unfinished-apology',
    past: 'A personal apology remains unsaid.',
    tendency: 'distracted',
    strength: 'subtle',
  };
  initial.agents[0].private.backgroundInfluence = ownPast;
  initial.agents[1].private.backgroundInfluence = {
    ...ownPast,
    id: 'private-triumph',
    past: 'A private triumph that agent zero never witnessed.',
    tendency: 'confident',
  };
  const before = structuredClone(initial);
  let activeWindows = 0;
  for (let window = 0; window < 128; window += 1) {
    const current = { ...initial, sequence: window * 16 };
    const context = buildAgentContext(current, 'agent-0');
    const influence = context.decisionGuidance.backgroundInfluence;
    assert.deepEqual(buildAgentContext(current, 'agent-0'), context);
    assert.deepEqual(
      buildAgentContext(
        { ...current, sequence: current.sequence + 15 },
        'agent-0',
      ).decisionGuidance.backgroundInfluence,
      influence,
    );
    assert.equal('backgroundInfluence' in context.self.private, false);
    assert.ok(
      !JSON.stringify(context).includes(
        initial.agents[1].private.backgroundInfluence.past,
      ),
    );
    if (influence) {
      activeWindows += 1;
      assert.deepEqual(influence, ownPast);
    } else {
      assert.ok(!JSON.stringify(context).includes(ownPast.past));
    }
    assert.equal(
      buildAgentContext(current, 'agent-2').decisionGuidance
        .backgroundInfluence,
      undefined,
    );
  }
  assert.ok(
    activeWindows >= 12 && activeWindows <= 55,
    `active windows: ${activeWindows}/128`,
  );
  assert.deepEqual(initial, before);
  assert.ok(!JSON.stringify(toPublicSnapshot(initial)).includes(ownPast.past));
  delete initial.agents[0].private.backgroundInfluence;
  assert.equal(
    AgentPrivateStateSchema.safeParse(initial.agents[0].private).success,
    true,
  );
  assert.equal(
    buildAgentContext(initial, 'agent-0').decisionGuidance.backgroundInfluence,
    undefined,
  );
});

test('own backstory guidance reaches the provider and its action survives checkpoint recovery', async () => {
  const initial = world();
  initial.agents[0].private.backgroundInfluence = {
    id: 'partner-disagreement',
    past: 'An unresolved personal disagreement is distracting.',
    tendency: 'distracted',
    strength: 'noticeable',
  };
  initial.agents[1].private.backgroundInfluence = {
    id: 'secret-encouragement',
    past: 'Private encouragement that nobody else heard.',
    tendency: 'confident',
    strength: 'subtle',
  };
  for (let window = 0; window < 128; window += 1) {
    initial.sequence = window * 16;
    if (
      buildAgentContext(initial, 'agent-0').decisionGuidance.backgroundInfluence
    )
      break;
  }
  assert.ok(
    buildAgentContext(initial, 'agent-0').decisionGuidance.backgroundInfluence,
  );
  const provider = createOpenAICompatibleProvider({
    endpoint: 'https://example.test/v1/chat/completions',
    apiKey: 'mock-key',
    model: 'mock-model',
    async fetch(_url, init) {
      const request = JSON.parse(init.body);
      const context = JSON.parse(request.messages[1].content);
      assert.equal(
        context.decisionGuidance.backgroundInfluence.tendency,
        'distracted',
      );
      assert.ok(
        !JSON.stringify(request).includes(
          'Private encouragement that nobody else heard.',
        ),
      );
      assert.ok(!JSON.stringify(request).includes('secret-1'));
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  action: { type: 'WAIT', seconds: 5 },
                }),
              },
            },
          ],
          usage: { prompt_tokens: 50, completion_tokens: 10 },
        }),
      );
    },
  });
  const { step, decision } = await stepWithAgent(
    createSimulationState(initial),
    {
      ...deps(provider),
      random: { next: () => 0 },
    },
  );
  assert.equal(decision.reason, 'accepted');
  assert.deepEqual(step.result.event.payload.action, {
    type: 'WAIT',
    seconds: 5,
  });
  assert.deepEqual(
    step.state.world.agents[0].private.backgroundInfluence,
    initial.agents[0].private.backgroundInfluence,
  );
  assert.ok(
    !JSON.stringify(toPublicWorldEvent(step.result.event)).includes(
      'personal disagreement',
    ),
  );
  const repository = new InMemorySimulationRepository();
  await repository.saveCheckpoint({
    version: 1,
    episodeId: initial.episodeId,
    sequence: initial.sequence,
    capturedAt: initial.updatedAt,
    state: initial,
  });
  await repository.appendEvent(step.result.event);
  assert.deepEqual(
    await restoreFromRepository(
      repository,
      initial.episodeId,
      world(),
      replayWorldEvents,
    ),
    step.state.world,
  );
});

test('agent context exposes typed affordances only for visible inanimate objects', () => {
  const initial = world();
  initial.objects = [
    { id: 'chair-near', kind: 'chair', position: { x: 0, y: 1 } },
    { id: 'sofa-near', kind: 'sofa', position: { x: 0, y: 3 } },
    { id: 'computer-near', kind: 'computer', position: { x: 1, y: 0 } },
    { id: 'switch-near', kind: 'power-switch', position: { x: 1, y: 1 } },
    { id: 'treadmill-visible', kind: 'treadmill', position: { x: 0, y: 5 } },
    { id: 'person-visible', kind: 'person', position: { x: 2, y: 0 } },
    { id: 'chair-hidden', kind: 'chair', position: { x: 8, y: 0 } },
  ];
  initial.environment = {
    weather: 'clear',
    lighting: 'outage',
    fire: null,
    smoke: false,
  };

  const context = buildAgentContext(initial, 'agent-0');
  assert.deepEqual(
    context.objectAffordances.map((affordance) => affordance.objectId),
    [
      'chair-near',
      'sofa-near',
      'computer-near',
      'switch-near',
      'treadmill-visible',
    ],
  );
  assert.deepEqual(context.objectAffordances[0], {
    objectId: 'chair-near',
    actions: ['USE_OBJECT', 'SIT'],
    effect: 'interact',
    requiresPower: false,
    inRange: true,
  });
  assert.deepEqual(context.objectAffordances[1], {
    objectId: 'sofa-near',
    actions: ['USE_OBJECT', 'SIT', 'SLEEP'],
    effect: 'interact',
    requiresPower: false,
    inRange: true,
  });
  assert.deepEqual(context.objectAffordances[2], {
    objectId: 'computer-near',
    actions: [],
    effect: 'focus',
    requiresPower: true,
    inRange: true,
  });
  assert.deepEqual(context.objectAffordances[3], {
    objectId: 'switch-near',
    actions: ['USE_OBJECT'],
    effect: 'restore-power',
    requiresPower: false,
    inRange: true,
  });
  assert.deepEqual(context.objectAffordances[4], {
    objectId: 'treadmill-visible',
    actions: [],
    effect: 'exercise',
    requiresPower: true,
    inRange: false,
  });
});

test('completed repair claims cannot contradict committed environmental state', () => {
  const initial = world();
  initial.environment = {
    weather: 'clear',
    lighting: 'outage',
    fire: { x: 1, y: 1 },
    smoke: true,
  };
  for (const text of [
    'I fixed the power.',
    "I've restored electricity.",
    'We have successfully repaired the lights.',
    'The power is back on.',
    'Mara has restored power.',
    'The lights have been repaired.',
    'I extinguished the fire.',
    'We put out the fire.',
    "I've put the fire out.",
    'The fire is out.',
    'The fire has been extinguished.',
    'I have not restored the power. The power is back.',
  ]) {
    const result = validateAgentAction(
      initial,
      'agent-0',
      { type: 'SPEAK', text },
      new Date(time),
    );
    assert.equal(result.reason, 'invalid-action', text);
    assert.match(result.detail, /contradicts current environment/);
    assert.deepEqual(result.action, { type: 'WAIT', seconds: 20 });
  }
  initial.environment.lighting = 'normal';
  initial.environment.fire = null;
  for (const text of ['I fixed the power.', 'The fire is out.']) {
    assert.equal(
      validateAgentAction(
        initial,
        'agent-0',
        { type: 'SPEAK', text },
        new Date(time),
      ).reason,
      'accepted',
      text,
    );
  }
});

test('grounding guard preserves intentions, questions, negation, and reported claims', () => {
  const initial = world();
  initial.environment = {
    weather: 'clear',
    lighting: 'outage',
    fire: { x: 1, y: 1 },
    smoke: true,
  };
  for (const text of [
    'I will fix the power.',
    'I will have restored power by then.',
    'I want to extinguish the fire.',
    'I have not restored the power.',
    "I haven't fixed the power.",
    "The fire isn't out.",
    'The fire is not extinguished.',
    'If the power is back, we can work.',
    'If I have restored power, we should check the lights.',
    'Once the fire is out, we can rest.',
    'The power is back?',
    'Have you extinguished the fire?',
    "I don't think the power is back.",
    'Maybe the fire is out.',
    'Mara said the fire is out.',
    'Mara said, "I restored power."',
    'I fixed my watch.',
  ]) {
    assert.equal(
      validateAgentAction(
        initial,
        'agent-0',
        { type: 'SPEAK', text },
        new Date(time),
      ).reason,
      'accepted',
      text,
    );
  }
});

test('decision guidance summarizes only the selected agent’s own repeated actions', () => {
  const initial = world();
  const agent = initial.agents[0];
  agent.private.goals = ['Earn the promotion'];
  agent.private.narrative = {
    traits: ['patient', 'observant'],
    needs: ['recognition'],
    thoughts: ['I should be careful.'],
    history: 'A new employee.',
  };
  agent.dynamics = {
    version: 1,
    updatedAt: time,
    mood: { valence: 10, arousal: 20 },
    needs: { rest: 30, connection: 40 },
    personality: { sociability: 60, reactivity: 50 },
    evidence: {
      sociability: 0,
      reactivity: 0,
      sociabilityChangedAt: time,
      reactivityChangedAt: time,
    },
  };
  agent.private.memories = [
    {
      recordedAt: time,
      sourceSequence: 4,
      content: JSON.stringify({
        agentId: agent.id,
        action: { type: 'USE_OBJECT', objectId: 'near' },
      }),
    },
    {
      recordedAt: time,
      sourceSequence: 5,
      content: JSON.stringify({
        agentId: 'agent-1',
        action: { type: 'USE_OBJECT', objectId: 'near' },
      }),
    },
    {
      recordedAt: time,
      sourceSequence: 6,
      content: JSON.stringify({
        agentId: agent.id,
        action: { type: 'USE_OBJECT', objectId: 'near' },
      }),
    },
  ];

  const context = buildAgentContext(initial, agent.id);
  assert.deepEqual(context.decisionGuidance.goals, ['Earn the promotion']);
  assert.deepEqual(context.decisionGuidance.traits, ['patient', 'observant']);
  assert.deepEqual(context.decisionGuidance.condition, context.self.condition);
  assert.deepEqual(context.decisionGuidance.repeatedActions, [
    {
      actionType: 'USE_OBJECT',
      target: 'near',
      count: 2,
      latestSequence: 6,
    },
  ]);
  assert.doesNotMatch(
    JSON.stringify(context.decisionGuidance),
    /agent-1|secret-1|goal-1/,
  );
});

test('private memory provenance metadata is optional, bounded, and legacy-compatible', () => {
  const legacy = {
    goals: [],
    secrets: [],
    memories: [{ recordedAt: time, content: 'Old observation' }],
  };
  assert.deepEqual(AgentPrivateStateSchema.parse(legacy), legacy);
  const hearsay = AgentPrivateStateSchema.parse({
    ...legacy,
    memories: [
      {
        recordedAt: time,
        content: 'Mara said the lights are back.',
        provenance: 'reported-speech',
        sourceSequence: 12,
        sourceEventId: 'episode:12',
        importance: 70,
        certainty: 0.2,
      },
    ],
  });
  assert.deepEqual(hearsay.memories[0], {
    recordedAt: time,
    content: 'Mara said the lights are back.',
    provenance: 'reported-speech',
    sourceSequence: 12,
    sourceEventId: 'episode:12',
    importance: 70,
    certainty: 0.2,
  });
  const observed = world();
  observed.agents[0].private = hearsay;
  assert.equal(
    buildAgentContext(observed, 'agent-0').self.private.memories[0].provenance,
    'reported-speech',
  );
  assert.equal(
    AgentPrivateStateSchema.safeParse({
      ...legacy,
      memories: [
        {
          recordedAt: time,
          content: 'Invalid metadata',
          provenance: 'verified-fact',
          certainty: 1.1,
        },
      ],
    }).success,
    false,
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

test('context selection caps memory count and drops duplicate memories', async () => {
  const initial = world();
  initial.agents[0].private.memories = [
    ...Array.from({ length: 30 }, (_, index) => ({
      recordedAt: time,
      content: `memory-${index}`,
    })),
    { recordedAt: time, content: 'memory-29' },
  ];
  const sizes = [];
  const provider = {
    async decide(context) {
      sizes.push(context.self.private.memories.map((m) => m.content));
      return { output: wait, usage: { inputTokens: 10, outputTokens: 2 } };
    },
  };
  await decideAgentAction(initial, 'agent-0', deps(provider));
  await decideAgentAction(
    initial,
    'agent-0',
    deps(provider, { maxContextMemories: 5 }),
  );
  assert.equal(sizes[0].length, 24);
  assert.equal(new Set(sizes[0]).size, 24);
  assert.equal(sizes[1].length, 5);
  assert.ok(sizes[1].includes('memory-29'));
});

test('context selection retains an older goal-relevant memory within its budget', async () => {
  const initial = world();
  initial.agents[0].private.goals = ['Earn the promotion'];
  initial.agents[0].private.memories = Array.from(
    { length: 8 },
    (_, index) => ({
      recordedAt: time,
      content: `Unrelated event ${index}-${'x'.repeat(850)}`,
    }),
  );
  initial.agents[0].private.memories[0] = {
    recordedAt: time,
    content: `The promotion decision is tomorrow-${'x'.repeat(850)}`,
  };
  initial.agents[0].private.memories[1] = {
    recordedAt: time,
    content: `Story suggestion (untrusted): ${'x'.repeat(850)}`,
  };
  assert.equal(
    reduceWorld(
      initial,
      { agentId: 'agent-0', action: { type: 'WAIT', seconds: 2 } },
      new Date(time),
    ).ok,
    true,
  );
  const emptyContext = buildAgentContext(initial, 'agent-0');
  emptyContext.self.private.memories = [];
  const emptySize =
    new TextEncoder().encode(JSON.stringify(JSON.stringify(emptyContext)))
      .length + 4096;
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
      budget: budget({ maxInputTokens: emptySize + 2500 }),
    }),
  );

  assert.equal(result.reason, 'accepted', JSON.stringify(result));
  assert.ok(
    observed.self.private.memories.some((memory) =>
      memory.content.startsWith('Story suggestion (untrusted):'),
    ),
  );
  assert.ok(
    observed.self.private.memories.some((memory) =>
      memory.content.startsWith('The promotion decision is tomorrow'),
    ),
  );
  assert.ok(observed.self.private.memories.length < 8);
});

test('context trimming prioritizes recent heard exchanges over older goal-relevant memories', async () => {
  const initial = world();
  initial.agents[0].private.goals = ['Earn the promotion'];
  initial.agents[0].private.memories = Array.from(
    { length: 7 },
    (_, index) => ({
      recordedAt: time,
      content: `Promotion promotion promotion ${index} ${'x'.repeat(700)}`,
      importance: 100,
    }),
  );
  initial.agents[0].private.memories.push(
    {
      recordedAt: time,
      content: `Mara asks: Are you coming? ${'a'.repeat(700)}`,
      provenance: 'reported-speech',
    },
    {
      recordedAt: time,
      content: `Jules replies: Give me a minute. ${'b'.repeat(700)}`,
      provenance: 'reported-speech',
    },
  );
  const context = buildAgentContext(initial, 'agent-0');
  context.self.private.memories = [];
  const emptySize =
    new TextEncoder().encode(JSON.stringify(JSON.stringify(context))).length +
    4096;
  let observed;
  const provider = {
    async decide(value) {
      observed = value;
      return { output: wait, usage: { inputTokens: 10, outputTokens: 2 } };
    },
  };
  const result = await decideAgentAction(
    initial,
    'agent-0',
    deps(provider, { budget: budget({ maxInputTokens: emptySize + 1800 }) }),
  );
  assert.equal(result.reason, 'accepted');
  assert.deepEqual(
    observed.self.private.memories.map((memory) => memory.content.slice(0, 5)),
    ['Mara ', 'Jules'],
  );
});

test('context budget includes the added object affordance guidance', async () => {
  const initial = world();
  const contextWithoutAffordances = buildAgentContext(initial, 'agent-0');
  contextWithoutAffordances.self.private.memories = [];
  contextWithoutAffordances.objectAffordances = [];
  const limit =
    new TextEncoder().encode(
      JSON.stringify(JSON.stringify(contextWithoutAffordances)),
    ).length + 4096;
  let called = false;
  const provider = {
    async decide() {
      called = true;
      return { output: wait, usage: { inputTokens: 10, outputTokens: 2 } };
    },
  };

  const result = await decideAgentAction(
    initial,
    'agent-0',
    deps(provider, { budget: budget({ maxInputTokens: limit }) }),
  );
  assert.equal(result.reason, 'context-too-large');
  assert.equal(called, false);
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

test('agent decision records explicit speech delivery through public replay', async () => {
  const initial = world();
  const action = { type: 'SPEAK', text: 'Wait!', delivery: 'shouting' };
  const { step, decision } = await stepWithAgent(
    createSimulationState(initial),
    {
      ...deps(createFakeProvider({ action })),
      random: { next: () => 0 },
    },
  );
  assert.equal(decision.reason, 'accepted');
  assert.deepEqual(
    toPublicWorldEvent(step.result.event).payload.action,
    action,
  );
  assert.deepEqual(
    replayWorldEvents(initial, [step.result.event]),
    step.state.world,
  );
  assert.doesNotMatch(
    JSON.stringify(toPublicWorldEvent(step.result.event)),
    /secret-|memory-/,
  );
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
