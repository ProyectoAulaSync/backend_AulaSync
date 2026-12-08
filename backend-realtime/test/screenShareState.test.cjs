const assert = require('node:assert/strict');
const test = require('node:test');
const {
  clearPresentation,
  getPresenter,
  parseScreenPayload,
  startPresentation,
  stopPresentation,
} = require('../dist/screenShareState.js');

const presenter = { uid: 'uid-1', nombre: 'Ana', socketId: 'socket-1' };

test('screen payload requires a non-empty roomId string', () => {
  assert.deepEqual(parseScreenPayload({ roomId: ' room-1 ' }), { ok: true, roomId: 'room-1' });
  assert.deepEqual(parseScreenPayload({ roomId: 1 }), { ok: false, roomId: '' });
  assert.deepEqual(parseScreenPayload({}), { ok: false, roomId: '' });
});

test('first presenter starts and another UID is rejected as busy', () => {
  const started = startPresentation(undefined, presenter);
  assert.equal(started.status, 'started');
  assert.deepEqual(startPresentation(started.state, { uid: 'uid-2', nombre: 'Luis', socketId: 'socket-2' }), {
    status: 'busy',
    state: presenter,
  });
});

test('repeating start for the same UID is idempotent', () => {
  const result = startPresentation(presenter, { ...presenter });
  assert.equal(result.status, 'already-presenting');
  assert.deepEqual(result.state, presenter);
});

test('getPresenter exposes the public presenter or null', () => {
  assert.deepEqual(getPresenter(presenter), { uid: 'uid-1', nombre: 'Ana' });
  assert.equal(getPresenter(undefined), null);
});

test('explicit stop returns its roomId and stopped reason', () => {
  assert.deepEqual(stopPresentation('room-1', presenter, presenter.uid, presenter.socketId), {
    state: undefined,
    stopped: { roomId: 'room-1', uid: 'uid-1', motivo: 'stopped' },
  });
});

test('cleanup returns the requested reason for each lifecycle path', () => {
  for (const motivo of ['left', 'disconnected', 'kicked', 'replaced']) {
    assert.deepEqual(clearPresentation('room-1', presenter, presenter.uid, presenter.socketId, motivo), {
      state: undefined,
      stopped: { roomId: 'room-1', uid: 'uid-1', motivo },
    });
  }
});

test('cleanup requires the matching UID and socket and is idempotent', () => {
  const wrongUid = clearPresentation('room-1', presenter, 'uid-2', presenter.socketId, 'kicked');
  assert.deepEqual(wrongUid, { state: presenter, stopped: null });

  const wrongSocket = clearPresentation('room-1', presenter, presenter.uid, 'socket-old', 'replaced');
  assert.deepEqual(wrongSocket, { state: presenter, stopped: null });

  const firstStop = clearPresentation('room-1', presenter, presenter.uid, presenter.socketId, 'disconnected');
  const repeatedStop = clearPresentation('room-1', firstStop.state, presenter.uid, presenter.socketId, 'disconnected');
  assert.deepEqual(repeatedStop, { state: undefined, stopped: null });
});
