import type { Server, Socket } from 'socket.io';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { db } from './config/firebase';
import { logSafeError } from './safeLog';
import { applyMediaPatch, initialMediaState, parseMediaStatePayload, snapshotMediaPeers, type MediaState } from './callState';
import {
  decideForceOffAuthorization,
  forceOffPatch,
  parseForceOffPayload,
} from './mediaModeration';
import { clearSocketRateLimit, consumeSocketRateLimit } from './rateLimit';
import {
  clearPresentation,
  getPresenter,
  parseScreenPayload,
  startPresentation,
  stopPresentation,
  type Presentation,
  type PresentationTransition,
  type StopReason,
} from './screenShareState';

/** Llamada WebRTC (malla): quién está transmitiendo en cada sala y relevo de señalización. */

type CallUser = { uid: string; nombre: string; username: string | null; avatar: string | null };
type Peer = CallUser & MediaState;
type CallEntry = Peer & { socketId: string };
type CallAck = (payload: Record<string, unknown>) => void;

/** roomId -> uid -> conexión activa en la llamada (una sola por usuario y sala). */
const calls = new Map<string, Map<string, CallEntry>>();
/** roomId -> timestamp (ms) de inicio de la videollamada activa. */
const callStartedAt = new Map<string, number>();
/** roomId -> presentador activo. */
const presentations = new Map<string, Presentation>();

const SIGNALS = {
  'webrtc-offer': 'offer',
  'webrtc-answer': 'answer',
  'webrtc-ice-candidate': 'candidate',
} as const;

