import { z } from 'zod';
import { CreditBalanceSchema } from './credits.ts';
import { objectAffordance, objectEffects } from './object-affordances.ts';

export type { ObjectEffect } from './object-affordances.ts';
export { isObjectInRange, objectAffordance } from './object-affordances.ts';

export const ContractVersionSchema = z.literal(1);
export const SpeechDeliverySchema = z.enum(['shouting', 'crying']);
export type SpeechDelivery = z.infer<typeof SpeechDeliverySchema>;

export function formatSpeech(text: string, delivery?: SpeechDelivery): string {
  return delivery ? `[${delivery}] ${text}` : text;
}

export const AgentIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[\w-]+$/);
export const SocialInteractionSchema = z.enum([
  'wave',
  'nod',
  'point',
  'handshake',
  'high-five',
  'fist-bump',
  'shoulder-pat',
  'hug',
  'kiss',
  'push',
  'slap',
  'punch',
  'kick',
]);
export type SocialInteraction = z.infer<typeof SocialInteractionSchema>;

export function socialInteractionRange(interaction: SocialInteraction): number {
  return interaction === 'wave' ||
    interaction === 'nod' ||
    interaction === 'point'
    ? 5
    : 1;
}

export const PlannerUnsupportedReasonSchema = z.enum([
  'ambiguous',
  'unsupported-consequence',
  'unsafe',
  'other',
]);

export const RootDiagnosticSchema = z
  .object({
    at: z.string().datetime(),
    kind: z.enum([
      'queued',
      'duplicate',
      'enqueue-error',
      'intervention-committed',
      'provider-started',
      'provider-usage',
      'decision-finished',
      'action-committed',
      'decision-unavailable',
      'worker-error',
      'director-finished',
    ]),
    queueSequence: z.number().int().positive().optional(),
    directorSequence: z.number().int().positive().optional(),
    queueError: z
      .enum(['conflict', 'discarded', 'full', 'unavailable'])
      .optional(),
    episodeId: z.string().min(1).max(64).optional(),
    worldSequence: z.number().int().nonnegative().optional(),
    agentId: AgentIdSchema.optional(),
    provider: z.enum(['fake', 'gemini']).optional(),
    purpose: z
      .enum([
        'reflection',
        'director',
        'moderation',
        'suggestion-assessment',
        'office-setup',
      ])
      .optional(),
    suggestionsInContext: z.number().int().min(0).max(100).optional(),
    reason: z
      .enum([
        'accepted',
        'budget',
        'context-too-large',
        'timeout',
        'provider-error',
        'invalid-usage',
        'invalid-output',
        'invalid-action',
        'private-suggestion',
        'unsupported',
        'impossible',
      ])
      .optional(),
    detail: z.string().max(200).optional(),
    validationIssues: z.string().max(200).optional(),
    plannerUnsupportedReason: PlannerUnsupportedReasonSchema.optional(),
    suggestionFailure: z
      .enum([
        'A partially executed plan belongs to another episode',
        'Remaining plan failed world-rule preflight',
        'Remaining plan has no executable step',
        'A previous consequence belongs to another episode',
        'Planner could not represent the suggestion',
        'Animal removal could not be identified unambiguously',
        'Plan contains duplicate proposed object IDs',
        'Plan contains an unsupported scene object',
        'Suggestion plan normalization failed',
        'Proposed speech failed privacy or safety checks',
        'Proposed speech was rejected by moderation',
        'Proposed plan failed world-rule preflight',
        'Plan did not pass the relevance assessment',
      ])
      .optional(),
    outputShape: z.string().max(1500).optional(),
    actionType: z
      .enum([
        'MOVE_TO',
        'SPEAK',
        'WHISPER',
        'INTERACT',
        'USE_OBJECT',
        'WAIT',
        'SIT',
        'SLEEP',
        'REACT',
      ])
      .optional(),
    inputTokens: z.number().int().nonnegative().optional(),
    outputTokens: z.number().int().nonnegative().optional(),
    estimatedCost: z.number().nonnegative().optional(),
  })
  .strict();
export const RootDiagnosticsSchema = z
  .object({
    history: z.literal('current-process-only'),
    entries: z.array(RootDiagnosticSchema).max(200),
  })
  .strict();
export type RootDiagnostic = z.infer<typeof RootDiagnosticSchema>;
export const ObjectIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[\w-]+$/);

export const PositionSchema = z
  .object({
    x: z.number().int().nonnegative(),
    y: z.number().int().nonnegative(),
  })
  .strict();

export const MapSchema = z
  .object({
    id: z.string().min(1).max(64),
    width: z.number().int().min(1).max(256),
    height: z.number().int().min(1).max(256),
  })
  .strict();

export const AgentStatusSchema = z.enum([
  'idle',
  'moving',
  'speaking',
  'sitting',
  'sleeping',
]);

export const AgentNarrativeSchema = z
  .object({
    traits: z.array(z.string().min(1).max(120)).min(1).max(10),
    needs: z.array(z.string().min(1).max(240)).min(1).max(10),
    thoughts: z.array(z.string().min(1).max(500)).min(1).max(10),
    history: z.string().min(1).max(1000),
  })
  .strict();

export const PublicThoughtSchema = z.enum([
  'safety',
  'help',
  'danger',
  'work',
  'listen',
  'uncertain',
  'positive',
  'calm',
]);
const PublicReflectionTextSchema = z
  .string()
  .refine(
    (text) =>
      [...text].every((char) => {
        const code = char.charCodeAt(0);
        return code >= 32 && (code < 127 || code > 159);
      }),
    'Control characters are not allowed',
  )
  .trim()
  .min(1)
  .max(240);
export const PublicReflectionDecisionSchema = z
  .object({
    text: PublicReflectionTextSchema,
    mood: z.enum([
      'calm',
      'alert',
      'tense',
      'low',
      'positive',
      'hopeful',
      'joyful',
      'excited',
      'anxious',
      'sad',
      'distressed',
    ]),
  })
  .strict();
export const PublicReflectionSchema = z.union([
  z
    .object({
      thought: PublicThoughtSchema,
      basedOnSequence: z.number().int().positive(),
    })
    .strict(),
  z
    .object({
      text: PublicReflectionTextSchema,
      basedOnSequence: z.number().int().positive(),
    })
    .strict(),
]);

export const CharacterConditionSchema = z
  .object({
    mood: z
      .object({
        valence: z.number().min(-100).max(100),
        arousal: z.number().min(0).max(100),
      })
      .strict(),
    needs: z
      .object({
        rest: z.number().min(0).max(100),
        connection: z.number().min(0).max(100),
      })
      .strict(),
    personality: z
      .object({
        sociability: z.number().int().min(0).max(100),
        reactivity: z.number().int().min(0).max(100),
      })
      .strict(),
    reflection: PublicReflectionSchema.optional(),
  })
  .strict();

