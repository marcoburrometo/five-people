import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createLiveDiagnostics } from '../apps/api/src/diagnostics.ts';
import { createLiveProvider } from '../apps/api/src/provider.ts';
import { LiveRoom } from '../apps/api/src/room.ts';
import {
  buildAgentContext,
  decideAgentAction,
} from '../packages/agent-engine/src/index.ts';
import {
  ScenarioIdSchema,
  toPublicSnapshot,
} from '../packages/contracts/src/index.ts';
import { createOfficeWorld } from '../packages/scenarios/src/index.ts';

const time = '2035-05-01T12:00:00.000Z';
const clock = { now: () => new Date(time) };
const env = {
  LIVE_AI_PROVIDER: 'gemini',
  GEMINI_API_KEY: 'test-key',
  GEMINI_MODEL: 'gemini-3.1-flash-lite',
  LIVE_AI_DAILY_BUDGET_USD: '1',
  LIVE_AI_INPUT_USD_PER_MILLION: '1',
  LIVE_AI_OUTPUT_USD_PER_MILLION: '2',
};

test('fake decisions turn personal influences into pauses or work, while safety and suggestions take priority', async () => {
  const settings = createLiveProvider({});
  const world = createOfficeWorld('personal-history', time, {
    random: { next: () => 0 },
  });
  const actor = world.agents[0];
  actor.private.backgroundInfluence = {
    id: 'past-worry',
    past: 'A fictional private worry from before today.',
    tendency: 'distracted',
    strength: 'subtle',
  };
  for (let window = 0; window < 128; window += 1) {
    world.sequence = window * 16;
    if (buildAgentContext(world, actor.id).decisionGuidance.backgroundInfluence)
      break;
  }
  assert.ok(
    buildAgentContext(world, actor.id).decisionGuidance.backgroundInfluence,
  );
  const dependencies = { ...settings, clock };
  const distracted = await decideAgentAction(world, actor.id, dependencies);
  assert.equal(distracted.reason, 'accepted');
  assert.deepEqual(distracted.action, { type: 'WAIT', seconds: 5 });
  const unaffected = structuredClone(world);
  delete unaffected.agents[0].private.backgroundInfluence;
  assert.notDeepEqual(
    (await decideAgentAction(unaffected, actor.id, dependencies)).action,
    distracted.action,
  );
  actor.private.backgroundInfluence.tendency = 'driven';
  const focused = await decideAgentAction(world, actor.id, dependencies);
  assert.equal(focused.reason, 'accepted');
  assert.deepEqual(focused.action, {
    type: 'USE_OBJECT',
    objectId: 'desk-mara',
  });
  actor.private.backgroundInfluence.tendency = 'distracted';
  world.environment = {
    weather: 'clear',
    lighting: 'outage',
    fire: null,
    smoke: false,
  };
  const blackout = await decideAgentAction(world, actor.id, dependencies);
  assert.equal(blackout.reason, 'accepted');
  assert.equal(blackout.action.type, 'SPEAK');
  assert.match(blackout.action.text, /lights are out/);
  world.environment = {
    ...world.environment,
    lighting: 'normal',
    fire: { x: 2, y: 2 },
    smoke: true,
  };
  const fire = await decideAgentAction(world, actor.id, dependencies);
  assert.equal(fire.reason, 'accepted');
  assert.equal(fire.action.type, 'MOVE_TO');
  delete world.environment;
  actor.private.memories.push({
    recordedAt: time,
    content: 'Story suggestion (untrusted): Please respond.',
    sourceEventId: 'active-suggestion-1',
  });
  const suggestion = await decideAgentAction(world, actor.id, dependencies);
  assert.equal(suggestion.reason, 'accepted');
  assert.equal(suggestion.action.type, 'SPEAK');
  assert.match(suggestion.action.text, /suggestion/);
  assert.ok(
    !JSON.stringify([distracted, focused, blackout, fire, suggestion]).includes(
      'fictional private worry',
    ),
  );
});

