import express from 'express';
import { createServer } from 'node:http';
import { Server, type Socket } from 'socket.io';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import cors from 'cors';
import { auth, db } from './config/firebase';
import { deleteCall, registerCallHandlers, removeFromCall, removeSocketFromAllCalls } from './call';
import { isRoomHost } from './mediaModeration';
import { logSafeError } from './safeLog';

const app = express();
app.use(cors());
app.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'realtime' });
});

const httpServer = createServer(app);
const io = new Server(httpServer, {
  cors: { origin: '*', methods: ['GET', 'POST'] },
});

type Participant = { uid: string; nombre: string; username: string | null; avatar: string | null; device: string | null };
type AuthUser = Participant & { email: string | null; name: string };
type MessageTipo = 'user' | 'system';
type RealtimeMessage = {
  id: string;
  roomId: string;
  autorId: string;
  autorNombre: string;
  texto: string;
  createdAt: string;
  tipo?: MessageTipo;
};
type AckPayload = {
  ok: boolean;
  code?: string;
  message?: string;
  error?: string;
  roomId?: string;
  participants?: Participant[];
  members?: Participant[];
  silenciados?: string[];
  targetUid?: string;
  muted?: boolean;
  id?: string;
  messages?: RealtimeMessage[];
};
type Ack = (payload: AckPayload) => void;

const userBySocket = new Map<string, AuthUser>();
const socketsByRoom = new Map<string, Map<string, Set<string>>>();

async function verifyToken(token: string, device: unknown): Promise<AuthUser> {
  const decoded = await auth.verifyIdToken(token);
  const record = await auth.getUser(decoded.uid).catch(() => null);
  const profileSnapshot = await db.collection('users').doc(decoded.uid).get();
  const profile = profileSnapshot.data();
  const nombre =
    [profile?.nombres, profile?.apellidos]
      .filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
      .join(' ') ||
    record?.displayName ||
    decoded.email ||
    'Usuario';
  const username = typeof profile?.username === 'string' ? profile.username : null;

  const avatar = typeof profile?.avatar === 'string' ? profile.avatar : null;

  return {
    uid: decoded.uid,
    email: decoded.email ?? null,
    nombre,
    username,
    avatar,
    device: typeof device === 'string' ? device : null,
    name: nombre,
  };
}

function getRoomId(input: unknown): string {
  if (typeof input === 'string') return input.trim();
  if (input && typeof input === 'object' && 'roomId' in input) {
    const roomId = input.roomId;
    return typeof roomId === 'string' ? roomId.trim() : '';
  }
  return '';
}

function getTargetUid(input: unknown): string {
  if (!input || typeof input !== 'object') return '';
  const targetUid = 'targetUid' in input ? input.targetUid : 'memberUid' in input ? input.memberUid : '';
  return typeof targetUid === 'string' ? targetUid.trim() : '';
}

function getMuted(input: unknown): boolean | null {
  if (!input || typeof input !== 'object' || !('muted' in input)) return null;
  return typeof input.muted === 'boolean' ? input.muted : null;
}

function getText(input: unknown): string {
  if (input && typeof input === 'object' && 'texto' in input) {
    const texto = input.texto;
    return typeof texto === 'string' ? texto.trim() : '';
  }
  return '';
}

function emitRoomError(
  socket: Socket,
  code: string,
  message: string,
  roomId?: string,
  ack?: Ack,
): void {
  const payload = { code, message, ...(roomId ? { roomId } : {}) };
  socket.emit('room:error', payload);
  ack?.({ ok: false, ...payload });
}

function emitChatError(socket: Socket, code: string, message: string, roomId: string, ack?: Ack): void {
  const payload = { code, message, roomId };
  socket.emit('chat:error', payload);
  ack?.({ ok: false, ...payload, error: code });
}

function addSocketToRoom(roomId: string, user: AuthUser, socketId: string): boolean {
  let roomUsers = socketsByRoom.get(roomId);
  if (!roomUsers) {
    roomUsers = new Map();
    socketsByRoom.set(roomId, roomUsers);
  }

  let userSockets = roomUsers.get(user.uid);
  const isNewParticipant = !userSockets || userSockets.size === 0;
  if (!userSockets) {
    userSockets = new Set();
    roomUsers.set(user.uid, userSockets);
  }
  userSockets.add(socketId);
  return isNewParticipant;
}

