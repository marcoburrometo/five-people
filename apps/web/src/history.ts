import {
  AnimalKindSchema,
  type Environment,
  formatSpeech,
  type MapObject,
  type PublicSnapshot,
  type PublicWorldEvent,
} from '@five-people/contracts';

export class PublicEventCursor {
  sequence = 0;
  readonly episodeId: string;

  constructor(episodeId: string) {
    this.episodeId = episodeId;
  }

  accept(event: PublicWorldEvent): boolean {
    if (event.episodeId !== this.episodeId)
      throw new Error('Unexpected episode');
    if (event.sequence <= this.sequence) return false;
    if (event.sequence !== this.sequence + 1) throw new Error('Event gap');
    this.sequence = event.sequence;
    return true;
  }
}

export class LivePlaybackBacklog {
  private pending = 0;
  private readonly limit = 20;

  add(sequence: number, snapshotSequence: number): boolean {
    if (sequence <= snapshotSequence) return true;
    this.pending += 1;
    return this.pending <= this.limit;
  }

  complete(sequence: number, snapshotSequence: number): void {
    if (sequence > snapshotSequence) this.pending -= 1;
  }
}

export class PublicEventDescriptions {
  private readonly objects: Map<string, MapObject>;
  private readonly descriptions = new WeakMap<PublicWorldEvent, string>();
  private readonly names: ReadonlyMap<string, string>;

  constructor(snapshot: Pick<PublicSnapshot, 'objects' | 'agents'>) {
    this.objects = new Map(
      snapshot.objects.map((object) => [object.id, object]),
    );
    this.names = new Map(
      snapshot.agents.map((agent) => [agent.id, agent.name]),
    );
  }

  add(event: PublicWorldEvent): void {
    this.descriptions.set(
      event,
      describePublicEvent(event, this.names, this.objects),
    );
    if (event.type === 'world.object_added')
      this.objects.set(event.payload.object.id, event.payload.object);
    if (event.type === 'world.object_removed')
      this.objects.delete(event.payload.objectId);
    if (event.type === 'world.context_changed')
      for (const change of event.payload.changes ?? [event.payload.change]) {
        if (change.type === 'add-object')
          this.objects.set(change.object.id, change.object);
        if (change.type === 'remove-object')
          this.objects.delete(change.objectId);
      }
  }

  describe(event: PublicWorldEvent): string {
    return (
      this.descriptions.get(event) ??
      describePublicEvent(event, this.names, this.objects)
    );
  }
}

export function formatHistoryTime(occurredAt: string): string {
  return `${new Date(occurredAt).toISOString().slice(11, 19)} UTC`;
}

export function showInHistory(event: PublicWorldEvent): boolean {
  return (
    event.type !== 'action.applied' ||
    (event.payload.action.type !== 'WAIT' &&
      event.payload.action.type !== 'MOVE_TO')
  );
}

export function historyEventCategory(event: PublicWorldEvent): {
  kind:
    | 'suggestion'
    | 'scene'
    | 'dialogue'
    | 'movement'
    | 'interaction'
    | 'status'
    | 'private';
  label: string;
} {
  switch (event.type) {
    case 'root.intervention':
      return { kind: 'suggestion', label: 'Suggestion' };
    case 'agent.action_hidden':
      return { kind: 'private', label: 'Private action' };
    case 'agent.status_changed':
      return { kind: 'status', label: 'Status' };
    case 'action.applied':
      if (event.payload.action.type === 'SPEAK')
        return { kind: 'dialogue', label: 'Dialogue' };
      if (event.payload.action.type === 'MOVE_TO')
        return { kind: 'movement', label: 'Movement' };
      return { kind: 'interaction', label: 'Action' };
    default:
      return { kind: 'scene', label: 'Scene change' };
  }
}

export class EpisodeRecap {
  private readonly developments: PublicWorldEvent[] = [];
  private readonly interactions: PublicWorldEvent[] = [];

