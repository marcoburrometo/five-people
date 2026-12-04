import {
  type OfficeSetup,
  OfficeSetupSchema,
  type RoomTheme,
  type ScenarioId,
} from '@five-people/contracts';
import type { RandomSource } from '@five-people/world-engine';

type Character = readonly [
  name: string,
  age: number,
  role: string,
  goal: string,
  secret: string,
  trait: string,
];

type ScenarioTemplate = {
  id: ScenarioId;
  title: string;
  theme: RoomTheme;
  premise: string;
  characters: readonly Character[];
};

export const scenarioTemplates: readonly ScenarioTemplate[] = [
  {
    id: 'the-open-office',
    title: 'The Office',
    theme: 'office',
    premise: 'Five colleagues must agree on a difficult product launch.',
    characters: [
      [
        'Mara Chen',
        38,
        'operations director',
        'Secure launch approval.',
        'She moved the client deadline without approval.',
        'ambitious',
      ],
      [
        'Inez Ortega',
        34,
        'auditor',
        'Trace a spreadsheet override.',
        'She already found the account behind the override.',
        'methodical',
      ],
      [
        'Jules Bennett',
        29,
        'designer',
        'Earn credit for the prototype.',
        'The prototype includes an uncredited accessibility fix.',
        'inventive',
      ],
      [
        'Noah Patel',
        32,
        'engineer',
        'Resolve a reliability problem before launch.',
        'He has drafted a resignation letter.',
        'cautious',
      ],
      [
        'Leah Williams',
        41,
        'finance lead',
        'Reconcile the launch budget.',
        'She approved an emergency invoice last week.',
        'pragmatic',
      ],
    ],
  },
  {
    id: 'the-family',
    title: 'The Family',
    theme: 'cafe',
    premise:
      'Five adult relatives gather to decide the future of their family home.',
    characters: [
      [
        'Elena Rossi',
        58,
        'parent',
        'Keep the home in the family.',
        'She has already spoken to a buyer.',
        'determined',
      ],
      [
        'Marco Rossi',
        61,
        'parent',
        'Make time for a long-delayed journey.',
        'He has quietly booked a train ticket.',
        'reflective',
      ],
      [
        'Sara Rossi',
        33,
        'daughter',
        'Turn the house into a community space.',
        'She has applied for a grant without telling anyone.',
        'optimistic',
      ],
      [
        'Luca Rossi',
        30,
        'son',
        'Find a fair way to share the upkeep.',
        'He cannot afford the contribution he promised.',
        'practical',
      ],
      [
        'Nora Bell',
        39,
        'cousin',
        'Repair a strained family relationship.',
        'She kept an old letter from the others.',
        'patient',
      ],
    ],
  },
  {
    id: 'the-party',
    title: 'The Party',
    theme: 'cafe',
    premise:
      'Five strangers arrive at a party with an unusually mysterious invitation.',
    characters: [
      [
        'Amira Blake',
        28,
        'musician',
        'Meet someone who shares her musical tastes.',
        'She composed the song on the invitation.',
        'curious',
      ],
      [
        'Theo Park',
        35,
        'photographer',
        'Find inspiration for a new project.',
        'He has met the host under another name.',
        'observant',
      ],
      [
        'Rina Shah',
        31,
        'baker',
        'Make sure everyone feels welcome.',
        'She accidentally sent an invitation to herself.',
        'generous',
      ],
      [
        'Elliot Green',
        42,
        'librarian',
        'Discover who organized the gathering.',
        'He recognized the invitation handwriting.',
        'thoughtful',
      ],
      [
        'Maya Reed',
        26,
        'illustrator',
        'Make a new friend before leaving.',
        'She designed the invitation as a favor.',
        'imaginative',
      ],
    ],
  },
  {
    id: 'the-cabin',
    title: 'The Cabin',
    theme: 'library',
    premise: 'Five travelers wait out a storm together in a remote cabin.',
    characters: [
      [
        'Ada Woods',
        45,
        'cabin caretaker',
        'Keep the cabin comfortable through the storm.',
        'She forgot to order extra firewood.',
        'resourceful',
      ],
      [
        'Ben Torres',
        37,
        'teacher',
        'Help the group pass the time.',
        'He is reconsidering a job offer.',
        'warm',
      ],
      [
        'Clara Finch',
        32,
        'writer',
        'Finish a story before the weather clears.',
        'The story is inspired by someone present.',
        'perceptive',
      ],
      [
        'Dario Lane',
        40,
        'mechanic',
        'Make the most of the available supplies.',
        'He misplaced the cabin inventory.',
        'steady',
      ],
      [
        'Eve Morgan',
        29,
        'botanist',
        'Record observations of the storm.',
        'She brought an unannounced guest plan that fell through.',
        'inquisitive',
      ],
    ],
  },
  {
    id: 'the-spaceship',
    title: 'The Spaceship',
    theme: 'workshop',
    premise:
      'Five crew members share a spacecraft while completing a scientific mission.',
    characters: [
      [
        'Anika Rao',
        39,
        'captain',
        'Keep the mission and crew on course.',
        'She questioned the mission schedule before departure.',
        'composed',
      ],
      [
        'Basil Kim',
        34,
        'engineer',
        'Manage the ship energy supply.',
        'He proposed an untested efficiency adjustment.',
        'meticulous',
      ],
      [
        'Cleo Hart',
        31,
        'scientist',
        'Collect the mission observations.',
        'She suspects the data will challenge her earlier work.',
        'curious',
      ],
      [
        'Devon Ellis',
        42,
        'navigator',
        'Complete the planned route.',
        'He has been studying an alternative route.',
        'careful',
      ],
      [
        'Farah Noor',
        36,
        'communications officer',
        'Keep everyone informed and connected.',
        'She has drafted a personal message she has not sent.',
        'empathetic',
      ],
    ],
  },
  {
    id: 'the-roommates',
    title: 'The Roommates',
    theme: 'studio',
    premise: 'Five housemates negotiate the rhythms of a shared apartment.',
    characters: [
      [
        'Alma Cruz',
        27,
        'chef',
        'Agree on a fair kitchen schedule.',
        'She has been testing recipes late at night.',
        'energetic',
      ],
      [
        'Bryn Lewis',
        30,
        'student',
        'Find quiet time for a project.',
        'The project deadline is sooner than she admitted.',
        'focused',
      ],
      [
        'Cass Morgan',
        34,
        'designer',
        'Make the shared room more welcoming.',
        'They bought a large decoration without asking.',
        'creative',
      ],
      [
        'Dina Fox',
        29,
        'nurse',
        'Keep the apartment chores balanced.',
        'She swapped a shift and has less free time than expected.',
        'organized',
      ],
      [
        'Emil Novak',
        33,
        'musician',
        'Arrange a regular practice slot.',
        'He promised a friend they could visit.',
        'sociable',
      ],
    ],
  },
];

export function authoredScenarioSetup(id: ScenarioId): OfficeSetup {
  const scenario = scenarioTemplates.find((entry) => entry.id === id);
  if (!scenario) throw new Error(`Unknown scenario: ${id}`);
  return OfficeSetupSchema.parse({
    premise: scenario.premise,
    roomTheme: scenario.theme,
    cast: scenario.characters.map(([name, age, role, goal, secret, trait]) => ({
      name,
      age,
      role,
      goal,
      secret,
      traits: [trait],
    })),
  });
}

export function selectScenario(random: RandomSource): ScenarioId {
  const range = 0x1_0000_0000;
  const limit = range - (range % scenarioTemplates.length);
  for (;;) {
    const value = random.next();
    if (!Number.isFinite(value) || value < 0 || value >= 1)
      throw new RangeError('Scenario randomness must be in [0, 1)');
    const sample = Math.floor(value * range);
    if (sample < limit) {
      const selected = scenarioTemplates[sample % scenarioTemplates.length];
      if (!selected) throw new Error('Scenario selection failed');
      return selected.id;
    }
  }
}
