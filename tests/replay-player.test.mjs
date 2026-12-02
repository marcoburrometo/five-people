import assert from 'node:assert/strict';
import test from 'node:test';
import { ReplayPlayer } from '../apps/web/src/replay-player.ts';

const events = Array.from({ length: 3 }, (_, index) => ({
  sequence: index + 1,
}));
const until = async (predicate) => {
  const deadline = Date.now() + 3000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for replay');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

test('seeking reconstructs in order and playback resumes from that point', async () => {
  const applied = [];
  let state;
  const player = new ReplayPlayer(
    events,
    {
      async reset() {
        applied.push('reset');
      },
      async apply(event, instant) {
        applied.push([event.sequence, instant]);
      },
      setSpeed() {},
    },
    (position, playing) => {
      state = { position, playing };
    },
    (error) => {
      throw error;
    },
  );
  player.seek(2);
  await until(() => state.position === 2);
  assert.deepEqual(applied, ['reset', [1, true], [2, true]]);
  player.setSpeed(4);
  player.play();
  await until(() => state.position === 3 && !state.playing);
  assert.deepEqual(applied.at(-1), [3, false]);
  player.play();
  await until(() => applied.filter((value) => value === 'reset').length === 2);
  player.pause();
});

test('pause and seek during an in-flight event serialize reconstruction', async () => {
  let release;
  const applied = [];
  let state;
  const player = new ReplayPlayer(
    events,
    {
      async reset() {
        applied.push('reset');
      },
      async apply(event, instant) {
        applied.push([event.sequence, instant]);
        if (!instant)
          await new Promise((resolve) => {
            release = resolve;
          });
      },
      setSpeed() {},
    },
    (position, playing) => {
      state = { position, playing };
    },
    (error) => {
      throw error;
    },
  );
  player.play();
  await until(() => release);
  player.seek(2);
  release();
  await until(() => state.position === 2 && !state.playing);
  assert.deepEqual(applied, [[1, false], 'reset', [1, true], [2, true]]);
  assert.throws(() => player.seek(4), /Invalid replay position/);
});
