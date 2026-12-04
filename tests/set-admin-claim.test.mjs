import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(
  new URL('../packages/database/scripts/set-admin-claim.mjs', import.meta.url),
);

function run(project, env = {}) {
  return spawnSync(
    process.execPath,
    [
      script,
      '--project',
      project,
      '--confirm-project',
      project,
      '--uid',
      'example-uid',
    ],
    {
      encoding: 'utf8',
      env: { ...process.env, FIREBASE_AUTH_EMULATOR_HOST: '', ...env },
    },
  );
}

test('rejects placeholder project IDs before prompting', () => {
  const result = run('ID_PROGETTO_PROD');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /valid Firebase project ID/);
  assert.doesNotMatch(result.stdout, /grant admin/);
});

test('refuses production operations when the auth emulator is configured', () => {
  const result = run('sample-prod-project', {
    FIREBASE_AUTH_EMULATOR_HOST: 'localhost:9099',
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Unset FIREBASE_AUTH_EMULATOR_HOST/);
  assert.doesNotMatch(result.stdout, /grant admin/);
});

function runWithFakeAuth(claims) {
  const appModule = `
    export const applicationDefault = () => ({});
    export const initializeApp = () => ({});
    export const deleteApp = async () => {};
  `;
  const authModule = `
    let claims = ${JSON.stringify(claims)};
    export const getAuth = () => ({
      getUser: async () => ({ customClaims: claims }),
      setCustomUserClaims: async (uid, next) => {
        claims = next;
        console.log('CLAIMS:' + JSON.stringify(claims));
      },
    });
  `;
  const moduleUrl = (source) =>
    `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
  const loader = `
    export function resolve(specifier, context, nextResolve) {
      if (specifier === 'firebase-admin/app')
        return { url: ${JSON.stringify(moduleUrl(appModule))}, shortCircuit: true };
      if (specifier === 'firebase-admin/auth')
        return { url: ${JSON.stringify(moduleUrl(authModule))}, shortCircuit: true };
      return nextResolve(specifier, context);
    }
  `;
  return spawnSync(
    process.execPath,
    [
      '--experimental-loader',
      moduleUrl(loader),
      script,
      '--project',
      'sample-prod-project',
      '--confirm-project',
      'sample-prod-project',
      '--uid',
      'example-uid',
    ],
    {
      input: 'grant admin and root\n',
      encoding: 'utf8',
      env: { ...process.env, FIREBASE_AUTH_EMULATOR_HOST: '' },
    },
  );
}

test('grants both claims while preserving existing claims', () => {
  const result = runWithFakeAuth({ admin: true, anotherClaim: 'preserved' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(
    result.stdout,
    /CLAIMS:{"admin":true,"anotherClaim":"preserved","root":true}/,
  );
  assert.match(result.stdout, /Admin and root claims granted/);
});

test('does not rewrite claims when both are already granted', () => {
  const result = runWithFakeAuth({ admin: true, root: true });
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /CLAIMS:/);
  assert.match(result.stdout, /already has the admin and root claims/);
});