function asObject(input: unknown): Record<string, unknown> {
  return input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function toPeer({ socketId: _socketId, ...peer }: CallEntry): Peer {
  return peer;
}

function fail(socket: Socket, code: string, message: string, roomId: string, ack?: unknown): void {
  const payload = { code, message, roomId };
  socket.emit('call:error', payload);
  if (typeof ack === 'function') (ack as CallAck)({ ok: false, ...payload });
}

function succeed(ack: unknown, payload: Record<string, unknown>): void {
  if (typeof ack === 'function') (ack as CallAck)({ ok: true, ...payload });
}

function formatCallDuration(elapsedMsInput: number): string {
  const elapsedMs = Math.max(0, elapsedMsInput);
  const totalMinutes = Math.round(elapsedMs / 60000);
  if (totalMinutes < 1) return 'menos de 1 minuto';
  if (totalMinutes === 1) return '1 minuto';
  if (totalMinutes < 60) return `${totalMinutes} minutos`;
  const hours = Math.floor(totalMinutes / 60);
  const rem = totalMinutes % 60;
  return rem === 0 ? `${hours} h` : `${hours} h ${rem} min`;
}

async function persistAndEmitSystemMessage(io: Server, roomId: string, texto: string): Promise<void> {
  try {
    const roomRef = db.collection('rooms').doc(roomId);
    const messageRef = roomRef.collection('messages').doc();
    const createdAt = FieldValue.serverTimestamp();
    const batch = db.batch();
    batch.set(messageRef, {
      id: messageRef.id,
      roomId,
      autorId: 'system',
      autorNombre: 'Sistema',
      texto,
      tipo: 'system',
      createdAt,
    });
    batch.update(roomRef, { updatedAt: createdAt });
    await batch.commit();

    const messageSnapshot = await messageRef.get();
    const timestamp = messageSnapshot.get('createdAt');
    const createdAtIso = timestamp instanceof Timestamp ? timestamp.toDate().toISOString() : new Date().toISOString();

    const message = {
      id: messageRef.id,
      roomId,
      autorId: 'system',
      autorNombre: 'Sistema',
      texto,
      tipo: 'system' as const,
      createdAt: createdAtIso,
    };
    io.to(roomId).emit('chat:message', message);
    io.to(roomId).emit('chat-message', message);
  } catch (error) {
    logSafeError('Error al emitir mensaje de sistema en la llamada', error);
  }
}

/** Saca de la llamada a la conexión indicada y avisa al resto. No hace nada si no estaba. */
export function removeFromCall(
  io: Server,
  roomId: string,
  uid: string,
  socketId: string,
  motivo: StopReason = 'left',
): void {
  const call = calls.get(roomId);
  if (call?.get(uid)?.socketId !== socketId) return;

  updatePresentation(
    io,
    roomId,
    clearPresentation(roomId, presentations.get(roomId), uid, socketId, motivo),
    socketId,
  );
  call.delete(uid);
  if (call.size === 0) {
    calls.delete(roomId);
    presentations.delete(roomId);
    const startedAt = callStartedAt.get(roomId);
    callStartedAt.delete(roomId);
    if (startedAt !== undefined) {
      const duracion = formatCallDuration(Date.now() - startedAt);
      void persistAndEmitSystemMessage(io, roomId, `Reunión finalizada · ${duracion}`);
    }
  }
  io.to(roomId).except(socketId).emit('call:peer-left', { roomId, uid });
}

export function removeSocketFromAllCalls(
  io: Server,
  uid: string,
  socketId: string,
  motivo: StopReason = 'disconnected',
): void {
  clearSocketRateLimit(socketId);
  for (const roomId of [...calls.keys()]) removeFromCall(io, roomId, uid, socketId, motivo);
}

export function deleteCall(roomId: string): void {
  calls.delete(roomId);
  callStartedAt.delete(roomId);
  presentations.delete(roomId);
}

function updatePresentation(
  io: Server,
  roomId: string,
  transition: PresentationTransition,
  excludedSocketId?: string,
): void {
  if (transition.state) presentations.set(roomId, transition.state);
  else presentations.delete(roomId);

  if (!transition.stopped) return;
  const broadcaster = io.to(roomId);
  if (excludedSocketId) {
    broadcaster.except(excludedSocketId).emit('screen:stopped', transition.stopped);
  } else {
    broadcaster.emit('screen:stopped', transition.stopped);
  }
}

export function registerCallHandlers(
  io: Server,
  socket: Socket,
  user: CallUser,
  enqueue: (task: () => void) => void,
  now: () => number = Date.now,
): void {
  socket.on('call:join', (input: unknown, ack?: unknown) => {
    enqueue(() => {
      const data = asObject(input);
      const roomId = text(data.roomId);
      if (!roomId || !socket.rooms.has(roomId)) {
        fail(socket, 'NOT_IN_ROOM', 'Debes ingresar a la sala antes de unirte a la llamada', roomId, ack);
        return;
      }

      const call = calls.get(roomId) ?? new Map<string, CallEntry>();
      const isFirstParticipant = call.size === 0;
      calls.set(roomId, call);

      // Otra pestaña o dispositivo del mismo usuario: la conexión nueva toma su lugar.
      const previous = call.get(user.uid);
      if (previous && previous.socketId !== socket.id) {
        updatePresentation(
          io,
          roomId,
          clearPresentation(roomId, presentations.get(roomId), user.uid, previous.socketId, 'replaced'),
          previous.socketId,
        );
        io.to(previous.socketId).emit('call:replaced', { roomId });
        io.to(roomId).except([previous.socketId, socket.id]).emit('call:peer-left', { roomId, uid: user.uid });
      }

      const mediaState = initialMediaState(data.audio, data.video);
      const entry: CallEntry = {
        uid: user.uid,
        nombre: user.nombre,
        username: user.username,
        avatar: user.avatar,
        ...mediaState,
        socketId: socket.id,
      };
      call.set(user.uid, entry);

      if (isFirstParticipant) {
        callStartedAt.set(roomId, Date.now());
        void persistAndEmitSystemMessage(io, roomId, 'Llamada iniciada');
      }

      const peers = snapshotMediaPeers(call.values(), user.uid, toPeer);
      socket.to(roomId).except(previous?.socketId ?? []).emit('call:peer-joined', { roomId, ...toPeer(entry) });
      succeed(ack, { roomId, peers, presenting: getPresenter(presentations.get(roomId)) });
    });
  });

  socket.on('call:leave', (input: unknown, ack?: unknown) => {
    enqueue(() => {
      const roomId = text(asObject(input).roomId);
      removeFromCall(io, roomId, user.uid, socket.id);
      succeed(ack, { roomId });
    });
  });

  socket.on('screen:start', (input: unknown, ack?: unknown) => {
    enqueue(() => {
      const rateLimit = consumeSocketRateLimit(socket.id, now());
      const errorRoomId = text(asObject(input).roomId);
      if (!rateLimit.allowed) {
        fail(socket, 'RATE_LIMITED', 'Demasiadas acciones de llamada', errorRoomId, ack);
        return;
      }

      const parsed = parseScreenPayload(input);
      if (!parsed.ok) {
        fail(socket, 'INVALID_PAYLOAD', 'El payload debe incluir un roomId string no vacío', parsed.roomId, ack);
        return;
      }

      const { roomId } = parsed;
      if (!socket.rooms.has(roomId)) {
        fail(socket, 'NOT_IN_ROOM', 'Debes ingresar a la sala antes de compartir pantalla', roomId, ack);
        return;
      }
      if (calls.get(roomId)?.get(user.uid)?.socketId !== socket.id) {
        fail(socket, 'NOT_IN_CALL', 'No estás en la llamada de esta sala', roomId, ack);
        return;
      }

      const presentation = {
        uid: user.uid,
        nombre: user.nombre,
        socketId: socket.id,
      };
      const result = startPresentation(presentations.get(roomId), presentation);
      if (result.status === 'busy') {
        fail(socket, 'SCREEN_BUSY', 'Otro participante ya está compartiendo pantalla', roomId, ack);
        return;
      }

      presentations.set(roomId, result.state);
      if (result.status === 'started') {
        socket.to(roomId).emit('screen:started', {
          roomId,
          uid: user.uid,
          nombre: user.nombre,
        });
      }
      succeed(ack, { roomId });
    });
  });

  socket.on('screen:stop', (input: unknown, ack?: unknown) => {
    enqueue(() => {
      const rateLimit = consumeSocketRateLimit(socket.id, now());
      const errorRoomId = text(asObject(input).roomId);
      if (!rateLimit.allowed) {
        fail(socket, 'RATE_LIMITED', 'Demasiadas acciones de llamada', errorRoomId, ack);
        return;
      }

      const parsed = parseScreenPayload(input);
      if (!parsed.ok) {
        fail(socket, 'INVALID_PAYLOAD', 'El payload debe incluir un roomId string no vacío', parsed.roomId, ack);
        return;
      }

      const { roomId } = parsed;
      if (!socket.rooms.has(roomId)) {
        fail(socket, 'NOT_IN_ROOM', 'Debes ingresar a la sala antes de detener la pantalla compartida', roomId, ack);
        return;
      }
      if (calls.get(roomId)?.get(user.uid)?.socketId !== socket.id) {
        fail(socket, 'NOT_IN_CALL', 'No estás en la llamada de esta sala', roomId, ack);
        return;
      }

      const transition = stopPresentation(roomId, presentations.get(roomId), user.uid, socket.id);
      updatePresentation(io, roomId, transition, socket.id);
      succeed(ack, { roomId });
    });
  });

  socket.on('media:state', (input: unknown, ack?: unknown) => {
    enqueue(() => {
      const rateLimit = consumeSocketRateLimit(socket.id, now());
      const errorRoomId = text(asObject(input).roomId);
      if (!rateLimit.allowed) {
        fail(socket, 'RATE_LIMITED', 'Demasiadas actualizaciones de estado de medios', errorRoomId, ack);
        return;
      }

      const parsed = parseMediaStatePayload(input);
      if (!parsed.ok) {
        fail(socket, 'INVALID_PAYLOAD', 'El payload debe incluir roomId y al menos un campo audio/video booleano', parsed.roomId, ack);
        return;
      }

      const roomId = parsed.roomId;
      const entry = calls.get(roomId)?.get(user.uid);
      if (!entry || entry.socketId !== socket.id) {
        fail(socket, 'NOT_IN_CALL', 'No estás en la llamada de esta sala', roomId, ack);
        return;
      }

      const update = applyMediaPatch(entry, parsed.patch);
      entry.audio = update.state.audio;
      entry.video = update.state.video;
      const state = { roomId, uid: user.uid, audio: entry.audio, video: entry.video };
      if (update.changed) socket.to(roomId).emit('media:state-changed', state);
      succeed(ack, state);
    });
  });

  socket.on('media:force-off', (input: unknown, ack?: unknown) => {
    enqueue(async () => {
      const rateLimit = consumeSocketRateLimit(socket.id, now());
      const errorRoomId = text(asObject(input).roomId);
      if (!rateLimit.allowed) {
        fail(socket, 'RATE_LIMITED', 'Demasiadas acciones de llamada', errorRoomId, ack);
        return;
      }

      const parsed = parseForceOffPayload(input);
      if (!parsed.ok) {
        fail(
          socket,
          'INVALID_PAYLOAD',
          'El payload debe incluir roomId, targetUid y medios válidos',
          parsed.roomId,
          ack,
        );
        return;
      }

      const { roomId, targetUid, medios } = parsed.payload;
      if (!socket.rooms.has(roomId)) {
        fail(socket, 'NOT_IN_ROOM', 'Debes ingresar a la sala antes de moderar medios', roomId, ack);
        return;
      }

      const requester = calls.get(roomId)?.get(user.uid);
      if (!requester || requester.socketId !== socket.id) {
        fail(socket, 'NOT_IN_CALL', 'No estás en la llamada de esta sala', roomId, ack);
        return;
      }

      let roomSnapshot;
      try {
        roomSnapshot = await db.collection('rooms').doc(roomId).get();
      } catch (error) {
        logSafeError('Error al verificar anfitrión para moderación de medios', error);
        fail(socket, 'ROOM_LOOKUP_FAILED', 'No se pudo verificar el anfitrión de la sala', roomId, ack);
        return;
      }

      if (!roomSnapshot.exists) {
        fail(socket, 'ROOM_NOT_FOUND', 'Sala no encontrada', roomId, ack);
        return;
      }

      const call = calls.get(roomId);
      const activeRequester = call?.get(user.uid);
      if (!activeRequester || activeRequester.socketId !== socket.id) {
        fail(socket, 'NOT_IN_CALL', 'No estás en la llamada de esta sala', roomId, ack);
        return;
      }

      const target = call?.get(targetUid);
      const authorizationError = decideForceOffAuthorization({
        requesterUid: user.uid,
        hostUid: roomSnapshot.get('anfitriónId'),
        targetUid,
        requesterInRoom: true,
        requesterIsActiveCallConnection: true,
        targetIsInCall: target !== undefined,
      });
      if (authorizationError) {
        const messages = {
          FORBIDDEN: 'Solo el anfitrión puede apagar los medios de otro participante',
          INVALID_PAYLOAD: 'El anfitrión no puede apagar sus propios medios con esta operación',
          PEER_NOT_AVAILABLE: 'El participante ya no está en la llamada',
          NOT_IN_ROOM: 'Debes ingresar a la sala antes de moderar medios',
          NOT_IN_CALL: 'No estás en la llamada de esta sala',
        } satisfies Record<string, string>;
        fail(socket, authorizationError, messages[authorizationError], roomId, ack);
        return;
      }

      if (!target) {
        fail(socket, 'PEER_NOT_AVAILABLE', 'El participante ya no está en la llamada', roomId, ack);
        return;
      }

      const update = applyMediaPatch(target, forceOffPatch(medios));
      target.audio = update.state.audio;
      target.video = update.state.video;

      if (update.changed) {
        io.to(roomId).emit('media:state-changed', {
          roomId,
          uid: targetUid,
          audio: target.audio,
          video: target.video,
        });
        io.to(target.socketId).emit('media:forced-off', {
          roomId,
          byUid: user.uid,
          medios,
        });
      }

      succeed(ack, {
        roomId,
        targetUid,
        audio: target.audio,
        video: target.video,
      });
    });
  });

  for (const [event, field] of Object.entries(SIGNALS)) {
    socket.on(event, (input: unknown, ack?: unknown) => {
      enqueue(() => {
        const data = asObject(input);
        const roomId = text(data.roomId);
        const targetUid = text(data.targetUid);
        if (!targetUid || targetUid === user.uid || data[field] === undefined) {
          fail(socket, 'INVALID_SIGNAL', `Se requieren roomId, targetUid y ${field}`, roomId, ack);
          return;
        }

        const call = calls.get(roomId);
        const sender = call?.get(user.uid);
        const target = call?.get(targetUid);
        if (!socket.rooms.has(roomId) || sender?.socketId !== socket.id) {
          fail(socket, 'NOT_IN_CALL', 'No estás en la llamada de esta sala', roomId, ack);
          return;
        }
        if (!target) {
          fail(socket, 'PEER_NOT_AVAILABLE', 'El participante ya no está en la llamada', roomId, ack);
          return;
        }

        io.to(target.socketId).emit(event, {
          roomId,
          fromUid: user.uid,
          fromName: user.nombre,
          [field]: data[field],
        });
        succeed(ack, { roomId, targetUid });
      });
    });
  }
}