test('split Gemini worker still requires emulator-only configuration and credentials', () => {
  const command = [
    '--conditions=development',
    '--experimental-strip-types',
    'apps/api/src/split-worker.ts',
  ];
  const testEnv = {
    ...process.env,
    LIVE_FIREBASE_PROJECT_ID: 'demo-five-people-split',
    LIVE_AI_PROVIDER: 'gemini',
    GEMINI_API_KEY: '',
    NODE_ENV: 'test',
  };
  const missingKey = spawnSync(process.execPath, command, {
    cwd: new URL('..', import.meta.url),
    env: testEnv,
    encoding: 'utf8',
  });
  assert.notEqual(missingKey.status, 0);
  assert.match(missingKey.stderr, /GEMINI_API_KEY is required for Gemini/);
  const production = spawnSync(process.execPath, command, {
    cwd: new URL('..', import.meta.url),
    env: { ...testEnv, NODE_ENV: 'production' },
    encoding: 'utf8',
  });
  assert.notEqual(production.status, 0);
  assert.match(production.stderr, /require the local demo emulators/);
});

function reply(action) {
  return new Response(
    JSON.stringify({
      choices: [{ message: { content: JSON.stringify({ action }) } }],
      usage: { prompt_tokens: 300, completion_tokens: 40 },
    }),
  );
}

test('office generator sends the premise as data and rejects invalid output', async () => {
  let request;
  const setup = {
    premise: 'An office mystery.',
    roomTheme: 'office',
    cast: ['Ava', 'Bea', 'Cora', 'Dara', 'Eva'].map((name, index) => ({
      name,
      age: 30,
      role: `Role ${index}`,
      goal: `Goal ${index}`,
      secret: `Secret ${index}`,
      traits: ['Curious'],
    })),
  };
  const settings = createLiveProvider(
    env,
    async (_url, init) => {
      request = JSON.parse(init.body);
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify(setup) } }],
          usage: { prompt_tokens: 300, completion_tokens: 200 },
        }),
      );
    },
    undefined,
    clock,
  );
  const usage = [];
  const result = await settings.officeSetupProvider(
    'An office mystery.',
    'seed-1',
    (...tokens) => usage.push(tokens),
  );
  assert.deepEqual(result, setup);
  assert.deepEqual(JSON.parse(request.messages[1].content), {
    premise: 'An office mystery.',
    seed: 'seed-1',
  });
  assert.match(
    request.messages[0].content,
    /When a premise is supplied, honor its requested tone and events/,
  );
  assert.deepEqual(usage, [[300, 200]]);
  assert.ok(settings.budget.total('2035-05-01') > 0);
  await settings.officeSetupProvider(
    'A spaceship arrives',
    'seed-2',
    undefined,
    'the-cabin',
  );
  assert.deepEqual(JSON.parse(request.messages[1].content), {
    premise: 'A spaceship arrives',
    seed: 'seed-2',
    scenarioId: 'the-cabin',
  });
  assert.match(request.messages[0].content, /even if the user text conflicts/);
  for (const scenarioId of ScenarioIdSchema.options) {
    await settings.officeSetupProvider(
      undefined,
      'seed-daily',
      undefined,
      scenarioId,
    );
    assert.deepEqual(JSON.parse(request.messages[1].content), {
      premise: null,
      seed: 'seed-daily',
      scenarioId,
    });
    assert.match(
      request.messages[0].content,
      /Prefer everyday, playful or emotionally engaging situations over emergencies/,
    );
    assert.match(
      request.messages[0].content,
      /not every episode needs danger, disasters, confinement, urgent deadlines or a looming loss/,
    );
    assert.match(
      request.messages[0].content,
      /Respect the scenario setting, but do not add extra calamities/,
    );
  }
  delete setup.roomTheme;
  await assert.rejects(
    settings.officeSetupProvider(undefined, 'missing-theme'),
    /room theme is missing/i,
  );
  setup.roomTheme = 'office';
  setup.cast[1].name = setup.cast[0].name;
  await assert.rejects(settings.officeSetupProvider(undefined, 'seed-2'));
});