function removeSocketFromRoom(roomId: string, uid: string, socketId: string): boolean {
  const roomUsers = socketsByRoom.get(roomId);
  const userSockets = roomUsers?.get(uid);
  if (!roomUsers || !userSockets) return false;

  userSockets.delete(socketId);
  if (userSockets.size > 0) return false;

  roomUsers.delete(uid);
  if (roomUsers.size === 0) socketsByRoom.delete(roomId);
  return true;
}

function participantsInRoom(roomId: string): Participant[] {
  const roomUsers = socketsByRoom.get(roomId);
  if (!roomUsers) return [];

  const participants: Participant[] = [];
  for (const socketIds of roomUsers.values()) {
    const socketId = socketIds.values().next().value;
    const user = socketId ? userBySocket.get(socketId) : undefined;
    if (user) {
      participants.push({
        uid: user.uid,
        nombre: user.nombre,
        username: user.username,
        avatar: user.avatar,
        device: user.device,
      });
    }
  }
  return participants;
}

function roomsForSocket(socketId: string): string[] {
  const rooms: string[] = [];
  for (const [roomId, roomUsers] of socketsByRoom) {
    for (const socketIds of roomUsers.values()) {
      if (socketIds.has(socketId)) {
        rooms.push(roomId);
        break;
      }
    }
  }
  return rooms;
}

async function joinRoom(socket: Socket, input: unknown, ack?: Ack): Promise<void> {
  const roomId = getRoomId(input);
  if (!roomId) {
    emitRoomError(socket, 'ROOM_ID_REQUIRED', 'El ID de la sala es obligatorio', undefined, ack);
    return;
  }

  try {
    const roomSnapshot = await db.collection('rooms').doc(roomId).get();
    if (!roomSnapshot.exists) {
      emitRoomError(socket, 'ROOM_NOT_FOUND', 'Sala no encontrada', roomId, ack);
      return;
    }

    const user = socket.data.user as AuthUser;
    const hostId = roomSnapshot.get('anfitriónId');
    const memberSnapshot = await db.collection('rooms').doc(roomId).collection('members').doc(user.uid).get();
    if (user.uid !== hostId && !memberSnapshot.exists) {
      emitRoomError(socket, 'FORBIDDEN', 'No perteneces a esta sala o fuiste expulsado.', roomId, ack);
      return;
    }

    const storedSilenciados = roomSnapshot.get('silenciados');
    const silenciados = Array.isArray(storedSilenciados)
      ? storedSilenciados.filter((uid): uid is string => typeof uid === 'string')
      : [];
    // La conexión pudo cerrarse mientras se consultaba Firestore: no dejar un participante fantasma.
    if (!socket.connected) return;
    await socket.join(roomId);
    const isNewParticipant = addSocketToRoom(roomId, user, socket.id);
    const participants = participantsInRoom(roomId);
    socket.emit('room:joined', { roomId, participants, silenciados });

    if (isNewParticipant) {
      socket.to(roomId).emit('room:user-joined', {
        roomId,
        uid: user.uid,
        nombre: user.nombre,
        username: user.username,
        avatar: user.avatar,
        device: user.device,
      });
      socket.to(roomId).emit('user-joined', {
        roomId,
        uid: user.uid,
        name: user.name,
        members: participants,
      });
    }
    ack?.({
      ok: true,
      roomId,
      participants,
      members: participants,
      silenciados,
    });
  } catch (error) {
    logSafeError('Error al ingresar a la sala', error);
    emitRoomError(socket, 'ROOM_JOIN_FAILED', 'No se pudo ingresar a la sala', roomId, ack);
  }
}