export const CharacterDynamicsSchema = CharacterConditionSchema.extend({
  version: z.literal(1),
  updatedAt: z.string().datetime(),
  evidence: z
    .object({
      sociability: z.number().int().min(0).max(4),
      reactivity: z.number().int().min(-4).max(4),
      sociabilityChangedAt: z.string().datetime(),
      reactivityChangedAt: z.string().datetime(),
    })
    .strict(),
})
  .strict()
  .superRefine((state, context) => {
    if (
      Date.parse(state.evidence.sociabilityChangedAt) >
        Date.parse(state.updatedAt) ||
      Date.parse(state.evidence.reactivityChangedAt) >
        Date.parse(state.updatedAt)
    ) {
      context.addIssue({
        code: 'custom',
        message: 'Personality changes cannot follow the dynamics update',
        path: ['evidence'],
      });
    }
  });

const CharacterUpdateSchema = z
  .object({ agentId: AgentIdSchema, dynamics: CharacterDynamicsSchema })
  .strict();
const PublicCharacterUpdateSchema = z
  .object({ agentId: AgentIdSchema, condition: CharacterConditionSchema })
  .strict();
const characterUpdates = <T extends z.ZodType<{ agentId: string }>>(item: T) =>
  z
    .array(item)
    .length(5)
    .refine(
      (updates) => new Set(updates.map((update) => update.agentId)).size === 5,
      'Character update IDs must be unique',
    );

export const BackgroundInfluenceSchema = z
  .object({
    id: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[\w-]+$/),
    past: z.string().min(1).max(400),
    tendency: z.enum([
      'distracted',
      'guarded',
      'driven',
      'sociable',
      'supportive',
      'reflective',
      'playful',
      'confident',
      'irritable',
    ]),
    strength: z.enum(['subtle', 'noticeable']),
  })
  .strict();
export type BackgroundInfluence = z.infer<typeof BackgroundInfluenceSchema>;

const PublicRoleSchema = z.enum([
  'accountant',
  'administrator',
  'analyst',
  'architect',
  'artist',
  'assistant',
  'auditor',
  'chef',
  'consultant',
  'designer',
  'director',
  'doctor',
  'editor',
  'engineer',
  'finance lead',
  'graphic designer',
  'human resources manager',
  'intern',
  'journalist',
  'manager',
  'marketer',
  'nurse',
  'office manager',
  'operations director',
  'project manager',
  'product designer',
  'product manager',
  'receptionist',
  'researcher',
  'salesperson',
  'scientist',
  'security guard',
  'software engineer',
  'teacher',
  'technician',
  'writer',
]);
const PublicTraitSchema = z.enum([
  'ambitious',
  'analytical',
  'calm',
  'careful',
  'cautious',
  'cheerful',
  'confident',
  'creative',
  'curious',
  'diligent',
  'empathetic',
  'friendly',
  'funny',
  'generous',
  'honest',
  'inventive',
  'kind',
  'loyal',
  'methodical',
  'optimistic',
  'organized',
  'patient',
  'persuasive',
  'playful',
  'pragmatic',
  'quiet',
  'reliable',
  'reserved',
  'sociable',
  'thoughtful',
  'witty',
]);
const PublicGeneratedProfileSchema = z
  .object({
    role: PublicRoleSchema.optional(),
    traits: z.array(PublicTraitSchema).max(5),
  })
  .strict();

export const ReviewedCastProfileSchema = z
  .object({
    agentId: AgentIdSchema,
    role: z.string().trim().min(1).max(120),
    age: z.number().int().min(18).max(99).optional(),
    traits: z.array(z.string().trim().min(1).max(120)).min(1).max(5),
    history: z.string().trim().min(1).max(500),
    publicGoal: z.string().trim().min(1).max(240).optional(),
  })
  .strict();

export const ReviewedCastProfilesSchema = z
  .array(ReviewedCastProfileSchema)
  .length(5)
  .refine(
    (profiles) =>
      new Set(profiles.map((profile) => profile.agentId)).size === 5,
    'Character IDs must be distinct',
  );

export const PublishCastRequestSchema = z
  .object({
    expectedEpisodeId: z.string().min(1).max(128),
    profiles: ReviewedCastProfilesSchema,
  })
  .strict();

export const AgentPrivateStateSchema = z
  .object({
    goals: z.array(z.string().min(1).max(240)).max(20),
    secrets: z.array(z.string().min(1).max(500)).max(20),
    setup: z
      .object({
        premise: z.string().min(1).max(500),
        role: z.string().min(1).max(120),
        age: z.number().int().min(18).max(99).optional(),
        traits: z.array(z.string().min(1).max(120)).min(1).max(5),
        historyDraft: z.string().min(1).max(500).optional(),
        publicProfile: PublicGeneratedProfileSchema.optional(),
      })
      .strict()
      .optional(),
    memories: z
      .array(
        z
          .object({
            recordedAt: z.string().datetime(),
            content: z.string().min(1).max(1000),
            provenance: z
              .enum([
                'direct-observation',
                'reported-speech',
                'private-whisper',
                'root-suggestion',
                'authoritative-event',
              ])
              .optional(),
            sourceSequence: z.number().int().nonnegative().optional(),
            sourceEventId: z.string().min(1).max(128).optional(),
            importance: z.number().int().min(0).max(100).optional(),
            certainty: z.number().min(0).max(1).optional(),
          })
          .strict(),
      )
      .max(100),
    narrative: AgentNarrativeSchema.optional(),
    backgroundInfluence: BackgroundInfluenceSchema.optional(),
  })
  .strict();

export const RoomThemeSchema = z.enum([
  'office',
  'cafe',
  'studio',
  'library',
  'workshop',
]);
export type RoomTheme = z.infer<typeof RoomThemeSchema>;

export const ScenarioIdSchema = z.enum([
  'the-open-office',
  'the-family',
  'the-party',
  'the-cabin',
  'the-spaceship',
  'the-roommates',
]);
export type ScenarioId = z.infer<typeof ScenarioIdSchema>;

