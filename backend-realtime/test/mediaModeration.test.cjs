const assert = require('node:assert/strict');
const test = require('node:test');
const { applyMediaPatch } = require('../dist/callState.js');
const {
  decideForceOffAuthorization,
  forceOffPatch,
  isRoomHost,
  parseForceOffPayload,
} = require('../dist/mediaModeration.js');

const validPayload = { roomId: 'room-1', targetUid: 'uid-2', medios: 'audio' };

test('force-off payload accepts each supported media selection', () => {
  for (const medios of ['audio', 'video', 'ambos']) {
    assert.deepEqual(parseForceOffPayload({ ...validPayload, medios }), {
      ok: true,
      payload: { ...validPayload, medios },
    });
  }
});

test('force-off payload rejects invalid fields and non-object input', () => {
  const invalidPayloads = [
    null,
    [],
    {},
    { ...validPayload, roomId: '  ' },
    { ...validPayload, roomId: 1 },
    { ...validPayload, targetUid: '' },
    { ...validPayload, targetUid: 2 },
    { ...validPayload, medios: 'both' },
    { ...validPayload, medios: undefined },
  ];

  for (const input of invalidPayloads) {
    assert.equal(parseForceOffPayload(input).ok, false);
  }
});

test('force-off payload trims roomId and targetUid but validates medios exactly', () => {
  assert.deepEqual(parseForceOffPayload({
    roomId: ' room-1 ',
    targetUid: ' uid-2 ',
    medios: 'video',
  }), {
    ok: true,
    payload: { roomId: 'room-1', targetUid: 'uid-2', medios: 'video' },
  });
  assert.equal(parseForceOffPayload({ ...validPayload, medios: ' audio ' }).ok, false);
});

test('room host check uses strict UID equality and rejects a missing host UID', () => {
  assert.equal(isRoomHost('uid-host', 'uid-host'), true);
  assert.equal(isRoomHost('uid-other', 'uid-host'), false);
  assert.equal(isRoomHost(undefined, 'uid-host'), false);
});

test('force-off authorization allows host and rejects non-host or host target', () => {
  const base = {
    requesterUid: 'uid-host',
    hostUid: 'uid-host',
    targetUid: 'uid-peer',
    requesterInRoom: true,
    requesterIsActiveCallConnection: true,
    targetIsInCall: true,
  };

  assert.equal(decideForceOffAuthorization(base), null);
  assert.equal(decideForceOffAuthorization({ ...base, hostUid: 'uid-other' }), 'FORBIDDEN');
  assert.equal(decideForceOffAuthorization({ ...base, targetUid: 'uid-host' }), 'INVALID_PAYLOAD');
});

test('force-off authorization checks room and active call before host and target', () => {
  const base = {
    requesterUid: 'uid-host',
    hostUid: 'uid-other',
    targetUid: 'uid-host',
    requesterInRoom: false,
    requesterIsActiveCallConnection: false,
    targetIsInCall: false,
  };

  assert.equal(decideForceOffAuthorization(base), 'NOT_IN_ROOM');
  assert.equal(
    decideForceOffAuthorization({ ...base, requesterInRoom: true }),
    'NOT_IN_CALL',
  );
  assert.equal(
    decideForceOffAuthorization({
      ...base,
      requesterInRoom: true,
      requesterIsActiveCallConnection: true,
    }),
    'FORBIDDEN',
  );
});

test('force-off authorization reports a target that is not in the call', () => {
  assert.equal(decideForceOffAuthorization({
    requesterUid: 'uid-host',
    hostUid: 'uid-host',
    targetUid: 'uid-peer',
    requesterInRoom: true,
    requesterIsActiveCallConnection: true,
    targetIsInCall: false,
  }), 'PEER_NOT_AVAILABLE');
});

test('force-off patches only the selected media fields', () => {
  assert.deepEqual(forceOffPatch('audio'), { audio: false });
  assert.deepEqual(forceOffPatch('video'), { video: false });
  assert.deepEqual(forceOffPatch('ambos'), { audio: false, video: false });
});

test('applying an already-satisfied force-off patch is idempotent', () => {
  const first = applyMediaPatch({ audio: true, video: true }, forceOffPatch('audio'));
  const repeated = applyMediaPatch(first.state, forceOffPatch('audio'));

  assert.deepEqual(first, { state: { audio: false, video: true }, changed: true });
  assert.deepEqual(repeated, { state: { audio: false, video: true }, changed: false });
});