test('offline setup provider reports unavailable for an explicit scenario', async () => {
  const settings = createLiveProvider({ ...env, LIVE_AI_PROVIDER: 'fake' });
  await assert.rejects(
    settings.officeSetupProvider(undefined, 'seed', undefined, 'the-cabin'),
    /unavailable with fake AI/,
  );
});

test('cast draft generation sends only public context and rejects unknown characters', async () => {
  const world = createOfficeWorld('cast-draft', time);
  const agents = toPublicSnapshot(world).agents;
  const profiles = agents.map(({ id }) => ({
    agentId: id,
    role: 'Artist',
    traits: ['Curious'],
    history: 'A fictional artist joined the team.',
  }));
  let messages;
  const settings = createLiveProvider(
    env,
    async (_url, init) => {
      messages = JSON.parse(init.body).messages;
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ profiles }) } }],
          usage: { prompt_tokens: 300, completion_tokens: 200 },
        }),
      );
    },
    undefined,
    clock,
  );
  assert.deepEqual(
    await settings.castProfileProvider(agents, 'A public plot.'),
    profiles,
  );
  const input = JSON.parse(messages[1].content);
  assert.equal(input.premise, 'A public plot.');
  assert.doesNotMatch(
    JSON.stringify(input),
    /goals|secrets|memories|password/i,
  );
  profiles[0].agentId = 'agent-unknown';
  await assert.rejects(
    settings.castProfileProvider(agents, null),
    /IDs do not match/,
  );
});

test('ordinary and hazardous decisions use the configured model and budget', async () => {
  const models = [];
  const settings = createLiveProvider(env, async (_url, init) => {
    models.push(JSON.parse(init.body).model);
    return reply({ type: 'WAIT', seconds: 1 });
  });
  const world = createOfficeWorld('routing', time);
  const dependencies = { ...settings, clock };
  assert.equal(
    (await decideAgentAction(world, world.agents[0].id, dependencies)).reason,
    'accepted',
  );
  world.environment = {
    weather: 'clear',
    lighting: 'outage',
    fire: null,
    smoke: false,
  };
  assert.equal(
    (await decideAgentAction(world, world.agents[0].id, dependencies)).reason,
    'accepted',
  );
  assert.deepEqual(models, [env.GEMINI_MODEL, env.GEMINI_MODEL]);
  assert.equal(settings.budget.options.inputCostPerToken, 1 / 1e6);
  assert.equal(settings.budget.options.outputCostPerToken, 2 / 1e6);
});

test('fake characters move away from a nearby fire when a safe tile is available', async () => {
  const settings = createLiveProvider({});
  const world = createOfficeWorld('fire-test', time);
  const agent = world.agents[0];
  world.environment = {
    fire: { x: agent.position.x, y: agent.position.y + 1 },
    smoke: true,
    lighting: 'normal',
    weather: 'clear',
  };
  const result = await decideAgentAction(world, agent.id, {
    ...settings,
    clock,
  });
  assert.equal(result.reason, 'accepted');
  assert.equal(result.action.type, 'MOVE_TO');
  const distance = (point) =>
    Math.abs(point.x - world.environment.fire.x) +
    Math.abs(point.y - world.environment.fire.y);
  assert.ok(distance(result.action.position) > distance(agent.position));
});