export const OfficeSetupSchema = z
  .object({
    premise: z.string().trim().min(1).max(500),
    roomTheme: RoomThemeSchema.optional(),
    cast: z
      .array(
        z
          .object({
            name: z
              .string()
              .trim()
              .min(1)
              .max(80)
              .regex(/^[\p{L}\p{M}][\p{L}\p{M} .'-]*$/u),
            role: z.string().trim().min(1).max(120),
            age: z.number().int().min(18).max(99),
            goal: z.string().trim().min(1).max(240),
            secret: z.string().trim().min(1).max(500),
            traits: z.array(z.string().trim().min(1).max(120)).min(1).max(5),
            historyDraft: z.string().trim().min(1).max(500).optional(),
          })
          .strict(),
      )
      .length(5),
  })
  .strict()
  .refine(
    ({ cast }) =>
      new Set(cast.map(({ name }) => name.normalize('NFKC').toLowerCase()))
        .size === 5,
    'Character names must be distinct',
  )
  .refine(
    ({ premise, cast }) =>
      cast.every((agent, index) => {
        const secret = agent.secret.normalize('NFKC').toLowerCase();
        if (secret.length < 8) return true;
        const otherContext = cast.flatMap((other, otherIndex) => [
          other.name,
          ...(otherIndex === index
            ? []
            : [other.role, other.goal, ...other.traits]),
        ]);
        return [premise, ...otherContext].every(
          (text) => !text.normalize('NFKC').toLowerCase().includes(secret),
        );
      }),
    'Private secrets must not be copied into shared or other character setup',
  );
export type OfficeSetup = z.infer<typeof OfficeSetupSchema>;

export const AgentStateSchema = z
  .object({
    id: AgentIdSchema,
    name: z.string().min(1).max(80),
    position: PositionSchema,
    status: AgentStatusSchema,
    dynamics: CharacterDynamicsSchema.optional(),
    private: AgentPrivateStateSchema,
  })
  .strict();

export const AnimalKindSchema = z.enum([
  'dog',
  'cat',
  'bird',
  'rabbit',
  'cow',
  'horse',
  'sheep',
  'pig',
  'goat',
  'chicken',
  'duck',
  'turtle',
  'fox',
  'elephant',
  'lion',
  'tiger',
  'bear',
  'monkey',
  'penguin',
  'deer',
  'frog',
  'animal',
]);

export const MapObjectKindSchema = z.enum([
  'power-switch',
  'chair',
  'armchair',
  'sofa',
  'couch',
  'stool',
  'bench',
  'swing',
  'ottoman',
  'cushion',
  'table',
  'door',
  'bed',
  'desk',
  'phone',
  'computer',
  'tv',
  'radio',
  'speaker',
  'clock',
  'fan',
  'air-conditioner',
  'window',
  'refrigerator',
  'oven',
  'stove',
  'microwave',
  'coffee-machine',
  'kettle',
  'toaster',
  'sink',
  'toilet',
  'shower',
  'bathtub',
  'washing-machine',
  'dryer',
  'vending-machine',
  'arcade-machine',
  'treadmill',
  'weights',
  'yoga-mat',
  'punching-bag',
  'piano',
  'guitar',
  'drums',
  'dartboard',
  'bookshelf',
  'whiteboard',
  'printer',
  'locker',
  'fireplace',
  'extinguisher',
  'fountain',
  'trash-can',
  'umbrella',
  'plant',
  ...AnimalKindSchema.options,
  'person',
  'child',
  'worker',
  'box',
  'book',
  'cup',
  'lamp',
  'ball',
  'bicycle',
  'cactus',
  'small-plant',
  'tall-plant',
  'flower-pot',
  'shelf',
  'cabinet',
  'rug',
  'other',
]);

export function isSceneCharacterKind(
  kind: z.infer<typeof MapObjectKindSchema>,
): boolean {
  return (
    AnimalKindSchema.safeParse(kind).success ||
    kind === 'person' ||
    kind === 'child' ||
    kind === 'worker'
  );
}

export function isSittableObjectKind(
  kind: z.infer<typeof MapObjectKindSchema>,
): boolean {
  return (
    kind === 'chair' ||
    kind === 'armchair' ||
    kind === 'sofa' ||
    kind === 'couch' ||
    kind === 'stool' ||
    kind === 'bench' ||
    kind === 'swing' ||
    kind === 'ottoman' ||
    kind === 'bed'
  );
}

export function isSleepableObjectKind(
  kind: z.infer<typeof MapObjectKindSchema>,
): boolean {
  return kind === 'bed' || kind === 'couch' || kind === 'sofa';
}

export const MapObjectSchema = z
  .object({
    id: ObjectIdSchema,
    kind: MapObjectKindSchema,
    position: PositionSchema,
  })
  .strict();

export const EnvironmentSchema = z
  .object({
    weather: z.enum(['clear', 'rain', 'storm', 'snow']),
    lighting: z.enum(['normal', 'outage']),
    fire: PositionSchema.nullable(),
    smoke: z.boolean(),
    extraObjectIds: z.array(ObjectIdSchema).max(24).optional(),
  })
  .strict();

export const ScenarioStateSchema = z.discriminatedUnion('scenarioId', [
  z
    .object({
      scenarioId: z.literal('the-family'),
      choresRemaining: z.number().int().min(0).max(3),
    })
    .strict(),
  z
    .object({
      scenarioId: z.literal('the-party'),
      refreshments: z.number().int().min(0).max(5),
      musicPlaying: z.boolean(),
    })
    .strict(),
  z
    .object({
      scenarioId: z.literal('the-cabin'),
      fuel: z.number().int().min(0).max(3),
      fuelSupply: z.number().int().min(0).max(2),
      heating: z.boolean(),
    })
    .strict(),
  z
    .object({
      scenarioId: z.literal('the-spaceship'),
      energy: z.number().int().min(0).max(3),
      missionStage: z.number().int().min(0).max(3),
    })
    .strict(),
  z
    .object({
      scenarioId: z.literal('the-roommates'),
      choresRemaining: z.number().int().min(0).max(3),
      turnAgentId: AgentIdSchema.nullable(),
      turnStartedSequence: z.number().int().nonnegative().nullable(),
      waitingAgentIds: z.array(AgentIdSchema).max(4),
    })
    .strict()
    .refine(
      (state) =>
        (state.turnAgentId === null) === (state.turnStartedSequence === null) &&
        new Set(state.waitingAgentIds).size === state.waitingAgentIds.length &&
        !state.waitingAgentIds.includes(state.turnAgentId ?? '') &&
        (state.turnAgentId !== null || state.waitingAgentIds.length === 0),
      'Invalid shared-space turn',
    ),
]);
export type ScenarioState = z.infer<typeof ScenarioStateSchema>;

export const SceneChangeSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('fire'),
      position: PositionSchema.nullable(),
      smoke: z.boolean(),
    })
    .strict(),
  z
    .object({
      type: z.literal('lighting'),
      lighting: EnvironmentSchema.shape.lighting,
    })
    .strict(),
  z
    .object({
      type: z.literal('weather'),
      weather: EnvironmentSchema.shape.weather,
    })
    .strict(),
  z.object({ type: z.literal('add-object'), object: MapObjectSchema }).strict(),
  z
    .object({ type: z.literal('remove-object'), objectId: ObjectIdSchema })
    .strict(),
]);
export type Environment = z.infer<typeof EnvironmentSchema>;
export type SceneChange = z.infer<typeof SceneChangeSchema>;
export const DirectorOutputSchema = z.discriminatedUnion('outcome', [
  z
    .object({ outcome: z.literal('change'), change: SceneChangeSchema })
    .strict(),
  z
    .object({
      outcome: z.literal('change-multiple'),
      changes: z.array(SceneChangeSchema).min(2).max(5),
    })
    .strict(),
  z
    .object({
      outcome: z.literal('change-and-social'),
      changes: z.array(SceneChangeSchema).min(1).max(5),
    })
    .strict(),
  z.object({ outcome: z.literal('unsupported') }).strict(),
  z.object({ outcome: z.literal('none') }).strict(),
  z.object({ outcome: z.literal('social') }).strict(),
]);
export type DirectorOutput = z.infer<typeof DirectorOutputSchema>;

