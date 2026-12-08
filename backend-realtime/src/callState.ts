export type MediaState = {
  audio: boolean;
  video: boolean;
};

export type MediaPatch = Readonly<{
  audio?: boolean;
  video?: boolean;
}>;

export type MediaPayloadResult =
  | { ok: true; roomId: string; patch: MediaPatch }
  | { ok: false; roomId: string };

export function parseMediaStatePayload(input: unknown): MediaPayloadResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, roomId: '' };
  }

  const data = input as Record<string, unknown>;
  const roomId = typeof data.roomId === 'string' ? data.roomId.trim() : '';
  if (!roomId) return { ok: false, roomId };

  const hasAudio = Object.prototype.hasOwnProperty.call(data, 'audio');
  const hasVideo = Object.prototype.hasOwnProperty.call(data, 'video');
  const audio = data.audio;
  const video = data.video;
  if (
    (hasAudio && typeof audio !== 'boolean') ||
    (hasVideo && typeof video !== 'boolean') ||
    (!hasAudio && !hasVideo)
  ) {
    return { ok: false, roomId };
  }

  return {
    ok: true,
    roomId,
    patch: {
      ...(typeof audio === 'boolean' ? { audio } : {}),
      ...(typeof video === 'boolean' ? { video } : {}),
    },
  };
}

export function initialMediaState(audio: unknown, video: unknown): MediaState {
  return { audio: audio === true, video: video === true };
}

export function applyMediaPatch(
  current: MediaState,
  patch: MediaPatch,
): { state: MediaState; changed: boolean } {
  const state = {
    audio: patch.audio ?? current.audio,
    video: patch.video ?? current.video,
  };

  return {
    state,
    changed: state.audio !== current.audio || state.video !== current.video,
  };
}

export function snapshotMediaPeers<T extends { uid: string; audio: boolean; video: boolean }, R>(
  peers: Iterable<T>,
  excludedUid: string,
  toSnapshot: (peer: T) => R,
): R[] {
  const snapshots: R[] = [];
  for (const peer of peers) {
    if (peer.uid !== excludedUid) snapshots.push(toSnapshot(peer));
  }
  return snapshots;
}