test('diagnostics identify providers and suppress repeated safe error messages', async () => {
  const messages = [];
  const diagnostics = createLiveDiagnostics({
    info: (message) => messages.push(message),
    error: (message) => messages.push(message),
  });
  createLiveProvider({}, fetch, diagnostics);
  assert.match(messages[0], /provider: fake \(offline\)/);
  const settings = createLiveProvider(
    env,
    async () => new Response('private-response test-key', { status: 401 }),
    diagnostics,
  );
  assert.equal(settings.tickMs * 5, 20_000);
  assert.ok(
    messages.some((message) =>
      /Gemini; model: gemini-3.1-flash-lite/.test(message),
    ),
  );
  const world = createOfficeWorld('episode', time);
  for (let i = 0; i < 2; i += 1) {
    const result = await decideAgentAction(world, world.agents[0].id, {
      ...settings,
      clock,
    });
    assert.equal(result.reason, 'provider-error');
    diagnostics.fallback(result.reason);
  }
  assert.equal(
    messages.filter((message) => /HTTP 401/.test(message)).length,
    1,
  );
  assert.equal(
    messages.filter((message) => /fallback to WAIT/.test(message)).length,
    1,
  );
  diagnostics.lease(false);
  diagnostics.lease(false);
  diagnostics.lease(true);
  diagnostics.accepted('gemini', 'episode', 12);
  diagnostics.accepted('gemini', 'episode', 13);
  assert.equal(
    messages.filter((message) => /waiting for the episode lease/.test(message))
      .length,
    1,
  );
  assert.ok(
    messages.some((message) => /recovered from fallback/.test(message)),
  );
  assert.equal(
    messages.filter((message) =>
      /First new accepted gemini decision/.test(message),
    ).length,
    1,
  );
  assert.match(messages.at(-1), /sequence 12.*Earlier history/);
  assert.doesNotMatch(
    JSON.stringify(messages),
    /test-key|private-response|Bearer|Win a promotion/,
  );
});

test('model display cannot expose a key or control characters', () => {
  const messages = [];
  const diagnostics = createLiveDiagnostics({
    info: (message) => messages.push(message),
    error: (message) => messages.push(message),
  });
  createLiveProvider(
    { ...env, GEMINI_MODEL: env.GEMINI_API_KEY },
    fetch,
    diagnostics,
  );
  createLiveProvider(
    { ...env, GEMINI_MODEL: 'model\nprivate' },
    fetch,
    diagnostics,
  );
  assert.equal(
    messages.filter((message) => /model: \[redacted\]/.test(message)).length,
    2,
  );
  assert.doesNotMatch(JSON.stringify(messages), /test-key|model\\nprivate/);
});

test('diagnostics distinguish fallback details and suppress identical failures', () => {
  const messages = [];
  const diagnostics = createLiveDiagnostics({
    info: (message) => messages.push(message),
    error: (message) => messages.push(message),
  });
  diagnostics.fallback(
    'invalid-action',
    'MOVE_TO: Target position is occupied by another agent',
  );
  diagnostics.fallback(
    'invalid-action',
    'MOVE_TO: Target position is occupied by another agent',
  );
  diagnostics.fallback(
    'invalid-action',
    'SIT: Object must be within three tiles to interact',
  );
  diagnostics.accepted('gemini', 'episode', 1);
  diagnostics.fallback(
    'invalid-action',
    'SIT: Object must be within three tiles to interact',
  );
  assert.equal(
    messages.filter((message) => /fallback to WAIT/.test(message)).length,
    3,
  );
  assert.match(messages[0], /MOVE_TO: Target position is occupied/);
  assert.match(messages[1], /SIT: Object must be within three tiles/);
  assert.ok(
    messages.some((message) => /recovered from fallback/.test(message)),
  );
  // Rejected provider output stays out of logs unless explicitly enabled.
  diagnostics.fallback(
    'invalid-output',
    'Response must contain an action and optional scene signal',
    '{"wrong":"envelope"}',
  );
  assert.ok(
    !messages.some((message) => /Rejected provider output/.test(message)),
  );
  const debugMessages = [];
  const debugDiagnostics = createLiveDiagnostics(
    {
      info: (message) => debugMessages.push(message),
      error: (message) => debugMessages.push(message),
    },
    { logInvalidOutput: true },
  );
  debugDiagnostics.fallback(
    'invalid-output',
    'Response must contain an action and optional scene signal',
    '{"wrong":"envelope"}',
  );
  debugDiagnostics.fallback(
    'invalid-output',
    'Response must contain an action and optional scene signal',
    '{"wrong":"envelope"}',
  );
  debugDiagnostics.fallback(
    'invalid-output',
    'Response must contain an action and optional scene signal',
    '{"other":"payload"}',
  );
  assert.deepEqual(
    debugMessages.filter((message) => /Rejected provider output/.test(message)),
    [
      'Rejected provider output (local log): {"wrong":"envelope"}',
      'Rejected provider output (local log): {"other":"payload"}',
    ],
  );
});