function isWithinMap(
  position: z.infer<typeof PositionSchema>,
  map: z.infer<typeof MapSchema>,
) {
  return position.x < map.width && position.y < map.height;
}

export const WorldStateSchema = z
  .object({
    version: ContractVersionSchema,
    episodeId: z.string().min(1).max(128),
    sequence: z.number().int().nonnegative(),
    updatedAt: z.string().datetime(),
    map: MapSchema,
    agents: z.array(AgentStateSchema).length(5),
    objects: z.array(MapObjectSchema),
    environment: EnvironmentSchema.optional(),
    scenarioState: ScenarioStateSchema.optional(),
  })
  .strict()
  .superRefine((world, context) => {
    const agentIds = world.agents.map((agent) => agent.id);
    if (new Set(agentIds).size !== agentIds.length) {
      context.addIssue({
        code: 'custom',
        message: 'Agent IDs must be unique',
        path: ['agents'],
      });
    }
    if (
      world.scenarioState?.scenarioId === 'the-roommates' &&
      ((world.scenarioState.turnAgentId !== null &&
        !agentIds.includes(world.scenarioState.turnAgentId)) ||
        world.scenarioState.waitingAgentIds.some(
          (id) => !agentIds.includes(id),
        ) ||
        (world.scenarioState.turnStartedSequence !== null &&
          world.scenarioState.turnStartedSequence > world.sequence))
    ) {
      context.addIssue({
        code: 'custom',
        message: 'Shared-space turn must belong to an agent',
        path: ['scenarioState', 'turnAgentId'],
      });
    }

    const objectIds = world.objects.map((object) => object.id);
    if (new Set(objectIds).size !== objectIds.length) {
      context.addIssue({
        code: 'custom',
        message: 'Map object IDs must be unique',
        path: ['objects'],
      });
    }

    world.agents.forEach((agent, index) => {
      if (!isWithinMap(agent.position, world.map)) {
        context.addIssue({
          code: 'custom',
          message: 'Agent position must be within the map',
          path: ['agents', index, 'position'],
        });
      }
      if (
        agent.dynamics &&
        Date.parse(agent.dynamics.updatedAt) > Date.parse(world.updatedAt)
      ) {
        context.addIssue({
          code: 'custom',
          message: 'Character dynamics cannot follow the world update',
          path: ['agents', index, 'dynamics', 'updatedAt'],
        });
      }
    });

    world.objects.forEach((object, index) => {
      if (!isWithinMap(object.position, world.map)) {
        context.addIssue({
          code: 'custom',
          message: 'Object position must be within the map',
          path: ['objects', index, 'position'],
        });
        if (
          world.environment?.fire &&
          !isWithinMap(world.environment.fire, world.map)
        ) {
          context.addIssue({
            code: 'custom',
            message: 'Fire must be within the map',
            path: ['environment', 'fire'],
          });
        }
      }
    });
  });

export const PublicAgentSnapshotSchema = z
  .object({
    id: AgentIdSchema,
    name: z.string().min(1).max(80),
    position: PositionSchema,
    status: AgentStatusSchema,
    narrative: AgentNarrativeSchema.optional(),
    profile: PublicGeneratedProfileSchema.optional(),
    reviewedProfile: ReviewedCastProfileSchema.omit({
      agentId: true,
    }).optional(),
    condition: CharacterConditionSchema.optional(),
  })
  .strict();

export const PublicSnapshotSchema = z
  .object({
    version: ContractVersionSchema,
    episodeId: z.string().min(1).max(128),
    sequence: z.number().int().nonnegative(),
    capturedAt: z.string().datetime(),
    map: MapSchema,
    agents: z.array(PublicAgentSnapshotSchema).length(5),
    objects: z.array(MapObjectSchema),
    environment: EnvironmentSchema.optional(),
    scenarioState: ScenarioStateSchema.optional(),
  })
  .strict()
  .superRefine((snapshot, context) => {
    const agentIds = snapshot.agents.map((agent) => agent.id);
    if (new Set(agentIds).size !== agentIds.length) {
      context.addIssue({
        code: 'custom',
        message: 'Agent IDs must be unique',
        path: ['agents'],
      });
    }
    if (
      snapshot.scenarioState?.scenarioId === 'the-roommates' &&
      ((snapshot.scenarioState.turnAgentId !== null &&
        !agentIds.includes(snapshot.scenarioState.turnAgentId)) ||
        snapshot.scenarioState.waitingAgentIds.some(
          (id) => !agentIds.includes(id),
        ) ||
        (snapshot.scenarioState.turnStartedSequence !== null &&
          snapshot.scenarioState.turnStartedSequence > snapshot.sequence))
    ) {
      context.addIssue({
        code: 'custom',
        message: 'Shared-space turn must belong to an agent',
        path: ['scenarioState', 'turnAgentId'],
      });
    }

    const objectIds = snapshot.objects.map((object) => object.id);
    if (new Set(objectIds).size !== objectIds.length) {
      context.addIssue({
        code: 'custom',
        message: 'Map object IDs must be unique',
        path: ['objects'],
      });
    }

    snapshot.agents.forEach((agent, index) => {
      if (!isWithinMap(agent.position, snapshot.map)) {
        context.addIssue({
          code: 'custom',
          message: 'Agent position must be within the map',
          path: ['agents', index, 'position'],
        });
      }
    });

    snapshot.objects.forEach((object, index) => {
      if (!isWithinMap(object.position, snapshot.map)) {
        context.addIssue({
          code: 'custom',
          message: 'Object position must be within the map',
          path: ['objects', index, 'position'],
        });
        if (
          snapshot.environment?.fire &&
          !isWithinMap(snapshot.environment.fire, snapshot.map)
        ) {
          context.addIssue({
            code: 'custom',
            message: 'Fire must be within the map',
            path: ['environment', 'fire'],
          });
        }
      }
    });
  });

export const PublicEpisodeSchema = z
  .object({
    id: z.string().min(1).max(128),
    scenarioId: z.string().min(1).max(64),
    scenario: z.string().min(1).max(120),
    startsAt: z.string().datetime(),
    endsAt: z.string().datetime(),
  })
  .strict();
export type PublicEpisode = z.infer<typeof PublicEpisodeSchema>;

export const PublicRoomSchema = z
  .object({
    episode: PublicEpisodeSchema,
    snapshot: PublicSnapshotSchema,
  })
  .strict()
  .refine((room) => room.episode.id === room.snapshot.episodeId, {
    message: 'Snapshot must belong to the episode',
  });

export const PublicReplaySchema = z
  .object({
    episode: PublicEpisodeSchema,
    snapshot: PublicSnapshotSchema,
    throughSequence: z.number().int().nonnegative().safe(),
  })
  .strict()
  .refine(
    ({ episode, snapshot }) =>
      episode.id === snapshot.episodeId && snapshot.sequence === 0,
    { message: 'Replay requires the initial snapshot of the episode' },
  );

export const PublicEpisodeRecapSchema = z
  .object({
    episodeId: z.string().min(1).max(128),
    summary: z.string().trim().min(1).max(900),
    highlights: z.array(z.string().trim().min(1).max(200)).min(1).max(5),
    generatedAt: z.string().datetime(),
    throughSequence: z.number().int().nonnegative().safe(),
  })
  .strict();