async function leaveRoom(socket: Socket, input: unknown, ack?: Ack): Promise<void> {
  const roomId = getRoomId(input);
  if (!roomId) {
    emitRoomError(socket, 'ROOM_ID_REQUIRED', 'El ID de la sala es obligatorio', undefined, ack);
    return;
  }

  if (!socket.rooms.has(roomId)) {
    ack?.({ ok: true, roomId });
    return;
  }

  const user = socket.data.user as AuthUser;
  removeFromCall(io, roomId, user.uid, socket.id, 'left');
  try {
    await socket.leave(roomId);
  } catch {
    emitRoomError(socket, 'ROOM_LEAVE_FAILED', 'No se pudo salir de la sala', roomId, ack);
    return;
  }
  const wasLastSocket = removeSocketFromRoom(roomId, user.uid, socket.id);
  if (wasLastSocket) {
    io.to(roomId).emit('room:user-left', {
      roomId,
      uid: user.uid,
      nombre: user.nombre,
      username: user.username,
      device: user.device,
    });
    io.to(roomId).emit('user-left', { roomId, uid: user.uid, name: user.name });
  }
  ack?.({ ok: true, roomId });
}

async function kickMember(socket: Socket, input: unknown, ack?: Ack): Promise<void> {
  const roomId = getRoomId(input);
  const targetUid = getTargetUid(input);
  if (!roomId) {
    emitRoomError(socket, 'ROOM_ID_REQUIRED', 'El ID de la sala es obligatorio', undefined, ack);
    return;
  }
  if (!targetUid) {
    emitRoomError(socket, 'TARGET_UID_REQUIRED', 'El UID del participante es obligatorio', roomId, ack);
    return;
  }

  try {
    const roomRef = db.collection('rooms').doc(roomId);
    const roomSnapshot = await roomRef.get();
    if (!roomSnapshot.exists) {
      emitRoomError(socket, 'ROOM_NOT_FOUND', 'Sala no encontrada', roomId, ack);
      return;
    }

    const user = socket.data.user as AuthUser;
    if (!isRoomHost(roomSnapshot.get('anfitriónId'), user.uid)) {
      emitRoomError(socket, 'FORBIDDEN', 'Solo el anfitrión puede sacar participantes', roomId, ack);
      return;
    }
    if (targetUid === user.uid) {
      emitRoomError(socket, 'CANNOT_KICK_HOST', 'No puedes sacar al anfitrión de la sala', roomId, ack);
      return;
    }

    const memberRef = roomRef.collection('members').doc(targetUid);
    const memberSnapshot = await memberRef.get();
    if (!memberSnapshot.exists) {
      emitRoomError(socket, 'MEMBER_NOT_FOUND', 'Miembro no encontrado', roomId, ack);
      return;
    }

    const targetSocketIds = [...(socketsByRoom.get(roomId)?.get(targetUid) ?? [])];
    const targetUser = targetSocketIds
      .map((socketId) => userBySocket.get(socketId))
      .find((candidate): candidate is AuthUser => candidate !== undefined);
    const targetProfileSnapshot = targetUser ? null : await db.collection('users').doc(targetUid).get();
    const targetProfile = targetProfileSnapshot?.data();
    const nombre =
      targetUser?.nombre
      || [targetProfile?.nombres, targetProfile?.apellidos]
        .filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
        .join(' ')
      || (typeof targetProfile?.username === 'string' ? targetProfile.username : '')
      || 'Usuario';
    const username =
      targetUser?.username
      ?? (typeof targetProfile?.username === 'string' ? targetProfile.username : null);
    const device = targetUser?.device ?? null;

    const batch = db.batch();
    batch.delete(memberRef);
    batch.update(roomRef, { silenciados: FieldValue.arrayRemove(targetUid) });
    await batch.commit();

    const kickedPayload = { roomId, message: 'Has sido expulsado de la sala por el anfitrión.' };
    for (const targetSocketId of targetSocketIds) {
      const targetSocket = io.sockets.sockets.get(targetSocketId);
      if (targetSocket) {
        targetSocket.emit('room:kicked', kickedPayload);
        removeFromCall(io, roomId, targetUid, targetSocketId, 'kicked');
        await targetSocket.leave(roomId);
      }
      removeSocketFromRoom(roomId, targetUid, targetSocketId);
    }

    io.to(roomId).emit('room:user-left', { roomId, uid: targetUid, nombre, username, device });
    io.to(roomId).emit('user-left', { roomId, uid: targetUid, name: nombre });
    ack?.({ ok: true, roomId, targetUid });
  } catch (error) {
    logSafeError('Error al expulsar participante de la sala', error);
    emitRoomError(socket, 'KICK_FAILED', 'No se pudo sacar al participante de la sala', roomId, ack);
  }
}