  add(event: PublicWorldEvent): void {
    let target: PublicWorldEvent[] | undefined;
    if (
      event.type === 'world.context_changed' ||
      event.type === 'world.weather_changed' ||
      event.type === 'world.object_added' ||
      event.type === 'world.object_removed'
    ) {
      target = this.developments;
    } else if (
      event.type === 'action.applied' &&
      event.payload.action.type !== 'WAIT' &&
      event.payload.action.type !== 'MOVE_TO'
    ) {
      target = this.interactions;
    }
    if (!target) return;
    target.push(event);
    if (target.length > 3) target.shift();
  }

  highlights(): {
    developments: readonly PublicWorldEvent[];
    interactions: readonly PublicWorldEvent[];
  } {
    return {
      developments: this.developments,
      interactions: this.interactions,
    };
  }
}

export class LiveSceneContext {
  private readonly environment: Environment;
  private readonly objects: Map<string, MapObject>;
  private scenarioState: PublicSnapshot['scenarioState'];
  private readonly names: Map<string, string>;
  private dialogue: Extract<
    PublicWorldEvent,
    { type: 'action.applied' }
  > | null = null;
  private action: Extract<PublicWorldEvent, { type: 'action.applied' }> | null =
    null;

  constructor(snapshot: PublicSnapshot) {
    this.environment = structuredClone(
      snapshot.environment ?? {
        weather: 'clear',
        lighting: 'normal',
        fire: null,
        smoke: false,
      },
    );
    this.objects = new Map(
      snapshot.objects.map((object) => [object.id, structuredClone(object)]),
    );
    this.scenarioState = structuredClone(snapshot.scenarioState);
    this.names = new Map(
      snapshot.agents.map((agent) => [agent.id, agent.name]),
    );
  }

  add(event: PublicWorldEvent, live: boolean): void {
    if (event.type === 'action.applied') {
      if (event.payload.action.type === 'SPEAK') this.dialogue = event;
      else if (event.payload.action.type !== 'WAIT') this.action = event;
    }
    if (!live) return;
    if (event.type === 'action.applied' && event.payload.scenarioState)
      this.scenarioState = structuredClone(event.payload.scenarioState);
    if (event.type === 'action.applied' && event.payload.environment)
      Object.assign(
        this.environment,
        structuredClone(event.payload.environment),
      );
    if (event.type === 'world.weather_changed')
      this.environment.weather = event.payload.weather;
    if (event.type === 'world.object_added')
      this.objects.set(event.payload.object.id, event.payload.object);
    if (event.type === 'world.object_removed')
      this.objects.delete(event.payload.objectId);
    if (event.type !== 'world.context_changed') return;
    for (const change of event.payload.changes ?? [event.payload.change]) {
      if (change.type === 'fire') {
        this.environment.fire = change.position;
        this.environment.smoke = change.smoke;
      } else if (change.type === 'lighting') {
        this.environment.lighting = change.lighting;
      } else if (change.type === 'weather') {
        this.environment.weather = change.weather;
      } else if (change.type === 'add-object') {
        this.objects.set(change.object.id, change.object);
      } else if (change.type === 'remove-object') {
        this.objects.delete(change.objectId);
      }
    }
  }