export type PublicEpisodeRecap = z.infer<typeof PublicEpisodeRecapSchema>;

export const PublicReplayCatalogEntrySchema = z
  .object({
    episode: PublicEpisodeSchema,
    eventCount: z.number().int().nonnegative().safe(),
    current: z.boolean(),
  })
  .strict();

export const PublicReplayCatalogSchema = z
  .object({
    replays: z.array(PublicReplayCatalogEntrySchema).max(100),
  })
  .strict();
export type PublicReplayCatalog = z.infer<typeof PublicReplayCatalogSchema>;

export const PublicRoomStatsSchema = z
  .object({
    workerStartedAt: z.string().datetime(),
    viewers: z.number().int().nonnegative(),
    contributors: z.number().int().nonnegative(),
  })
  .strict();

export const SimulationControlSchema = z
  .object({ running: z.boolean() })
  .strict();

export const PublicSimulationStatusSchema = SimulationControlSchema.extend({
  waitingForViewers: z.boolean(),
});

export const PrivateSnapshotSchema = z
  .object({
    version: ContractVersionSchema,
    episodeId: z.string().min(1).max(128),
    sequence: z.number().int().nonnegative(),
    capturedAt: z.string().datetime(),
    agent: z
      .object({
        id: AgentIdSchema,
        private: AgentPrivateStateSchema,
      })
      .strict(),
  })
  .strict();

export const AgentActionSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('MOVE_TO'),
      position: PositionSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('SPEAK'),
      text: z.string().min(1).max(500),
      delivery: SpeechDeliverySchema.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('WHISPER'),
      targetAgentId: AgentIdSchema,
      text: z.string().min(1).max(500),
    })
    .strict(),
  z
    .object({
      type: z.literal('INTERACT'),
      targetAgentId: AgentIdSchema,
      interaction: SocialInteractionSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('USE_OBJECT'),
      objectId: ObjectIdSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('WAIT'),
      seconds: z.number().int().min(1).max(300),
    })
    .strict(),
  z
    .object({
      type: z.literal('SIT'),
      objectId: ObjectIdSchema,
    })
    .strict(),
  z.object({ type: z.literal('SLEEP') }).strict(),
  z
    .object({
      type: z.literal('REACT'),
      reaction: z.enum(['happy', 'sad', 'angry', 'surprised', 'neutral']),
    })
    .strict(),
]);

export const AgentActionCommandSchema = z
  .object({
    agentId: AgentIdSchema,
    action: AgentActionSchema,
  })
  .strict();

export const SuggestionPlanStepSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('scene'),
      changes: z.array(SceneChangeSchema).min(1).max(5),
    })
    .strict(),
  z
    .object({
      type: z.literal('action'),
      command: AgentActionCommandSchema,
    })
    .strict(),
]);
export const SuggestionPlanSchema = z
  .object({
    episodeId: z.string().min(1).max(128),
    steps: z.array(SuggestionPlanStepSchema).min(1).max(8),
    nextStep: z.number().int().nonnegative(),
  })
  .strict()
  .refine((plan) => plan.nextStep < plan.steps.length);
export type SuggestionPlanStep = z.infer<typeof SuggestionPlanStepSchema>;
export type SuggestionPlan = z.infer<typeof SuggestionPlanSchema>;

export function createActionCommandSchema(world: WorldState) {
  return AgentActionCommandSchema.superRefine((command, context) => {
    const actorExists = world.agents.some(
      (agent) => agent.id === command.agentId,
    );
    if (!actorExists) {
      context.addIssue({
        code: 'custom',
        message: 'Agent does not exist in this world',
        path: ['agentId'],
      });
    }

    const { action } = command;
    if (action.type === 'MOVE_TO' && !isWithinMap(action.position, world.map)) {
      context.addIssue({
        code: 'custom',
        message: 'Target position must be within the map',
        path: ['action', 'position'],
      });
    }

    if (
      action.type === 'MOVE_TO' &&
      world.objects.some(
        (object) =>
          isSceneCharacterKind(object.kind) &&
          object.position.x === action.position.x &&
          object.position.y === action.position.y,
      )
    ) {
      context.addIssue({
        code: 'custom',
        message: 'Target position is occupied by a scene character',
        path: ['action', 'position'],
      });
    }

    if (
      action.type === 'WHISPER' &&
      (!world.agents.some((agent) => agent.id === action.targetAgentId) ||
        command.agentId === action.targetAgentId)
    ) {
      context.addIssue({
        code: 'custom',
        message: 'Whisper target must be another agent in this world',
        path: ['action', 'targetAgentId'],
      });
    }

    if (action.type === 'INTERACT') {
      const actor = world.agents.find((agent) => agent.id === command.agentId);
      const target = world.agents.find(
        (agent) => agent.id === action.targetAgentId,
      );
      if (!target || target.id === command.agentId) {
        context.addIssue({
          code: 'custom',
          message: 'Gesture target must be another agent in this world',
          path: ['action', 'targetAgentId'],
        });
      } else if (
        actor &&
        Math.abs(actor.position.x - target.position.x) +
          Math.abs(actor.position.y - target.position.y) >
          socialInteractionRange(action.interaction)
      ) {
        context.addIssue({
          code: 'custom',
          message: `Interaction target must be within ${socialInteractionRange(action.interaction)} tiles`,
          path: ['action', 'targetAgentId'],
        });
      }
    }

    if (
      (action.type === 'USE_OBJECT' || action.type === 'SIT') &&
      !world.objects.some((object) => object.id === action.objectId)
    ) {
      context.addIssue({
        code: 'custom',
        message: 'Object target does not exist in this world',
        path: ['action', 'objectId'],
      });
    }

    if (
      action.type === 'SIT' &&
      !world.objects.some(
        (object) =>
          object.id === action.objectId && isSittableObjectKind(object.kind),
      )
    ) {
      context.addIssue({
        code: 'custom',
        message: 'SIT requires a seated object target',
        path: ['action', 'objectId'],
      });
    }

    if (
      action.type === 'USE_OBJECT' &&
      world.objects.some(
        (object) =>
          object.id === action.objectId && isSceneCharacterKind(object.kind),
      )
    ) {
      context.addIssue({
        code: 'custom',
        message: 'Scene characters cannot be used as objects',
        path: ['action', 'objectId'],
      });
    }
    if (
      action.type === 'USE_OBJECT' &&
      world.environment?.lighting === 'outage' &&
      world.objects.some(
        (object) =>
          object.id === action.objectId &&
          objectAffordance(object.kind).requiresPower,
      )
    )
      context.addIssue({
        code: 'custom',
        message: 'Object requires power; restore it using a power-switch first',
        path: ['action', 'objectId'],
      });
  });
}

export function validateActionCommand(value: unknown, world: WorldState) {
  return createActionCommandSchema(world).safeParse(value);
}

