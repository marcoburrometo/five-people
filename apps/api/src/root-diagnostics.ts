import type { RootDiagnostic } from '@five-people/contracts';
import type { Clock } from '@five-people/world-engine';

export function createRootDiagnostics(clock: Clock) {
  const entries: RootDiagnostic[] = [];
  return {
    record(entry: Omit<RootDiagnostic, 'at'>) {
      entries.push({ ...entry, at: clock.now().toISOString() });
      if (entries.length > 200) entries.shift();
    },
    snapshot() {
      return {
        history: 'current-process-only' as const,
        entries: [...entries],
      };
    },
  };
}

export type RootDiagnostics = ReturnType<typeof createRootDiagnostics>;