  view() {
    const conditions = [];
    const scenario = this.scenarioState;
    if (
      scenario?.scenarioId === 'the-family' ||
      scenario?.scenarioId === 'the-roommates'
    )
      conditions.push(`Chores remaining: ${scenario.choresRemaining}`);
    if (scenario?.scenarioId === 'the-roommates') {
      conditions.push(
        scenario.turnAgentId
          ? `Shared space: ${this.names.get(scenario.turnAgentId) ?? scenario.turnAgentId}'s turn`
          : 'Shared space: available',
      );
      if (scenario.waitingAgentIds.length)
        conditions.push(
          `Waiting: ${scenario.waitingAgentIds.map((id) => this.names.get(id) ?? id).join(', ')}`,
        );
    }
    if (scenario?.scenarioId === 'the-party') {
      conditions.push(`Refreshments: ${scenario.refreshments}/5`);
      conditions.push(`Music: ${scenario.musicPlaying ? 'playing' : 'off'}`);
    }
    if (scenario?.scenarioId === 'the-cabin') {
      conditions.push(`Fuel: ${scenario.fuel}/3`);
      conditions.push(`Heating: ${scenario.heating ? 'on' : 'off'}`);
    }
    if (scenario?.scenarioId === 'the-spaceship') {
      conditions.push(`Energy: ${scenario.energy}/3`);
      conditions.push(`Mission stage: ${scenario.missionStage}/3`);
    }
    if (this.environment.fire) conditions.push('Fire in the room');
    if (this.environment.smoke) conditions.push('Smoke');
    if (this.environment.lighting === 'outage') conditions.push('Power outage');
    if (this.environment.weather !== 'clear')
      conditions.push(`Weather: ${this.environment.weather}`);
    for (const [kind, singular, plural] of [
      ...AnimalKindSchema.options.map(
        (kind) =>
          [
            kind,
            kind.charAt(0).toUpperCase() + kind.slice(1),
            kind === 'sheep' || kind === 'deer'
              ? kind
              : kind === 'fox'
                ? 'foxes'
                : `${kind}s`,
          ] as const,
      ),
      ['person', 'Visitor', 'Visitors'] as const,
      ['child', 'Child', 'Children'] as const,
      ['worker', 'Worker', 'Workers'] as const,
    ]) {
      const count = [...this.objects.values()].filter(
        (object) => object.kind === kind,
      ).length;
      if (count)
        conditions.push(
          count === 1
            ? `${singular} present`
            : `${count} ${plural.toLowerCase()} present`,
        );
    }
    return {
      conditions: conditions.length ? conditions : ['No active scene effects'],
      dialogue: this.dialogue,
      action: this.action,
    };
  }
}