const EventMetadataSchema = z
  .object({
    version: ContractVersionSchema,
    episodeId: z.string().min(1).max(128),
    eventId: z.string().min(1).max(128),
    sequence: z.number().int().positive(),
    occurredAt: z.string().datetime(),
  })
  .strict();

export const StoredSuggestionTextSchema = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .refine(
    (value) =>
      [...value].every((character) => {
        const code = character.charCodeAt(0);
        return code >= 32 && code !== 127;
      }),
    'Control characters are not allowed',
  );
export const RootInterventionRequestSchema = z
  .object({
    idempotencyKey: z.uuid(),
    text: StoredSuggestionTextSchema.max(120),
  })
  .strict();

export const SuggestionCheckoutRequestSchema = RootInterventionRequestSchema;
export type SuggestionCheckoutRequest = z.infer<
  typeof SuggestionCheckoutRequestSchema
>;
export const SuggestionPurchaseIdSchema = z.string().regex(/^[a-f0-9]{64}$/);

const WalletCreditsSchema = z.number().int().positive().max(1_000_000_000);
const CurrencySchema = z.string().regex(/^[a-z]{3}$/);

export const WalletPackSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/),
    credits: WalletCreditsSchema,
    amount: z.number().int().positive().max(99_999_999),
  })
  .strict();
export type WalletPack = z.infer<typeof WalletPackSchema>;

export const WalletConfigSchema = z
  .object({
    enabled: z.literal(true),
    mode: z.enum(['test', 'live']).optional(),
    topUpsEnabled: z.boolean().optional(),
    suggestionsEnabled: z.boolean().optional(),
    termsUrl: z.url().optional(),
    privacyUrl: z.url().optional(),
    supportUrl: z.url().optional(),
    currency: CurrencySchema,
    suggestionCost: WalletCreditsSchema,
    packs: z.array(WalletPackSchema).min(1).max(10),
  })
  .strict();
export type WalletConfig = z.infer<typeof WalletConfigSchema>;

export const WalletTransactionSchema = z
  .object({
    id: z.string().min(1).max(256),
    kind: z.enum([
      'grant',
      'topup',
      'suggestion-hold',
      'suggestion-release',
      'suggestion-capture',
      'payment-adjustment',
      'other',
    ]),
    amount: z.number().int().positive(),
    availableDelta: z.number().int(),
    reservedDelta: z.number().int(),
    createdAt: z.string().datetime(),
  })
  .strict();
export type WalletTransaction = z.infer<typeof WalletTransactionSchema>;

export const WalletViewSchema = z
  .object({
    balance: CreditBalanceSchema,
    transactions: z.array(WalletTransactionSchema).max(100),
  })
  .strict();
export type WalletView = z.infer<typeof WalletViewSchema>;

export const WalletTopUpRequestSchema = z
  .object({
    idempotencyKey: z.uuid(),
    packId: WalletPackSchema.shape.id,
  })
  .strict();
export type WalletTopUpRequest = z.infer<typeof WalletTopUpRequestSchema>;

export const WalletTopUpViewSchema = z
  .object({
    id: SuggestionPurchaseIdSchema,
    status: z.enum(['pending', 'paid', 'expired', 'failed']),
    credits: WalletCreditsSchema,
    amount: z.number().int().positive(),
    currency: CurrencySchema,
    checkoutUrl: z.url().nullable(),
  })
  .strict();
export type WalletTopUpView = z.infer<typeof WalletTopUpViewSchema>;

export const WalletSuggestionViewSchema = z
  .object({
    id: SuggestionPurchaseIdSchema,
    status: z.enum(['queued', 'applied', 'released']),
    cost: WalletCreditsSchema,
    sequence: z.number().int().positive(),
    balance: CreditBalanceSchema,
  })
  .strict();
export type WalletSuggestionView = z.infer<typeof WalletSuggestionViewSchema>;

export const PublicSuggestionQueueSchema = z
  .object({
    entries: z
      .array(
        z
          .object({
            sequence: z.number().int().positive(),
            text: StoredSuggestionTextSchema,
          })
          .strict(),
      )
      .max(100),
    nextEligibleAt: z.string().datetime().nullable(),
    followThrough: z
      .array(
        z
          .object({
            sequence: z.number().int().positive().optional(),
            text: StoredSuggestionTextSchema.optional(),
            initialEpisodeId: z.string().min(1).max(128).optional(),
            legacyEpisodeId: z.string().min(1).max(128).optional(),
            status: z.enum([
              'processing',
              'awaiting-response',
              'executing',
              'retrying',
              'responded',
              'completed',
              'unsupported',
              'impossible',
              'discarded',
            ]),
            reason: z
              .enum([
                'budget',
                'timeout',
                'provider-error',
                'invalid-output',
                'invalid-usage',
                'invalid-action',
                'unrelated',
              ])
              .optional(),
            retryAt: z.string().datetime().optional(),
            physicalResponse: z
              .object({
                episodeId: z.string().min(1).max(128),
                eventId: z.string().min(1).max(128),
                sequence: z.number().int().positive(),
                changeCount: z.number().int().min(1).max(5),
              })
              .strict()
              .optional(),
            response: z
              .object({
                episodeId: z.string().min(1).max(128),
                eventId: z.string().min(1).max(128),
                sequence: z.number().int().positive(),
              })
              .strict()
              .optional(),
          })
          .strict()
          .refine(
            (entry) =>
              (entry.sequence !== undefined &&
                entry.text !== undefined &&
                entry.initialEpisodeId === undefined &&
                entry.legacyEpisodeId === undefined) ||
              (entry.sequence === undefined &&
                entry.text === undefined &&
                ((entry.initialEpisodeId !== undefined &&
                  entry.legacyEpisodeId === undefined) ||
                  (entry.initialEpisodeId === undefined &&
                    entry.legacyEpisodeId !== undefined))),
          ),
      )
      .max(100)
      .optional(),
  })
  .strict();

export const RootEpisodeRestartRequestSchema = z
  .object({
    idempotencyKey: z.uuid(),
    expectedEpisodeId: z.string().min(1).max(128),
    text: RootInterventionRequestSchema.shape.text.optional(),
    scenarioId: ScenarioIdSchema.optional(),
  })
  .strict();
export type RootEpisodeRestartRequest = z.infer<
  typeof RootEpisodeRestartRequestSchema
>;

export const PublicPremiseTextSchema = z.string().trim().min(1).max(500);
export const PublicPremiseSchema = z
  .object({
    episodeId: z.string().min(1).max(128),
    text: PublicPremiseTextSchema.nullable(),
  })
  .strict();
export const PublishPremiseRequestSchema = z
  .object({
    expectedEpisodeId: z.string().min(1).max(128),
    text: PublicPremiseTextSchema,
  })
  .strict();