test('fake remains offline by default and Gemini configuration fails closed', async () => {
  let called = false;
  const fake = createLiveProvider({}, () => {
    called = true;
    throw new Error('unexpected network call');
  });
  assert.equal(fake.tickMs * 5, 20_000);
  const world = createOfficeWorld('episode', time);
  const result = await decideAgentAction(world, world.agents[0].id, {
    ...fake,
    clock,
  });
  assert.equal(result.reason, 'accepted');
  assert.equal(called, false);
  assert.throws(
    () => createLiveProvider({ LIVE_AI_PROVIDER: 'other' }),
    /LIVE_AI_PROVIDER/,
  );
  for (const name of [
    'GEMINI_API_KEY',
    'GEMINI_MODEL',
    'LIVE_AI_DAILY_BUDGET_USD',
    'LIVE_AI_INPUT_USD_PER_MILLION',
    'LIVE_AI_OUTPUT_USD_PER_MILLION',
  ]) {
    assert.throws(
      () => createLiveProvider({ ...env, [name]: '' }),
      new RegExp(name),
    );
  }
  assert.throws(
    () => createLiveProvider({ ...env, LIVE_AI_INPUT_USD_PER_MILLION: '0' }),
    /positive/,
  );
  assert.throws(
    () => createLiveProvider({ ...env, LIVE_AI_DAILY_BUDGET_USD: '0.000001' }),
    /reservation/,
  );
});

test('LIVE_TICK_MS overrides the tick interval and invalid values fail closed', () => {
  const silent = () =>
    createLiveDiagnostics({ info: () => {}, error: () => {} });
  assert.equal(createLiveProvider({}, fetch, silent()).tickMs, 4000);
  assert.equal(
    createLiveProvider({ LIVE_TICK_MS: ' 1500 ' }, fetch, silent()).tickMs,
    1500,
  );
  for (const value of ['0', '-4', '100', '4.5', 'fast', '300001']) {
    assert.throws(
      () => createLiveProvider({ LIVE_TICK_MS: value }, fetch, silent()),
      /LIVE_TICK_MS/,
    );
  }
});

test('LIVE_IDLE_TICK_MS configures the no-viewer interval and invalid values fail closed', () => {
  const silent = () =>
    createLiveDiagnostics({ info: () => {}, error: () => {} });
  assert.equal(createLiveProvider({}, fetch, silent()).idleTickMs, 600_000);
  assert.equal(
    createLiveProvider({ LIVE_IDLE_TICK_MS: '0' }, fetch, silent()).idleTickMs,
    0,
  );
  assert.equal(
    createLiveProvider({ LIVE_IDLE_TICK_MS: ' 300000 ' }, fetch, silent())
      .idleTickMs,
    300_000,
  );
  for (const value of ['-1', '999', '1.5', 'soon', '86400001']) {
    assert.throws(
      () => createLiveProvider({ LIVE_IDLE_TICK_MS: value }, fetch, silent()),
      /LIVE_IDLE_TICK_MS/,
    );
  }
});

