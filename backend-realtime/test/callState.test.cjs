const assert = require('node:assert/strict');
const test = require('node:test');
const {
  applyMediaPatch,
  initialMediaState,
  parseMediaStatePayload,
  snapshotMediaPeers,
} = require('../dist/callState.js');

test('initial media state treats only true values as enabled', () => {
  assert.deepEqual(initialMediaState(true, false), { audio: true, video: false });
  assert.deepEqual(initialMediaState(undefined, 1), { audio: false, video: false });
});

test('partial media updates preserve the other field', () => {
  assert.deepEqual(
    applyMediaPatch({ audio: false, video: true }, { audio: true }),
    { state: { audio: true, video: true }, changed: true },
  );
});

test('media payload requires a non-empty room and at least one boolean field', () => {
  assert.deepEqual(parseMediaStatePayload({ roomId: ' room-1 ', audio: false }), {
    ok: true,
    roomId: 'room-1',
    patch: { audio: false },
  });
  assert.deepEqual(parseMediaStatePayload({ roomId: 'room-1', audio: 'true' }), {
    ok: false,
    roomId: 'room-1',
  });
  assert.deepEqual(parseMediaStatePayload({ roomId: 'room-1' }), {
    ok: false,
    roomId: 'room-1',
  });
  assert.deepEqual(parseMediaStatePayload({ roomId: 1, video: true }), {
    ok: false,
    roomId: '',
  });
});

test('an unchanged media update does not request a broadcast', () => {
  const result = applyMediaPatch({ audio: true, video: false }, { audio: true });
  assert.equal(result.changed, false);
  assert.deepEqual(result.state, { audio: true, video: false });
});

test('late join snapshots peers with their current media state', () => {
  const peers = new Map([
    ['uid-1', { uid: 'uid-1', audio: false, video: true }],
    ['uid-2', { uid: 'uid-2', audio: true, video: false }],
    ['uid-3', { uid: 'uid-3', audio: true, video: true }],
  ]);
  const snapshots = snapshotMediaPeers(peers.values(), 'uid-3', ({ uid, audio, video }) => ({
    uid,
    audio,
    video,
  }));
  assert.deepEqual(snapshots, [
    { uid: 'uid-1', audio: false, video: true },
    { uid: 'uid-2', audio: true, video: false },
  ]);
});

test('replacement connection uses the media state sent by its own call:join', () => {
  const previous = initialMediaState(true, true);
  const replacement = initialMediaState(false, true);
  assert.deepEqual(previous, { audio: true, video: true });
  assert.deepEqual(replacement, { audio: false, video: true });
});