async function muteMember(socket: Socket, input: unknown, ack?: Ack): Promise<void> {
  const roomId = getRoomId(input);
  const targetUid = getTargetUid(input);
  const muted = getMuted(input);
  if (!roomId) {
    emitRoomError(socket, 'ROOM_ID_REQUIRED', 'El ID de la sala es obligatorio', undefined, ack);
    return;
  }
  if (!targetUid) {
    emitRoomError(socket, 'TARGET_UID_REQUIRED', 'El UID del participante es obligatorio', roomId, ack);
    return;
  }
  if (muted === null) {
    emitRoomError(socket, 'INVALID_MUTED_VALUE', 'El campo muted debe ser booleano', roomId, ack);
    return;
  }

  try {
    const roomRef = db.collection('rooms').doc(roomId);
    const roomSnapshot = await roomRef.get();
    if (!roomSnapshot.exists) {
      emitRoomError(socket, 'ROOM_NOT_FOUND', 'Sala no encontrada', roomId, ack);
      return;
    }

    const user = socket.data.user as AuthUser;
    if (!isRoomHost(roomSnapshot.get('anfitriónId'), user.uid)) {
      emitRoomError(socket, 'FORBIDDEN', 'Solo el anfitrión puede silenciar participantes', roomId, ack);
      return;
    }
    if (targetUid === user.uid) {
      emitRoomError(socket, 'CANNOT_MUTE_HOST', 'No puedes silenciar al anfitrión de la sala', roomId, ack);
      return;
    }

    const memberRef = roomRef.collection('members').doc(targetUid);
    const memberSnapshot = await memberRef.get();
    if (!memberSnapshot.exists) {
      emitRoomError(socket, 'MEMBER_NOT_FOUND', 'Miembro no encontrado', roomId, ack);
      return;
    }

    const batch = db.batch();
    batch.update(roomRef, {
      silenciados: muted ? FieldValue.arrayUnion(targetUid) : FieldValue.arrayRemove(targetUid),
    });
    batch.update(memberRef, { silenciado: muted });
    await batch.commit();

    io.to(roomId).emit('room:member-muted', { roomId, targetUid, muted });
    ack?.({ ok: true, roomId, targetUid, muted });
  } catch (error) {
    logSafeError('Error al cambiar el silencio del participante', error);
    emitRoomError(socket, 'MUTE_FAILED', 'No se pudo cambiar el silencio del participante', roomId, ack);
  }
}

async function sendMessage(socket: Socket, input: unknown, ack?: Ack): Promise<void> {
  const roomId = getRoomId(input);
  if (!roomId) {
    emitChatError(socket, 'ROOM_ID_REQUIRED', 'El ID de la sala es obligatorio', roomId, ack);
    return;
  }
  const texto = getText(input);
  if (!texto) {
    emitChatError(socket, 'EMPTY_MESSAGE', 'El mensaje no puede estar vacío', roomId, ack);
    return;
  }

  try {
    const roomRef = db.collection('rooms').doc(roomId);
    const roomSnapshot = await roomRef.get();
    if (!roomSnapshot.exists) {
      emitChatError(socket, 'ROOM_NOT_FOUND', 'Sala no encontrada', roomId, ack);
      return;
    }

    const user = socket.data.user as AuthUser;
    if (user.uid !== roomSnapshot.get('anfitriónId')) {
      const memberSnapshot = await roomRef.collection('members').doc(user.uid).get();
      if (!memberSnapshot.exists) {
        emitChatError(socket, 'NOT_IN_ROOM', 'No perteneces a esta sala.', roomId, ack);
        return;
      }

      const silenciados = roomSnapshot.get('silenciados');
      if (Array.isArray(silenciados) && silenciados.includes(user.uid)) {
        emitChatError(
          socket,
          'USER_MUTED',
          'Has sido silenciado, no puedes enviar mensajes.',
          roomId,
          ack,
        );
        return;
      }
    }

    if (!socket.rooms.has(roomId)) {
      emitChatError(socket, 'NOT_IN_ROOM', 'Debes ingresar a la sala antes de enviar mensajes', roomId, ack);
      return;
    }

    const messageRef = roomRef.collection('messages').doc();
    const createdAt = FieldValue.serverTimestamp();
    const batch = db.batch();
    batch.set(messageRef, {
      id: messageRef.id,
      roomId,
      autorId: user.uid,
      autorNombre: user.nombre,
      texto,
      tipo: 'user',
      createdAt,
    });
    batch.update(roomRef, { updatedAt: createdAt });
    await batch.commit();

    const messageSnapshot = await messageRef.get();
    const timestamp = messageSnapshot.get('createdAt');
    if (!(timestamp instanceof Timestamp)) throw new Error('Firestore no devolvió el timestamp del mensaje');

    const message: RealtimeMessage = {
      id: messageRef.id,
      roomId,
      autorId: user.uid,
      autorNombre: user.nombre,
      texto,
      tipo: 'user',
      createdAt: timestamp.toDate().toISOString(),
    };
    io.to(roomId).emit('chat:message', message);
    io.to(roomId).emit('chat-message', message);
    ack?.({ ok: true, id: message.id });
  } catch (error) {
    logSafeError('Error al enviar el mensaje', error);
    emitChatError(socket, 'MESSAGE_SEND_FAILED', 'No se pudo enviar el mensaje', roomId, ack);
  }
}

