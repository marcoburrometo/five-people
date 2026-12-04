import { MapObjectKindSchema } from '@five-people/contracts';
import type { z } from 'zod';

const fields = new Set([
  'outcome',
  'steps',
  'type',
  'changes',
  'object',
  'id',
  'kind',
  'position',
  'x',
  'y',
  'smoke',
  'weather',
  'lighting',
  'objectId',
  'command',
  'agentId',
  'action',
  'targetAgentId',
  'interaction',
  'text',
  'delivery',
  'seconds',
  'reaction',
  'related',
  'sceneSignal',
]);
const values = new Set([
  ...MapObjectKindSchema.options,
  'plan',
  'unsupported',
  'scene',
  'action',
  'fire',
  'lighting',
  'weather',
  'add-object',
  'remove-object',
  'MOVE_TO',
  'SPEAK',
  'WHISPER',
  'INTERACT',
  'USE_OBJECT',
  'WAIT',
  'SIT',
  'SLEEP',
  'REACT',
  'clear',
  'rain',
  'storm',
  'snow',
  'normal',
  'outage',
  'happy',
  'sad',
  'angry',
  'surprised',
  'neutral',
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
  'shouting',
  'crying',
]);

export function diagnosticOutputShape(output: unknown): string {
  function shape(value: unknown, depth: number): unknown {
    if (depth > 8) return '[depth limit]';
    if (value === null || typeof value === 'boolean') return value;
    if (typeof value === 'number') return '[number]';
    if (typeof value === 'string')
      return values.has(value) ? value : '[redacted]';
    if (Array.isArray(value)) {
      const items = value.slice(0, 6).map((item) => shape(item, depth + 1));
      if (value.length > 6) items.push('[additional items]');
      return items;
    }
    if (typeof value === 'object') {
      const result: Record<string, unknown> = {};
      let unknownFields = 0;
      for (const [key, item] of Object.entries(value)) {
        if (fields.has(key)) result[key] = shape(item, depth + 1);
        else unknownFields++;
      }
      if (unknownFields) result['[unrecognized fields]'] = unknownFields;
      return result;
    }
    return '[unavailable]';
  }
  const text = JSON.stringify(shape(output, 0), null, 2);
  return text.length > 1500 ? `${text.slice(0, 1480)}\n[truncated]` : text;
}

export function diagnosticSerializedOutputShape(output: string): string {
  try {
    return diagnosticOutputShape(JSON.parse(output));
  } catch {
    return '[Output unavailable: invalid or truncated JSON]';
  }
}

export function diagnosticIssues(issues: readonly z.core.$ZodIssue[]): string {
  return issues
    .slice(0, 4)
    .map((issue) => {
      const path = issue.path
        .map((part) =>
          typeof part === 'number'
            ? `[${part}]`
            : typeof part === 'string' && fields.has(part)
              ? `.${part}`
              : '.[redacted]',
        )
        .join('');
      return `$${path}: ${issue.code}`;
    })
    .join('; ')
    .slice(0, 120);
}
