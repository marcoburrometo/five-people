import type { RootInitialSetupSchema } from '@five-people/contracts';

type InitialSetup = ReturnType<typeof RootInitialSetupSchema.parse>;

export function renderInitialSetup(container: HTMLElement, data: InitialSetup) {
  const field = (list: HTMLDListElement, label: string, value: string) => {
    const term = document.createElement('dt');
    const description = document.createElement('dd');
    term.textContent = label;
    description.textContent = value;
    list.append(term, description);
  };
  const overview = document.createElement('dl');
  overview.className = 'initial-setup-overview';
  field(overview, 'Episode', data.episode.id);
  field(overview, 'Scenario', data.episode.scenario);
  field(
    overview,
    'Initial suggestion',
    data.suggestion ?? 'No initial suggestion',
  );
  const premise = data.agents.find((agent) => agent.setup)?.setup?.premise;
  if (premise) field(overview, 'Story premise', premise);
  const cast = document.createElement('section');
  cast.className = 'initial-setup-cast';
  const castHeading = document.createElement('h4');
  castHeading.textContent = 'Initial cast';
  cast.append(castHeading);
  for (const agent of data.agents) {
    const section = document.createElement('details');
    const heading = document.createElement('summary');
    const name = document.createElement('span');
    name.textContent = agent.name;
    heading.append(name);
    if (agent.setup?.role) {
      const role = document.createElement('small');
      role.textContent = agent.setup.role;
      heading.append(role);
    }
    const fields = document.createElement('dl');
    if (agent.setup) {
      field(fields, 'Role', agent.setup.role);
      field(fields, 'Age', agent.setup.age?.toString() ?? 'Not recorded');
      field(fields, 'Traits', agent.setup.traits.join(', '));
      if (agent.setup.historyDraft)
        field(fields, 'History draft', agent.setup.historyDraft);
    } else if (agent.narrative) {
      field(fields, 'Role and age', 'Not recorded for this episode');
      field(fields, 'Traits', agent.narrative.traits.join(', '));
      field(fields, 'Needs', agent.narrative.needs.join('; '));
      field(fields, 'Initial thoughts', agent.narrative.thoughts.join('; '));
      field(fields, 'Background', agent.narrative.history);
    }
    field(fields, 'Goals', agent.goals.join('; ') || 'None recorded');
    field(fields, 'Secrets', agent.secrets.join('; ') || 'None recorded');
    if (agent.backgroundInfluence) {
      field(fields, 'Private history', agent.backgroundInfluence.past);
      field(
        fields,
        'Influence',
        `${agent.backgroundInfluence.tendency} (${agent.backgroundInfluence.strength})`,
      );
    }
    section.append(heading, fields);
    cast.append(section);
  }
  container.replaceChildren(overview, cast);
}