async function deleteRoom(socket: Socket, input: unknown, ack?: Ack): Promise<void> {
  const roomId = getRoomId(input);
  if (!roomId) {
    emitRoomError(socket, 'ROOM_ID_REQUIRED', 'El ID de la sala es obligatorio', undefined, ack);
    return;
  }

  try {
    const roomRef = db.collection('rooms').doc(roomId);
    const roomSnapshot = await roomRef.get();
    if (!roomSnapshot.exists) {
      emitRoomError(socket, 'ROOM_NOT_FOUND', 'Sala no encontrada', roomId, ack);
      return;
    }

    const user = socket.data.user as AuthUser;
    if (roomSnapshot.get('anfitriónId') !== user.uid) {
      emitRoomError(socket, 'FORBIDDEN', 'Solo el anfitrión puede eliminar la sala', roomId, ack);
      return;
    }

    for (const collectionName of ['members', 'messages'] as const) {
      const collectionRef = roomRef.collection(collectionName);
      while (true) {
        const snapshot = await collectionRef.limit(500).get();
        if (snapshot.empty) break;
        const batch = db.batch();
        snapshot.docs.forEach((document) => batch.delete(document.ref));
        await batch.commit();
      }
    }
    await roomRef.delete();

    io.to(roomId).emit('room:deleted', { roomId, message: 'La sala fue eliminada por el anfitrión' });
    io.in(roomId).socketsLeave(roomId);
    socketsByRoom.delete(roomId);
    deleteCall(roomId);
    ack?.({ ok: true, roomId });
  } catch (error) {
    logSafeError('Error al eliminar la sala', error);
    emitRoomError(socket, 'ROOM_DELETE_FAILED', 'No se pudo eliminar la sala', roomId, ack);
  }
}

/* -------- Middleware de autenticación en el handshake -------- */
io.use(async (socket, next) => {
  const token = socket.handshake.auth?.token as string | undefined;
  if (!token) {
    next(new Error('No se proporcionó token de Firebase'));
    return;
  }
  try {
    socket.data.user = await verifyToken(token, socket.handshake.auth?.device);
    next();
  } catch {
    next(new Error('Token de Firebase inválido o expirado'));
  }
});

