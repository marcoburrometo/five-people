import { stdin, stdout } from 'node:process';
import { createInterface } from 'node:readline/promises';
import {
  applicationDefault,
  deleteApp,
  initializeApp,
} from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

const usage =
  'Usage: set-admin-claim.mjs --project <production-project-id> --confirm-project <same-id> --uid <firebase-uid>';

function readOptions(args) {
  const options = new Map();
  for (let index = 0; index < args.length; index += 2) {
    const name = args[index];
    const value = args[index + 1];
    if (!name?.startsWith('--') || !value || value.startsWith('--')) {
      throw new Error(usage);
    }
    if (!['--project', '--confirm-project', '--uid'].includes(name))
      throw new Error(`Unknown option: ${name}\n${usage}`);
    if (options.has(name)) throw new Error(`Duplicate option: ${name}`);
    options.set(name, value);
  }
  return options;
}

const options = readOptions(process.argv.slice(2));
const projectId = options.get('--project');
const confirmedProjectId = options.get('--confirm-project');
const uid = options.get('--uid');

if (!projectId || !confirmedProjectId || !uid) {
  throw new Error(usage);
}
if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId)) {
  throw new Error('--project must be a valid Firebase project ID');
}
if (projectId.startsWith('demo-')) {
  throw new Error('Refusing to modify a demo Firebase project');
}
if (confirmedProjectId !== projectId) {
  throw new Error('--confirm-project must exactly match --project');
}
if (process.env.FIREBASE_AUTH_EMULATOR_HOST) {
  throw new Error(
    'Unset FIREBASE_AUTH_EMULATOR_HOST before modifying production',
  );
}

const readline = createInterface({ input: stdin, output: stdout });
let app;

try {
  console.log(`Target production project: ${projectId}`);
  console.log(`Target Firebase Auth UID: ${uid}`);
  const confirmation = await readline.question(
    'Type "grant admin and root" to continue: ',
  );
  if (confirmation !== 'grant admin and root') {
    throw new Error('Confirmation did not match; no changes were made');
  }

  let writeAttempted = false;
  try {
    app = initializeApp(
      { credential: applicationDefault(), projectId },
      'set-production-admin-claim',
    );
    const auth = getAuth(app);
    const user = await auth.getUser(uid);
    if (user.customClaims?.admin === true && user.customClaims?.root === true) {
      console.log(`UID ${uid} already has the admin and root claims.`);
    } else {
      writeAttempted = true;
      await auth.setCustomUserClaims(uid, {
        ...user.customClaims,
        admin: true,
        root: true,
      });
      const updatedUser = await auth.getUser(uid);
      if (
        updatedUser.customClaims?.admin !== true ||
        updatedUser.customClaims?.root !== true
      ) {
        throw new Error('Could not verify both claims after updating them');
      }
      console.log(
        `Admin and root claims granted to UID ${uid} in ${projectId}.`,
      );
    }
  } catch (error) {
    const code =
      typeof error?.code === 'string' && /^auth\/[a-z0-9-]+$/.test(error.code)
        ? ` (${error.code})`
        : '';
    console.error(`Firebase Auth operation failed${code}.`);
    if (writeAttempted) {
      console.error(
        'The update may have been applied; verify before retrying.',
      );
    } else {
      console.error('No claim update was attempted.');
    }
    process.exitCode = 1;
  }
} finally {
  readline.close();
  if (app) await deleteApp(app);
}
