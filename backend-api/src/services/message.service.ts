import type { MessageCreateInput } from '../schemas/message.schema';
import * as roomRepo from '../repositories/room.repository';
import * as userRepo from '../repositories/user.repository';
import { AppError } from '../errors/AppError';

export async function sendMessageService(roomId: string, input: MessageCreateInput, autorId: string, autorNombre: string) {
  const room = await roomRepo.assertRoomMemberOrHost(roomId, autorId);
  if (room.silenciados?.includes(autorId)) {
    throw new AppError('Has sido silenciado, no puedes enviar mensajes.', 403, { code: 'USER_MUTED' });
  }
  return roomRepo.saveMessage(roomId, autorId, autorNombre, input.texto);
}

export async function getHistoryService(roomId: string, uid: string, limit: number, before?: string) {
  await roomRepo.assertRoomMemberOrHost(roomId, uid);
  return roomRepo.listMessages(roomId, limit, before);
}

export async function resolveAutorNombre(uid: string): Promise<string> {
  const profile = await userRepo.findByUid(uid);
  return profile ? `${profile.nombres} ${profile.apellidos}` : 'Usuario';
}
