import type { OfficeSetup, WorldState } from '@five-people/contracts';
import {
  OfficeSetupSchema,
  publicGeneratedProfiles,
  WorldStateSchema,
} from '@five-people/contracts';
import {
  createKeyedRandom,
  type RandomSource,
} from '@five-people/world-engine';
import { sampleBackstories } from './backstories.ts';
import type { restartRoomLayout } from './room-layout.ts';

export {
  authoredScenarioSetup,
  scenarioTemplates,
  selectScenario,
} from './catalogue.ts';
export { restartRoomLayout } from './room-layout.ts';
export { createScenarioWorld } from './scenario-world.ts';

export interface OfficeCharacter {
  id: string;
  name: string;
  age: number;
  role: string;
  goal: string;
  secret: string;
  goalSignal: string;
  narrative: {
    traits: string[];
    needs: string[];
    thoughts: string[];
    history: string;
  };
}

export interface DirectorBeat {
  id: string;
  minute: number;
  title: string;
  prompt: string;
}

export const officeScenario = {
  id: 'the-open-office',
  title: 'The Open Office',
  setting:
    'A small product company has one hour to settle a launch date, ownership, quality, and a disputed budget.',
  cast: [
    {
      id: 'mara-chen',
      name: 'Mara Chen',
      age: 38,
      role: 'Operations director',
      goal: 'Win a promotion by securing approval for the launch plan.',
      secret: 'She moved the client deadline forward without approval.',
      goalSignal: 'promotion',
      narrative: {
        traits: ['Ambitious', 'Persuasive', 'Uneasy under scrutiny'],
        needs: ['Recognition for her work', 'A dependable launch plan'],
        thoughts: [
          'If the review goes badly, the team may blame me; if I rush them, I may lose their trust.',
        ],
        history:
          'Mara built her career coordinating difficult launches and recently took charge of the office.',
      },
    },
    {
      id: 'inez-ortega',
      name: 'Inez Ortega',
      age: 34,
      role: 'Internal auditor',
      goal: 'Trace the spreadsheet override before signing off.',
      secret: 'She has already found the account that made the override.',
      goalSignal: 'override',
      narrative: {
        traits: ['Methodical', 'Curious', 'Patient'],
        needs: ['Reliable evidence', 'Time to investigate'],
        thoughts: [
          'The numbers tell a story, but confronting the wrong person could make the truth harder to find.',
        ],
        history:
          'Inez joined the company to improve its financial controls after years in audit.',
      },
    },
    {
      id: 'jules-bennett',
      name: 'Jules Bennett',
      age: 29,
      role: 'Product designer',
      goal: 'Get named as the lead on the launch prototype.',
      secret: 'The prototype includes an uncredited accessibility fix.',
      goalSignal: 'prototype',
      narrative: {
        traits: ['Inventive', 'Competitive', 'Empathetic'],
        needs: [
          'Creative recognition',
          'A fair chance to present the prototype',
        ],
        thoughts: [
          'I want credit for the design, but the launch must be accessible to the people who use it.',
        ],
        history:
          'Jules came to product design from community projects and cares deeply about inclusive interfaces.',
      },
    },
    {
      id: 'noah-patel',
      name: 'Noah Patel',
      age: 32,
      role: 'Reliability engineer',
      goal: 'Avoid signing off until the launch quality issue is fixed.',
      secret: 'He has drafted a resignation letter but has not sent it.',
      goalSignal: 'launch',
      narrative: {
        traits: ['Cautious', 'Dry-witted', 'Loyal'],
        needs: [
          'A stable system',
          'Colleagues who listen to technical concerns',
        ],
        thoughts: [
          'Another rushed release could hurt users; I need to explain the risk without alienating the team.',
        ],
        history:
          'Noah has kept the service running through several demanding releases and knows its weak points.',
      },
    },
    {
      id: 'leah-williams',
      name: 'Leah Williams',
      age: 41,
      role: 'Finance lead',
      goal: 'Freeze the launch budget until the costs reconcile.',
      secret: 'She approved an emergency vendor invoice last week.',
      goalSignal: 'budget',
      narrative: {
        traits: ['Pragmatic', 'Diligent', 'Skeptical'],
        needs: ['Clear accounts', 'Enough resources to protect the team'],
        thoughts: [
          'The budget must add up, but a freeze could leave the team without what it needs.',
        ],
        history:
          'Leah worked her way through finance roles and learned to question optimistic forecasts.',
      },
    },
  ] satisfies readonly OfficeCharacter[],
  conflicts: [
    {
      characters: ['mara-chen', 'inez-ortega'],
      tension:
        'Mara wants launch approval; Inez will not sign before tracing the override.',
    },
    {
      characters: ['mara-chen', 'leah-williams'],
      tension:
        'Mara needs the launch budget approved; Leah is freezing it pending reconciliation.',
    },
    {
      characters: ['jules-bennett', 'noah-patel'],
      tension:
        'Jules wants the prototype launched under their name; Noah refuses to sign off before quality issues are fixed.',
    },
  ],
  directorBeats: [
    {
      id: 'review-advanced',
      minute: 10,
      title: 'The client moves the review',
      prompt:
        'The client moves the launch review to noon, leaving less time to agree on the plan.',
    },
    {
      id: 'spreadsheet-override',
      minute: 20,
      title: 'An unexplained spreadsheet override',
      prompt:
        'An unexplained change appears in the shared launch-cost spreadsheet.',
    },
    {
      id: 'resignation-draft',
      minute: 40,
      title: 'A draft resignation appears',
      prompt: 'A draft resignation letter appears beside the office printer.',
    },
    {
      id: 'budget-mismatch',
      minute: 50,
      title: 'The requisition does not match',
      prompt: 'A signed requisition does not match the latest launch estimate.',
    },
  ] satisfies readonly DirectorBeat[],
} as const;