export const WorldEventSchema = z.discriminatedUnion('type', [
  EventMetadataSchema.extend({
    type: z.literal('root.intervention'),
    payload: z
      .object({
        text: StoredSuggestionTextSchema,
        memoryVersion: z.literal(1).optional(),
      })
      .strict(),
  }),
  EventMetadataSchema.extend({
    type: z.literal('world.context_changed'),
    payload: z
      .object({
        change: SceneChangeSchema,
        changes: z.array(SceneChangeSchema).min(2).max(5).optional(),
        memoryVersion: z.literal(1).optional(),
        characterUpdates: characterUpdates(CharacterUpdateSchema),
      })
      .strict()
      .refine(
        (payload) =>
          !payload.changes ||
          JSON.stringify(payload.changes[0]) === JSON.stringify(payload.change),
        'Scene plan must start with its primary change',
      ),
  }),
  EventMetadataSchema.extend({
    type: z.literal('action.applied'),
    payload: z
      .object({
        agentId: AgentIdSchema,
        action: AgentActionSchema,
        recordMemories: z.literal(true).optional(),
        memoryVersion: z.literal(1).optional(),
        environment: EnvironmentSchema.optional(),
        scenarioState: ScenarioStateSchema.optional(),
        objectEffect: z.enum(objectEffects).optional(),
        characterUpdates: characterUpdates(CharacterUpdateSchema).optional(),
      })
      .strict()
      .refine(
        (payload) =>
          (!payload.environment &&
            !payload.objectEffect &&
            !payload.scenarioState) ||
          payload.action.type === 'USE_OBJECT',
        'Only object use can record object effects',
      ),
  }),
  EventMetadataSchema.extend({
    type: z.literal('world.object_added'),
    payload: z.object({ object: MapObjectSchema }).strict(),
  }),
  EventMetadataSchema.extend({
    type: z.literal('world.object_removed'),
    payload: z.object({ objectId: ObjectIdSchema }).strict(),
  }),
  EventMetadataSchema.extend({
    type: z.literal('world.weather_changed'),
    payload: z
      .object({
        weather: z.enum(['clear', 'rain', 'storm', 'snow']),
      })
      .strict(),
  }),
  EventMetadataSchema.extend({
    type: z.literal('agent.status_changed'),
    payload: z
      .object({
        agentId: AgentIdSchema,
        status: AgentStatusSchema,
      })
      .strict(),
  }),
]);

const PublicAgentActionSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('MOVE_TO'),
      position: PositionSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('SPEAK'),
      text: z.string().min(1).max(500),
      delivery: SpeechDeliverySchema.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('INTERACT'),
      targetAgentId: AgentIdSchema,
      interaction: SocialInteractionSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('USE_OBJECT'),
      objectId: ObjectIdSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('WAIT'),
      seconds: z.number().int().min(1).max(300),
    })
    .strict(),
  z
    .object({
      type: z.literal('SIT'),
      objectId: ObjectIdSchema,
    })
    .strict(),
  z.object({ type: z.literal('SLEEP') }).strict(),
  z
    .object({
      type: z.literal('REACT'),
      reaction: z.enum(['happy', 'sad', 'angry', 'surprised', 'neutral']),
    })
    .strict(),
]);

export const PublicWorldEventSchema = z.discriminatedUnion('type', [
  EventMetadataSchema.extend({
    type: z.literal('root.intervention'),
    payload: z.object({ text: StoredSuggestionTextSchema.optional() }).strict(),
  }),
  EventMetadataSchema.extend({
    type: z.literal('world.context_changed'),
    payload: z
      .object({
        change: SceneChangeSchema,
        changes: z.array(SceneChangeSchema).min(2).max(5).optional(),
        characterUpdates: characterUpdates(PublicCharacterUpdateSchema),
      })
      .strict()
      .refine(
        (payload) =>
          !payload.changes ||
          JSON.stringify(payload.changes[0]) === JSON.stringify(payload.change),
        'Scene plan must start with its primary change',
      ),
  }),
  EventMetadataSchema.extend({
    type: z.literal('action.applied'),
    payload: z
      .object({
        agentId: AgentIdSchema,
        action: PublicAgentActionSchema,
        environment: EnvironmentSchema.optional(),
        scenarioState: ScenarioStateSchema.optional(),
        objectEffect: z.enum(objectEffects).optional(),
        characterUpdates: characterUpdates(
          PublicCharacterUpdateSchema,
        ).optional(),
      })
      .strict()
      .refine(
        (payload) =>
          (!payload.environment &&
            !payload.objectEffect &&
            !payload.scenarioState) ||
          payload.action.type === 'USE_OBJECT',
        'Only object use can record object effects',
      ),
  }),
  EventMetadataSchema.extend({
    type: z.literal('agent.action_hidden'),
    payload: z
      .object({
        characterUpdates: characterUpdates(
          PublicCharacterUpdateSchema,
        ).optional(),
      })
      .strict(),
  }),
  EventMetadataSchema.extend({
    type: z.literal('world.object_added'),
    payload: z.object({ object: MapObjectSchema }).strict(),
  }),
  EventMetadataSchema.extend({
    type: z.literal('world.object_removed'),
    payload: z.object({ objectId: ObjectIdSchema }).strict(),
  }),
  EventMetadataSchema.extend({
    type: z.literal('world.weather_changed'),
    payload: z
      .object({
        weather: z.enum(['clear', 'rain', 'storm', 'snow']),
      })
      .strict(),
  }),
  EventMetadataSchema.extend({
    type: z.literal('agent.status_changed'),
    payload: z
      .object({
        agentId: AgentIdSchema,
        status: AgentStatusSchema,
      })
      .strict(),
  }),
]);

export const WorldEventLogSchema = z
  .array(WorldEventSchema)
  .superRefine((events, context) => {
    const eventIds = new Set<string>();
    events.forEach((event, index) => {
      if (eventIds.has(event.eventId)) {
        context.addIssue({
          code: 'custom',
          message: 'Event IDs must be unique',
          path: [index, 'eventId'],
        });
      }
      eventIds.add(event.eventId);

      if (index > 0) {
        const previous = events[index - 1];
        if (previous && event.episodeId !== previous.episodeId) {
          context.addIssue({
            code: 'custom',
            message: 'An event log cannot span episodes',
            path: [index, 'episodeId'],
          });
        }
        if (previous && event.sequence !== previous.sequence + 1) {
          context.addIssue({
            code: 'custom',
            message: 'Event sequences must be contiguous and ordered',
            path: [index, 'sequence'],
          });
        }
      }
    });
  });

function toCharacterCondition(dynamics: CharacterDynamics): CharacterCondition {
  return {
    mood: dynamics.mood,
    needs: dynamics.needs,
    personality: dynamics.personality,
    ...(dynamics.reflection ? { reflection: dynamics.reflection } : {}),
  };
}

export function toPublicSnapshot(
  world: WorldState,
  capturedAt = world.updatedAt,
): PublicSnapshot {
  const validatedWorld = WorldStateSchema.parse(world);
  return PublicSnapshotSchema.parse({
    version: validatedWorld.version,
    episodeId: validatedWorld.episodeId,
    sequence: validatedWorld.sequence,
    capturedAt,
    map: validatedWorld.map,
    agents: validatedWorld.agents.map(
      ({ id, name, position, status, dynamics, private: state }) => ({
        id,
        name,
        position,
        status,
        ...(state.narrative ? { narrative: state.narrative } : {}),
        ...(state.setup?.publicProfile
          ? { profile: state.setup.publicProfile }
          : {}),
        ...(dynamics ? { condition: toCharacterCondition(dynamics) } : {}),
      }),
    ),
    objects: validatedWorld.objects,
    ...(validatedWorld.environment
      ? { environment: validatedWorld.environment }
      : {}),
    ...(validatedWorld.scenarioState
      ? { scenarioState: validatedWorld.scenarioState }
      : {}),
  });
}