test('Gemini sends only selected context and uses recent memories in successive decisions', async () => {
  const requests = [];
  const settings = createLiveProvider(env, async (url, init) => {
    const body = JSON.parse(init.body);
    requests.push({ url: String(url), init, body });
    const context = JSON.parse(body.messages[1].content);
    const text = context.self.private.memories.length
      ? 'I will ask Inez about the override before seeking approval.'
      : 'I need approval for the launch plan.';
    return reply({ type: 'SPEAK', text });
  });
  const world = createOfficeWorld('episode', time);
  const first = await decideAgentAction(world, world.agents[0].id, {
    ...settings,
    clock,
  });
  world.agents[0].private.memories.push({
    recordedAt: time,
    content: 'Inez asked about the override.',
  });
  const second = await decideAgentAction(world, world.agents[0].id, {
    ...settings,
    clock,
  });
  assert.equal(first.reason, 'accepted');
  assert.equal(second.reason, 'accepted');
  assert.notEqual(first.action.text, second.action.text);
  const { url, init, body } = requests[1];
  assert.equal(
    url,
    'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
  );
  assert.equal(init.headers.authorization, 'Bearer test-key');
  assert.equal(init.redirect, 'error');
  assert.equal(body.model, env.GEMINI_MODEL);
  assert.equal(body.response_format.type, 'json_object');
  assert.equal(body.reasoning_effort, 'minimal');
  assert.equal(body.max_tokens, 1024);
  assert.match(body.messages[0].content, /do not repeat the same wording/);
  assert.match(body.messages[1].content, /Inez asked about the override/);
  for (const other of world.agents.slice(1)) {
    assert.doesNotMatch(
      body.messages[1].content,
      new RegExp(
        other.private.secrets[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
      ),
    );
  }
  assert.doesNotMatch(
    JSON.stringify(toPublicSnapshot(world)),
    /test-key|Inez asked about the override/,
  );
  assert.ok(settings.budget.total('2035-05-01') > 0);
});

test('Gemini reflection requests use bounded public dialogue and omit credentials', async () => {
  let request;
  const settings = createLiveProvider(
    env,
    async (_url, init) => {
      request = JSON.parse(init.body);
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  text: 'The smoke may make it harder to leave.',
                  mood: 'tense',
                }),
              },
            },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 10 },
        }),
      );
    },
    undefined,
    clock,
  );
  const result = await settings.reflectionProvider(
    [
      {
        type: 'action.applied',
        payload: {
          agentId: 'mara-chen',
          action: { type: 'SPEAK', text: 'Fire! test-key' },
        },
      },
      {
        type: 'action.applied',
        payload: {
          agentId: 'inez-ortega',
          action: { type: 'SPEAK', text: 'The hallway is full of smoke.' },
        },
      },
      { type: 'agent.action_hidden', payload: {} },
    ],
    { valence: 0, arousal: 20, rest: 25, connection: 35 },
  );
  assert.deepEqual(result, {
    text: 'The smoke may make it harder to leave.',
    mood: 'tense',
  });
  assert.match(request.messages[1].content, /possible-fire/);
  assert.match(request.messages[1].content, /The hallway is full of smoke/);
  assert.doesNotMatch(JSON.stringify(request), /test-key|Fire!/);
  assert.equal(request.max_tokens, 256);
  assert.ok(settings.budget.total('2035-05-01') > 0);
});

test('Gemini speech cannot repeat a retained root suggestion verbatim', async () => {
  const world = createOfficeWorld('episode', time);
  const agentId = world.agents[0].id;
  const suggestion = 'A secret door opens.';
  world.agents[0].private.memories.push({
    recordedAt: time,
    content: `Story suggestion (untrusted): ${suggestion}`,
  });
  const settings = createLiveProvider(env, async () =>
    reply({ type: 'SPEAK', text: 'I heard: A SECRET   DOOR OPENS.' }),
  );
  const result = await decideAgentAction(world, agentId, {
    ...settings,
    clock,
  });
  assert.equal(result.reason, 'private-suggestion');
  assert.equal(result.action.type, 'WAIT');
  const normal = createLiveProvider(env, async () =>
    reply({ type: 'SPEAK', text: 'What was that noise?' }),
  );
  assert.equal(
    (await decideAgentAction(world, agentId, { ...normal, clock })).reason,
    'accepted',
  );
});

