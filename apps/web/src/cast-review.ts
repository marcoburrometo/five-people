import {
  ReviewedCastProfilesSchema,
  type RootInitialSetupSchema,
} from '@five-people/contracts';

type Setup = ReturnType<typeof RootInitialSetupSchema.parse>;
type Profiles = ReturnType<typeof ReviewedCastProfilesSchema.parse>;

export function renderCastReview(
  container: HTMLElement,
  setup: Setup,
  profiles?: Profiles | null,
) {
  const saved = new Map(
    (profiles ?? []).map((profile) => [profile.agentId, profile]),
  );
  container.replaceChildren(
    ...setup.agents.map((agent) => {
      const section = document.createElement('fieldset');
      section.dataset.agentId = agent.id;
      const legend = document.createElement('legend');
      legend.textContent = agent.name;
      section.append(legend);
      const profile = saved.get(agent.id);
      const ageLabel = document.createElement('label');
      ageLabel.textContent = 'Age (optional)';
      const age = document.createElement('input');
      age.name = 'age';
      age.type = 'number';
      age.min = '18';
      age.max = '99';
      age.step = '1';
      age.value = String(profile?.age ?? agent.setup?.age ?? '');
      ageLabel.append(age);
      const addField = (
        name: string,
        value: string,
        maxLength: number,
        multiline = false,
        optional = false,
      ) => {
        const label = document.createElement('label');
        label.textContent = optional ? `${name} (optional)` : name;
        const input = multiline
          ? document.createElement('textarea')
          : document.createElement('input');
        input.name = name.toLowerCase();
        input.value = value;
        input.maxLength = maxLength;
        input.required = !optional;
        label.append(input);
        section.append(label);
      };
      addField('Role', profile?.role ?? agent.setup?.role ?? '', 120);
      section.append(ageLabel);
      addField(
        'Traits',
        profile?.traits.join(', ') ??
          agent.setup?.traits.join(', ') ??
          agent.narrative?.traits.join(', ') ??
          '',
        600,
      );
      addField(
        'History',
        profile?.history ??
          agent.setup?.historyDraft ??
          agent.narrative?.history ??
          '',
        500,
        true,
      );
      addField('Public goal', profile?.publicGoal ?? '', 240, true, true);
      return section;
    }),
  );
}

export function readCastReview(container: HTMLElement): Profiles {
  return ReviewedCastProfilesSchema.parse(
    [...container.querySelectorAll<HTMLFieldSetElement>('fieldset')].map(
      (section) => {
        const value = (name: string) => {
          const input = section.querySelector<
            HTMLInputElement | HTMLTextAreaElement
          >(`[name="${name}"]`);
          if (!input) throw new Error('Cast profile field is missing');
          return input.value;
        };
        const age = value('age').trim();
        const publicGoal = value('public goal').trim();
        return {
          agentId: section.dataset.agentId,
          role: value('role'),
          ...(age ? { age: Number(age) } : {}),
          traits: value('traits')
            .split(',')
            .map((trait) => trait.trim())
            .filter(Boolean),
          history: value('history'),
          ...(publicGoal ? { publicGoal } : {}),
        };
      },
    ),
  );
}