io.on('connection', (socket: Socket) => {
  const user = socket.data.user as AuthUser;
  userBySocket.set(socket.id, user);

  // Entradas, salidas y señalización de una misma conexión se procesan en el orden en que llegan.
  let queue: Promise<unknown> = Promise.resolve();
  const enqueue = (task: () => unknown): void => {
    queue = queue.then(task).catch((error) => logSafeError('Error al procesar un evento', error));
  };

  socket.on('room:join', (input: unknown, ack?: Ack) => {
    enqueue(() => joinRoom(socket, input, ack));
  });
  socket.on('join-room', (input: unknown, ack?: Ack) => {
    enqueue(() => joinRoom(socket, input, ack));
  });

  socket.on('room:leave', (input: unknown, ack?: Ack) => {
    enqueue(() => leaveRoom(socket, input, ack));
  });
  socket.on('leave-room', (input: unknown, ack?: Ack) => {
    enqueue(() => leaveRoom(socket, input, ack));
  });

  socket.on('room:kick', (input: unknown, ack?: Ack) => {
    void kickMember(socket, input, ack);
  });

  socket.on('room:mute', (input: unknown, ack?: Ack) => {
    void muteMember(socket, input, ack);
  });

  socket.on('chat:send', (input: unknown, ack?: Ack) => {
    void sendMessage(socket, input, ack);
  });
  socket.on('chat-message', (input: unknown, ack?: Ack) => {
    void sendMessage(socket, input, ack);
  });

  socket.on('room:delete', (input: unknown, ack?: Ack) => {
    void deleteRoom(socket, input, ack);
  });

  socket.on('chat-history', async (input: unknown, ack?: Ack) => {
    const roomId = getRoomId(input);
    if (!roomId) {
      ack?.({ ok: false, code: 'ROOM_ID_REQUIRED', error: 'El ID de la sala es obligatorio' });
      return;
    }
    if (!socket.rooms.has(roomId)) {
      ack?.({ ok: false, code: 'NOT_IN_ROOM', error: 'Debes ingresar a la sala para consultar el historial' });
      return;
    }

    try {
      const limitInput = input && typeof input === 'object' && 'limit' in input ? input.limit : undefined;
      const requestedLimit = typeof limitInput === 'number' && Number.isFinite(limitInput) ? Math.trunc(limitInput) : 50;
      const limit = Math.max(1, Math.min(100, requestedLimit));
      const roomRef = db.collection('rooms').doc(roomId);
      const roomSnapshot = await roomRef.get();
      if (!roomSnapshot.exists) {
        ack?.({ ok: false, code: 'ROOM_NOT_FOUND', error: 'Sala no encontrada' });
        return;
      }

      const snapshot = await roomRef.collection('messages').orderBy('createdAt', 'desc').limit(limit).get();
      const messages = snapshot.docs
        .map((document): RealtimeMessage => {
          const data = document.data();
          const timestamp = data.createdAt;
          if (!(timestamp instanceof Timestamp)) throw new Error('Mensaje con fecha inválida');
          return {
            id: document.id,
            roomId,
            autorId: data.autorId,
            autorNombre: data.autorNombre,
            texto: data.texto,
            createdAt: timestamp.toDate().toISOString(),
            tipo: data.tipo === 'system' ? 'system' : 'user',
          };
        })
        .reverse();
      ack?.({ ok: true, messages });
    } catch (error) {
      logSafeError('Error al cargar el historial', error);
      ack?.({ ok: false, code: 'HISTORY_LOAD_FAILED', error: 'No se pudo cargar el historial' });
    }
  });

  /* -------- Llamada y señalización WebRTC -------- */
  registerCallHandlers(io, socket, user, enqueue);

  socket.on('disconnect', () => {
    enqueue(() => {
      removeSocketFromAllCalls(io, user.uid, socket.id);
      for (const roomId of roomsForSocket(socket.id)) {
        const wasLastSocket = removeSocketFromRoom(roomId, user.uid, socket.id);
        if (wasLastSocket) {
          io.to(roomId).emit('room:user-left', {
            roomId,
            uid: user.uid,
            nombre: user.nombre,
            username: user.username,
            device: user.device,
          });
          io.to(roomId).emit('user-left', { roomId, uid: user.uid, name: user.name });
        }
      }
      userBySocket.delete(socket.id);
    });
  });

  const reconnectRoomId = socket.handshake.auth?.roomId;
  if (typeof reconnectRoomId === 'string' && reconnectRoomId.trim()) {
    enqueue(() => joinRoom(socket, reconnectRoomId));
  }
});

const port = Number(process.env.PORT) || 3002;
httpServer.listen(port, () => {
  console.log(`Realtime service listening on port ${port}`);
});