export function describePublicEvent(
  event: PublicWorldEvent,
  names: ReadonlyMap<string, string>,
  objects?: ReadonlyMap<string, MapObject>,
): string {
  const objectName = (id: string) => {
    const kind = objects?.get(id)?.kind;
    if (!kind || kind === 'other') return 'an object';
    return `the ${kind === 'person' ? 'visitor' : kind.replaceAll('-', ' ')}`;
  };
  switch (event.type) {
    case 'root.intervention':
      return event.payload.text
        ? `Suggested: ${event.payload.text}`
        : 'Suggestion text is not available.';
    case 'agent.action_hidden':
      return 'A private action occurred.';
    case 'agent.status_changed':
      return `${names.get(event.payload.agentId) ?? event.payload.agentId} is ${event.payload.status}.`;
    case 'world.object_added':
      return `Object added: ${event.payload.object.kind.replaceAll('-', ' ')}.`;
    case 'world.object_removed':
      return `Object removed: ${objectName(event.payload.objectId)}.`;
    case 'world.weather_changed':
      return `Weather changed to ${event.payload.weather}.`;
    case 'world.context_changed': {
      if (event.payload.changes) {
        const currentObjects = new Map(objects);
        return event.payload.changes
          .map((change) => {
            const description = describePublicEvent(
              {
                ...event,
                payload: {
                  change,
                  characterUpdates: event.payload.characterUpdates,
                },
              },
              names,
              currentObjects,
            );
            if (change.type === 'add-object')
              currentObjects.set(change.object.id, change.object);
            if (change.type === 'remove-object')
              currentObjects.delete(change.objectId);
            return description;
          })
          .join(' ');
      }
      const change = event.payload.change;
      switch (change.type) {
        case 'fire':
          return change.position
            ? 'Fire appeared in the room.'
            : 'The fire was extinguished.';
        case 'lighting':
          return change.lighting === 'outage'
            ? 'The lights went out.'
            : 'The lights came back on.';
        case 'weather':
          return `Weather changed to ${change.weather}.`;
        case 'add-object':
          if (change.object.kind === 'dog') return 'A dog entered the room.';
          if (change.object.kind === 'cat') return 'A cat entered the room.';
          if (change.object.kind === 'person')
            return 'A visitor entered the room.';
          if (AnimalKindSchema.safeParse(change.object.kind).success) {
            const kind = change.object.kind;
            return `${/^[aeiou]/.test(kind) ? 'An' : 'A'} ${kind} appeared in the room.`;
          }
          if (change.object.kind === 'child')
            return 'A child appeared in the room.';
          if (change.object.kind === 'worker')
            return 'A worker appeared in the room.';
          if (change.object.kind === 'bicycle')
            return 'A bicycle appeared in the room.';
          if (change.object.kind === 'cactus')
            return 'A cactus appeared in the room.';
          if (change.object.kind === 'rug')
            return 'A rug appeared in the room.';
          return `Object added: ${change.object.kind}.`;
        case 'remove-object':
          return `Object removed: ${objectName(change.objectId)}.`;
      }
      throw new Error('Unsupported scene change');
    }
    case 'action.applied': {
      const name = names.get(event.payload.agentId) ?? event.payload.agentId;
      const action = event.payload.action;
      switch (action.type) {
        case 'MOVE_TO':
          return `${name} moved to (${action.position.x}, ${action.position.y}).`;
        case 'SPEAK':
          return `${name}: ${formatSpeech(action.text, action.delivery)}`;
        case 'INTERACT': {
          const target =
            names.get(action.targetAgentId) ?? action.targetAgentId;
          const descriptions = {
            wave: `waved to ${target}`,
            nod: `nodded to ${target}`,
            point: `pointed at ${target}`,
            handshake: `shook hands with ${target}`,
            'high-five': `high-fived ${target}`,
            'fist-bump': `fist-bumped ${target}`,
            'shoulder-pat': `patted ${target}'s shoulder`,
            hug: `hugged ${target}`,
            kiss: `kissed ${target}`,
            push: `pushed ${target}`,
            slap: `slapped ${target}`,
            punch: `punched ${target}`,
            kick: `kicked ${target}`,
          } satisfies Record<typeof action.interaction, string>;
          return `${name} ${descriptions[action.interaction]}.`;
        }
        case 'USE_OBJECT':
          if (event.payload.scenarioState) {
            const state = event.payload.scenarioState;
            if (
              action.objectId === 'scenario-chores' &&
              'choresRemaining' in state
            )
              return `${name} completed a chore. ${state.choresRemaining} remaining.`;
            if (state.scenarioId === 'the-party') {
              if (action.objectId === 'scenario-music')
                return `${name} turned the music ${state.musicPlaying ? 'on' : 'off'}.`;
              if (
                action.objectId === 'scenario-supplies' ||
                action.objectId === 'scenario-refreshments'
              )
                return `${name} ${action.objectId === 'scenario-supplies' ? 'prepared' : 'enjoyed'} refreshments. ${state.refreshments} servings ready.`;
            }
            if (state.scenarioId === 'the-cabin') {
              if (action.objectId === 'scenario-heater')
                return `${name} turned the heating ${state.heating ? 'on' : 'off'}. Fuel: ${state.fuel}.`;
              if (action.objectId === 'scenario-fuel')
                return `${name} replenished fuel. ${state.fuelSupply} in reserve.`;
            }
            if (
              state.scenarioId === 'the-spaceship' &&
              (action.objectId === 'scenario-console' ||
                action.objectId === 'scenario-energy')
            )
              return action.objectId === 'scenario-console'
                ? `${name} advanced the mission to stage ${state.missionStage} of 3.`
                : `${name} replenished energy. Reserve: ${state.energy}.`;
            if (
              state.scenarioId === 'the-roommates' &&
              action.objectId === 'scenario-turn'
            ) {
              if (state.turnAgentId === event.payload.agentId)
                return `${name} took the shared-space turn.`;
              if (state.waitingAgentIds.includes(event.payload.agentId))
                return `${name} requested the shared-space turn.`;
              return `${name} updated the shared-space turn.`;
            }
          }
          if (
            event.payload.environment?.lighting === 'normal' &&
            event.payload.objectEffect === 'restore-power'
          )
            return `${name} restored the power using ${objectName(action.objectId)}.`;
          if (
            event.payload.environment?.fire === null &&
            event.payload.objectEffect === 'extinguish-fire'
          )
            return `${name} extinguished the fire using ${objectName(action.objectId)}.`;
          return `${name} used ${objectName(action.objectId)}.`;
        case 'WAIT':
          return `${name} waited ${action.seconds} seconds.`;
        case 'SIT':
          return `${name} sat on ${objectName(action.objectId)}.`;
        case 'SLEEP':
          return `${name} slept.`;
        case 'REACT':
          return `${name} reacted: ${action.reaction}.`;
      }
    }
  }
}