const officePositions = [
  { x: 2, y: 1 },
  { x: 5, y: 1 },
  { x: 8, y: 1 },
  { x: 11, y: 1 },
  { x: 14, y: 1 },
] as const;

export function createOfficeWorld(
  episodeId: string,
  updatedAt: string,
  options?: {
    random?: RandomSource;
    setup?: OfficeSetup;
    initialSuggestion?: string;
    restartLayout?: ReturnType<typeof restartRoomLayout>;
  },
): WorldState {
  const setup = options?.setup
    ? OfficeSetupSchema.parse(options.setup)
    : undefined;
  const backgrounds = setup
    ? undefined
    : sampleBackstories(
        officeScenario.cast.map(({ id }) => id),
        options?.random ??
          createKeyedRandom(
            JSON.stringify(['office-background-v1', episodeId]),
          ),
      );
  const positions = [...officePositions];
  if (setup) {
    const random =
      options?.random ??
      createKeyedRandom(JSON.stringify(['office-positions-v1', episodeId]));
    for (let index = positions.length - 1; index > 0; index -= 1) {
      const value = random.next();
      if (!Number.isFinite(value) || value < 0 || value >= 1)
        throw new RangeError('Office randomness must be in [0, 1)');
      const target = Math.floor(value * (index + 1));
      const current = positions[index];
      const swap = positions[target];
      if (!current || !swap) throw new Error('Office position is missing');
      positions[index] = swap;
      positions[target] = current;
    }
  }
  const world = WorldStateSchema.parse({
    version: 1,
    episodeId,
    sequence: 0,
    updatedAt,
    map: options?.restartLayout?.map ?? {
      id: officeScenario.id,
      width: 18,
      height: 10,
    },
    agents: (setup?.cast ?? officeScenario.cast).map((character, index) => {
      const position = positions[index];
      if (!position) throw new Error('Office cast position is missing');
      if (setup) {
        const generated = setup.cast[index];
        if (!generated) throw new Error('Generated office cast is missing');
        return {
          id: `agent-${index + 1}`,
          name: generated.name,
          position,
          status: 'idle',
          private: {
            goals: [generated.goal],
            secrets: [generated.secret],
            memories: [],
            setup: {
              premise: setup.premise,
              role: generated.role,
              age: generated.age,
              traits: generated.traits,
              ...(generated.historyDraft
                ? { historyDraft: generated.historyDraft }
                : {}),
            },
          },
        };
      }
      if (!('id' in character))
        throw new Error('Authored office cast is missing an ID');
      return {
        id: character.id,
        name: character.name,
        position,
        status: 'idle',
        private: {
          goals: [character.goal],
          secrets: [character.secret],
          memories: [],
          narrative: character.narrative,
          ...(backgrounds?.has(character.id)
            ? { backgroundInfluence: backgrounds.get(character.id) }
            : {}),
        },
      };
    }),
    objects:
      options?.restartLayout?.objects ??
      [
        { id: 'desk-mara', kind: 'desk', position: { x: 2, y: 3 } },
        { id: 'desk-inez', kind: 'desk', position: { x: 5, y: 3 } },
        { id: 'desk-jules', kind: 'desk', position: { x: 8, y: 3 } },
        { id: 'desk-noah', kind: 'desk', position: { x: 11, y: 3 } },
        { id: 'desk-leah', kind: 'desk', position: { x: 14, y: 3 } },
        { id: 'meeting-table', kind: 'table', position: { x: 8, y: 7 } },
        { id: 'office-phone', kind: 'phone', position: { x: 15, y: 7 } },
        { id: 'office-printer', kind: 'printer', position: { x: 2, y: 7 } },
        { id: 'office-plant', kind: 'plant', position: { x: 5, y: 7 } },
        { id: 'office-power', kind: 'power-switch', position: { x: 10, y: 0 } },
        {
          id: 'office-extinguisher',
          kind: 'extinguisher',
          position: { x: 0, y: 4 },
        },
        {
          id: 'office-coffee',
          kind: 'coffee-machine',
          position: { x: 0, y: 2 },
        },
        { id: 'office-radio', kind: 'radio', position: { x: 16, y: 3 } },
        { id: 'office-sofa', kind: 'sofa', position: { x: 12, y: 7 } },
      ].map((object, index) =>
        setup && index < 5 ? { ...object, id: `desk-${index + 1}` } : object,
      ),
  });
  if (setup) {
    const profiles = publicGeneratedProfiles(world, options?.initialSuggestion);
    for (const agent of world.agents) {
      const profile = profiles.get(agent.id);
      if (profile && agent.private.setup)
        agent.private.setup.publicProfile = profile;
    }
  }
  return world;
}