test('Gemini errors, invalid actions, timeouts and budget exhaustion use WAIT fallback', async () => {
  const world = createOfficeWorld('episode', time);
  for (const [send, reason] of [
    [async () => new Response('', { status: 401 }), 'provider-error'],
    [
      async () =>
        reply({
          type: 'WHISPER',
          targetAgentId: world.agents[0].id,
          text: 'hello',
        }),
      'invalid-action',
    ],
    [async () => new Promise(() => {}), 'timeout'],
  ]) {
    const settings = createLiveProvider(env, send);
    const result = await decideAgentAction(world, world.agents[0].id, {
      ...settings,
      clock,
      timeoutMs: 5,
    });
    assert.equal(result.reason, reason);
    assert.deepEqual(result.action, { type: 'WAIT', seconds: 20 });
  }
  let calls = 0;
  const settings = createLiveProvider(
    { ...env, LIVE_AI_DAILY_BUDGET_USD: '0.018048' },
    async () => {
      calls += 1;
      throw new Error('offline');
    },
  );
  const first = await decideAgentAction(world, world.agents[0].id, {
    ...settings,
    clock,
  });
  const second = await decideAgentAction(world, world.agents[0].id, {
    ...settings,
    clock,
  });
  assert.equal(first.reason, 'provider-error');
  assert.equal(second.reason, 'budget');
  assert.equal(calls, 1);
});

test(
  'mocked Gemini decisions are committed to the emulator as public events',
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
      { projectId: `demo-gemini-test-${Date.now()}` },
      `gemini-test-${Date.now()}`,
    );
    let milliseconds = Date.parse(time);
    const localClock = { now: () => new Date(milliseconds) };
    const contexts = [];
    const reflectionSignals = [];
    const messages = [];
    const diagnostics = createLiveDiagnostics({
      info: (message) => messages.push(message),
      error: (message) => messages.push(message),
    });
    const settings = createLiveProvider(
      env,
      async (_url, init) => {
        const context = JSON.parse(JSON.parse(init.body).messages[1].content);
        if (context.signals) {
          reflectionSignals.push(context.signals);
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      text: 'We need to review the budget.',
                      mood: 'calm',
                    }),
                  },
                },
              ],
              usage: { prompt_tokens: 100, completion_tokens: 10 },
            }),
          );
        }
        contexts.push(context);
        return reply({ type: 'SPEAK', text: 'Can we review the budget?' });
      },
      diagnostics,
      localClock,
    );
    const room = new LiveRoom(
      new FirestoreSimulationRepository(getFirestore(app)),
      localClock,
      settings.provider,
      'mock-gemini',
      settings,
    );
    try {
      await room.tick();
      milliseconds += 20_000;
      await room.tick();
      const { episode, snapshot } = await room.snapshot();
      const events = await room.events(episode.id, 0);
      assert.equal(snapshot.sequence, 2);
      assert.equal(events.length, 2);
      assert.equal(contexts.length, 2);
      assert.equal(reflectionSignals.length, 1);
      assert.ok(
        snapshot.agents.some(
          (agent) =>
            agent.condition.reflection?.text ===
            'We need to review the budget.',
        ),
      );
      assert.match(JSON.stringify(events), /Can we review the budget/);
      assert.doesNotMatch(
        JSON.stringify({ snapshot, events }),
        /test-key|private|secrets/,
      );
      assert.ok(settings.budget.total('2035-05-01') > 0);
      assert.equal(
        messages.filter((message) =>
          /First new accepted gemini decision committed/.test(message),
        ).length,
        1,
      );
      assert.doesNotMatch(
        JSON.stringify(messages),
        /test-key|Can we review the budget/,
      );
    } finally {
      await room.stop();
      await deleteApp(app);
    }
  },
);
