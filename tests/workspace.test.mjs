import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

test('all documented apps and packages are registered workspaces', () => {
  const expected = [
    'apps/web',
    'apps/api',
    'apps/simulation',
    'packages/contracts',
    'packages/world-engine',
    'packages/agent-engine',
    'packages/ai-provider',
    'packages/scenarios',
    'packages/database',
    'packages/game-engine',
    'packages/ui',
  ];

  for (const workspace of expected) {
    assert.ok(
      existsSync(join(root, workspace, 'package.json')),
      `${workspace} has a manifest`,
    );
    assert.ok(
      existsSync(join(root, workspace, 'tsconfig.json')),
      `${workspace} has a TypeScript config`,
    );
  }
});

test('shared TypeScript configuration enables strict checking', () => {
  const config = JSON.parse(
    readFileSync(join(root, 'tsconfig.base.json'), 'utf8'),
  );

  assert.equal(config.compilerOptions.strict, true);
  assert.equal(config.compilerOptions.noUncheckedIndexedAccess, true);
  assert.equal(config.compilerOptions.exactOptionalPropertyTypes, true);
});
