export type StopReason = 'stopped' | 'left' | 'disconnected' | 'kicked' | 'replaced';

export type Presentation = {
  uid: string;
  nombre: string;
  socketId: string;
};

export type PublicPresenter = { uid: string; nombre: string } | null;

export type ScreenStoppedPayload = {
  roomId: string;
  uid: string;
  motivo: StopReason;
};

export type PresentationTransition = {
  state: Presentation | undefined;
  stopped: ScreenStoppedPayload | null;
};

export type StartPresentationResult = {
  status: 'started' | 'already-presenting' | 'busy';
  state: Presentation;
};

export type ScreenPayloadResult =
  | { ok: true; roomId: string }
  | { ok: false; roomId: string };

export function parseScreenPayload(input: unknown): ScreenPayloadResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, roomId: '' };
  }

  const roomId = (input as Record<string, unknown>).roomId;
  if (typeof roomId !== 'string' || !roomId.trim()) {
    return { ok: false, roomId: '' };
  }

  return { ok: true, roomId: roomId.trim() };
}

export function startPresentation(
  current: Presentation | undefined,
  next: Presentation,
): StartPresentationResult {
  if (!current) return { status: 'started', state: next };
  if (current.uid === next.uid) return { status: 'already-presenting', state: next };
  return { status: 'busy', state: current };
}

export function stopPresentation(
  roomId: string,
  current: Presentation | undefined,
  uid: string,
  socketId: string,
): PresentationTransition {
  return clearPresentation(roomId, current, uid, socketId, 'stopped');
}

export function clearPresentation(
  roomId: string,
  current: Presentation | undefined,
  uid: string,
  socketId: string,
  motivo: StopReason,
): PresentationTransition {
  if (!current || current.uid !== uid || current.socketId !== socketId) {
    return { state: current, stopped: null };
  }

  return {
    state: undefined,
    stopped: { roomId, uid, motivo },
  };
}

export function getPresenter(current: Presentation | undefined): PublicPresenter {
  return current ? { uid: current.uid, nombre: current.nombre } : null;
}
