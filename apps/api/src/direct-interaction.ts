import type { PublicSnapshot, SocialInteraction } from '@five-people/contracts';

const verbs: readonly [SocialInteraction, RegExp][] = [
  ['kiss', /^kiss(?:es|ed)?$/],
  ['hug', /^hug(?:s|ged)?$/],
  ['wave', /^wave(?:s|d)? (?:to|at)$/],
  ['nod', /^nod(?:s|ded)? (?:to|at)$/],
  ['point', /^point(?:s|ed)? at$/],
  ['handshake', /^(?:shake|shakes|shook) hands with$/],
  ['high-five', /^high[- ]five(?:s|d)?$/],
  ['fist-bump', /^fist[- ]bump(?:s|ed)?$/],
  ['shoulder-pat', /^pat(?:s|ted)? the shoulder of$/],
  ['push', /^push(?:es|ed)?$/],
  ['slap', /^slap(?:s|ped)?$/],
  ['punch', /^punch(?:es|ed)?$/],
  ['kick', /^kick(?:s|ed)?$/],
];

export function parseDirectInteraction(
  text: string,
  snapshot: PublicSnapshot,
):
  | {
      agentName: string;
      targetName: string;
      interaction: SocialInteraction;
    }
  | undefined {
  const normalize = (value: string) =>
    value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
  const input = normalize(text)
    .replace(/[.!?]$/, '')
    .trim();
  const aliases = snapshot.agents.map((agent) => {
    const name = normalize(agent.name);
    return {
      id: agent.id,
      name: agent.name,
      names: [...new Set([name, name.split(' ')[0] ?? name])],
    };
  });
  const unique = (name: string) =>
    aliases.filter((agent) => agent.names.includes(name)).length === 1;
  const matches = [];
  for (const actor of aliases) {
    for (const actorName of actor.names.filter(unique)) {
      if (!input.startsWith(`${actorName} `)) continue;
      for (const target of aliases) {
        if (actor.id === target.id) continue;
        for (const targetName of target.names.filter(unique)) {
          if (!input.endsWith(` ${targetName}`)) continue;
          const action = input
            .slice(actorName.length + 1, -(targetName.length + 1))
            .trim();
          for (const [interaction, pattern] of verbs) {
            if (pattern.test(action))
              matches.push({
                agentName: actor.name,
                targetName: target.name,
                interaction,
              });
          }
        }
      }
    }
  }
  return matches.length === 1 ? matches[0] : undefined;
}
