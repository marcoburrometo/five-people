import type { BackgroundInfluence } from '@five-people/contracts';
import type { RandomSource } from '@five-people/world-engine';

interface Backstory {
  id: string;
  past: string;
  tendencies: BackgroundInfluence['tendency'][];
}

const backstories: readonly Backstory[] = [
  {
    id: 'partner-disagreement',
    past: 'An unresolved disagreement with a partner has been on their mind since before arriving.',
    tendencies: ['distracted', 'sociable', 'driven'],
  },
  {
    id: 'old-credit',
    past: 'At a former workplace, someone else took credit for their contribution.',
    tendencies: ['guarded', 'driven', 'irritable'],
  },
  {
    id: 'patient-mentor',
    past: 'A patient mentor once gave them a second chance after a costly mistake.',
    tendencies: ['supportive', 'reflective', 'confident'],
  },
  {
    id: 'friendship-rift',
    past: 'A long friendship has felt strained since a misunderstanding they have not cleared up.',
    tendencies: ['reflective', 'guarded', 'sociable'],
  },
  {
    id: 'small-victory',
    past: 'They recently finished a difficult personal project after many failed attempts.',
    tendencies: ['confident', 'playful', 'supportive'],
  },
  {
    id: 'moving-boxes',
    past: 'They spent the previous evening packing for a move and slept less than usual.',
    tendencies: ['distracted', 'irritable', 'reflective'],
  },
  {
    id: 'amateur-music',
    past: 'Playing in an amateur music group taught them to improvise and listen to others.',
    tendencies: ['playful', 'supportive', 'sociable'],
  },
  {
    id: 'broken-promise',
    past: 'They once relied on a promise that a former collaborator quietly broke.',
    tendencies: ['guarded', 'driven', 'reflective'],
  },
  {
    id: 'unexpected-praise',
    past: 'An old teacher recently sent an unexpected note praising how far they have come.',
    tendencies: ['confident', 'supportive', 'playful'],
  },
  {
    id: 'unfinished-apology',
    past: 'They have been putting off an apology for snapping at someone close to them.',
    tendencies: ['distracted', 'reflective', 'supportive'],
  },
  {
    id: 'community-kitchen',
    past: 'Volunteering in a community kitchen taught them how much a small gesture can matter.',
    tendencies: ['supportive', 'sociable', 'playful'],
  },
  {
    id: 'missed-chance',
    past: 'They once passed up a creative opportunity out of caution and still wonder about it.',
    tendencies: ['driven', 'reflective', 'confident'],
  },
  {
    id: 'old-competition',
    past: 'They narrowly lost a friendly competition after underestimating their own preparation.',
    tendencies: ['driven', 'playful', 'irritable'],
  },
  {
    id: 'garden-patience',
    past: 'Years of tending a small garden taught them not to rush things that need time.',
    tendencies: ['reflective', 'supportive', 'confident'],
  },
  {
    id: 'family-reunion',
    past: 'A recent warm reunion with distant relatives left them feeling more connected.',
    tendencies: ['sociable', 'playful', 'supportive'],
  },
  {
    id: 'public-stumble',
    past: 'They once froze during a public presentation, then gradually learned to try again.',
    tendencies: ['guarded', 'supportive', 'driven'],
  },
  {
    id: 'rescued-recipe',
    past: 'They recently rediscovered a favorite childhood recipe in an old notebook.',
    tendencies: ['playful', 'reflective', 'sociable'],
  },
  {
    id: 'quiet-boundary',
    past: 'Always saying yes once left them overwhelmed, so they have been learning to set boundaries.',
    tendencies: ['guarded', 'reflective', 'confident'],
  },
];

export function sampleBackstories(
  agentIds: readonly string[],
  random: RandomSource,
): Map<string, BackgroundInfluence> {
  const draw = () => {
    const value = random.next();
    if (!Number.isFinite(value) || value < 0 || value >= 1)
      throw new RangeError('Backstory randomness must be in [0, 1)');
    return value;
  };
  const pick = <T>(items: T[]): T => {
    const [item] = items.splice(Math.floor(draw() * items.length), 1);
    if (item === undefined) throw new RangeError('Backstory pool is empty');
    return item;
  };
  const roll = draw();
  const count = Math.min(agentIds.length, roll < 0.25 ? 0 : roll < 0.8 ? 1 : 2);
  const remainingAgents = [...agentIds];
  const remainingStories = [...backstories];
  const selected = new Map<string, BackgroundInfluence>();
  for (let index = 0; index < count; index += 1) {
    const agentId = pick(remainingAgents);
    const story = pick(remainingStories);
    selected.set(agentId, {
      id: story.id,
      past: story.past,
      tendency: pick([...story.tendencies]),
      strength: draw() < 0.7 ? 'subtle' : 'noticeable',
    });
  }
  return selected;
}
