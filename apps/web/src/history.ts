import type { PublicWorldEvent } from '@five-people/contracts';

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

export function describePublicEvent(
  event: PublicWorldEvent,
  names: ReadonlyMap<string, string>,
): string {
  switch (event.type) {
    case 'root.intervention':
      return 'A local root story suggestion was introduced.';
    case 'agent.action_hidden':
      return 'A private action occurred.';
    case 'agent.status_changed':
      return `${names.get(event.payload.agentId) ?? event.payload.agentId} is ${event.payload.status}.`;
    case 'world.object_added':
      return `Object added: ${event.payload.object.id}.`;
    case 'world.object_removed':
      return `Object removed: ${event.payload.objectId}.`;
    case 'world.weather_changed':
      return `Weather changed to ${event.payload.weather}.`;
    case 'action.applied': {
      const name = names.get(event.payload.agentId) ?? event.payload.agentId;
      const action = event.payload.action;
      switch (action.type) {
        case 'MOVE_TO':
          return `${name} moved to (${action.position.x}, ${action.position.y}).`;
        case 'SPEAK':
          return `${name}: ${action.text}`;
        case 'USE_OBJECT':
          return `${name} used ${action.objectId}.`;
        case 'WAIT':
          return `${name} waited ${action.seconds} seconds.`;
        case 'SIT':
          return `${name} sat on ${action.objectId}.`;
        case 'SLEEP':
          return `${name} slept.`;
        case 'REACT':
          return `${name} reacted: ${action.reaction}.`;
      }
    }
  }
}
