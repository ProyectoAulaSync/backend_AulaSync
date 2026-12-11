import type { MediaPatch } from './callState';

export type ForceOffMedia = 'audio' | 'video' | 'ambos';

export type ForceOffPayload = {
  roomId: string;
  targetUid: string;
  medios: ForceOffMedia;
};

export type ForceOffPayloadResult =
  | { ok: true; payload: ForceOffPayload }
  | { ok: false; roomId: string };

export type ForceOffAuthorizationCode =
  | 'NOT_IN_ROOM'
  | 'NOT_IN_CALL'
  | 'FORBIDDEN'
  | 'INVALID_PAYLOAD'
  | 'PEER_NOT_AVAILABLE';

export type ForceOffAuthorizationInput = {
  requesterUid: string;
  hostUid: unknown;
  targetUid: string;
  requesterInRoom: boolean;
  requesterIsActiveCallConnection: boolean;
  targetIsInCall: boolean;
};

export function parseForceOffPayload(input: unknown): ForceOffPayloadResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, roomId: '' };
  }

  const data = input as Record<string, unknown>;
  const roomId = typeof data.roomId === 'string' ? data.roomId.trim() : '';
  const targetUid = typeof data.targetUid === 'string' ? data.targetUid.trim() : '';
  const medios = data.medios;

  if (
    !roomId ||
    !targetUid ||
    (medios !== 'audio' && medios !== 'video' && medios !== 'ambos')
  ) {
    return { ok: false, roomId };
  }

  return {
    ok: true,
    payload: { roomId, targetUid, medios },
  };
}

export function isRoomHost(hostUid: unknown, requesterUid: string): boolean {
  return typeof hostUid === 'string' && hostUid === requesterUid;
}

export function decideForceOffAuthorization(
  input: ForceOffAuthorizationInput,
): ForceOffAuthorizationCode | null {
  if (!input.requesterInRoom) return 'NOT_IN_ROOM';
  if (!input.requesterIsActiveCallConnection) return 'NOT_IN_CALL';
  if (!isRoomHost(input.hostUid, input.requesterUid)) return 'FORBIDDEN';
  if (input.targetUid === input.hostUid) return 'INVALID_PAYLOAD';
  if (!input.targetIsInCall) return 'PEER_NOT_AVAILABLE';
  return null;
}

export function forceOffPatch(medios: ForceOffMedia): MediaPatch {
  switch (medios) {
    case 'audio':
      return { audio: false };
    case 'video':
      return { video: false };
    case 'ambos':
      return { audio: false, video: false };
  }
}