export function publicGeneratedProfiles(
  world: WorldState,
  initialSuggestion?: string | null,
) {
  const privateText = [
    ...(initialSuggestion ? [initialSuggestion] : []),
    ...world.agents.flatMap(({ private: state }) => [
      ...state.goals,
      ...state.secrets,
    ]),
  ].map((text) => text.normalize('NFKC').toLowerCase());
  const safe = (value: string) =>
    !privateText.some((text) => text.includes(value));
  return new Map(
    world.agents.flatMap(({ id, private: state }) => {
      if (!state.setup) return [];
      if (state.setup.publicProfile)
        return [[id, state.setup.publicProfile] as const];
      const role = PublicRoleSchema.safeParse(
        state.setup.role.normalize('NFKC').trim().toLowerCase(),
      );
      const traits = state.setup.traits.flatMap((trait) => {
        const parsed = PublicTraitSchema.safeParse(
          trait.normalize('NFKC').trim().toLowerCase(),
        );
        return parsed.success && safe(parsed.data) ? [parsed.data] : [];
      });
      const publicRole =
        role.success && safe(role.data) ? role.data : undefined;
      return publicRole || traits.length
        ? [
            [
              id,
              { ...(publicRole ? { role: publicRole } : {}), traits },
            ] as const,
          ]
        : [];
    }),
  );
}

export function toPrivateSnapshot(
  world: WorldState,
  agentId: AgentId,
  capturedAt = world.updatedAt,
): PrivateSnapshot {
  const validatedWorld = WorldStateSchema.parse(world);
  const agent = validatedWorld.agents.find(
    (candidate) => candidate.id === agentId,
  );
  if (!agent) {
    throw new Error('Agent does not exist in this world');
  }

  return PrivateSnapshotSchema.parse({
    version: validatedWorld.version,
    episodeId: validatedWorld.episodeId,
    sequence: validatedWorld.sequence,
    capturedAt,
    agent: { id: agent.id, private: agent.private },
  });
}

export function toPublicWorldEvent(event: WorldEvent): PublicWorldEvent {
  const validatedEvent = WorldEventSchema.parse(event);
  if (validatedEvent.type === 'root.intervention') {
    return PublicWorldEventSchema.parse({ ...validatedEvent, payload: {} });
  }
  if (validatedEvent.type === 'world.context_changed') {
    return PublicWorldEventSchema.parse({
      ...validatedEvent,
      payload: {
        change: validatedEvent.payload.change,
        ...(validatedEvent.payload.changes
          ? { changes: validatedEvent.payload.changes }
          : {}),
        characterUpdates: validatedEvent.payload.characterUpdates.map(
          ({ agentId, dynamics }) => ({
            agentId,
            condition: toCharacterCondition(dynamics),
          }),
        ),
      },
    });
  }
  if (
    validatedEvent.type === 'action.applied' &&
    validatedEvent.payload.action.type === 'WHISPER'
  ) {
    return PublicWorldEventSchema.parse({
      version: validatedEvent.version,
      episodeId: validatedEvent.episodeId,
      eventId: validatedEvent.eventId,
      sequence: validatedEvent.sequence,
      occurredAt: validatedEvent.occurredAt,
      type: 'agent.action_hidden',
      payload: {
        ...(validatedEvent.payload.characterUpdates
          ? {
              characterUpdates: validatedEvent.payload.characterUpdates.map(
                ({ agentId, dynamics }) => ({
                  agentId,
                  condition: toCharacterCondition(dynamics),
                }),
              ),
            }
          : {}),
      },
    });
  }
  if (validatedEvent.type === 'action.applied') {
    const {
      agentId,
      action,
      characterUpdates,
      environment,
      objectEffect,
      scenarioState,
    } = validatedEvent.payload;
    return PublicWorldEventSchema.parse({
      ...validatedEvent,
      payload: {
        agentId,
        action,
        ...(environment ? { environment } : {}),
        ...(scenarioState ? { scenarioState } : {}),
        ...(objectEffect ? { objectEffect } : {}),
        ...(characterUpdates
          ? {
              characterUpdates: characterUpdates.map(
                ({ agentId, dynamics }) => ({
                  agentId,
                  condition: toCharacterCondition(dynamics),
                }),
              ),
            }
          : {}),
      },
    });
  }
  return PublicWorldEventSchema.parse(validatedEvent);
}

export type AgentId = z.infer<typeof AgentIdSchema>;
export type CharacterCondition = z.infer<typeof CharacterConditionSchema>;
export type PublicReflection = z.infer<typeof PublicReflectionSchema>;
export type CharacterDynamics = z.infer<typeof CharacterDynamicsSchema>;
export type AgentPrivateState = z.infer<typeof AgentPrivateStateSchema>;
export type Position = z.infer<typeof PositionSchema>;
export type MapObject = z.infer<typeof MapObjectSchema>;
export type AgentAction = z.infer<typeof AgentActionSchema>;
export type AgentActionCommand = z.infer<typeof AgentActionCommandSchema>;
export type WorldState = z.infer<typeof WorldStateSchema>;
export type PublicSnapshot = z.infer<typeof PublicSnapshotSchema>;
export type PrivateSnapshot = z.infer<typeof PrivateSnapshotSchema>;
export type WorldEvent = z.infer<typeof WorldEventSchema>;
export type PublicWorldEvent = z.infer<typeof PublicWorldEventSchema>;
export const PublicReplayEventPageSchema = z
  .object({ events: z.array(PublicWorldEventSchema).max(1000) })
  .strict();

export const RootInitialSetupSchema = z
  .object({
    episode: PublicEpisodeSchema,
    suggestion: StoredSuggestionTextSchema.nullable(),
    publishedPremise: PublicPremiseTextSchema.nullable().optional(),
    reviewedProfiles: ReviewedCastProfilesSchema.nullable().optional(),
    setupFallback: z.boolean().optional(),
    agents: z
      .array(
        AgentPrivateStateSchema.pick({
          goals: true,
          secrets: true,
          narrative: true,
          setup: true,
          backgroundInfluence: true,
        }).extend({
          id: AgentIdSchema,
          name: z.string().min(1).max(80),
        }),
      )
      .length(5),
  })
  .strict();
export {
  type CreditBalance,
  CreditBalanceSchema,
  type CreditFinalizeRequest,
  CreditFinalizeRequestSchema,
  type CreditHoldRequest,
  CreditHoldRequestSchema,
  CreditIdentifierSchema,
  type CreditOperationResult,
  CreditOperationResultSchema,
  CreditReservationIdSchema,
} from './credits.ts';
