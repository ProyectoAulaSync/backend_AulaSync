import type { RoomCreateInput, RoomUpdateInput } from '../schemas/room.schema';
import type { Room } from '../types/room';
import * as roomRepo from '../repositories/room.repository';
import { profileNotFound } from '../errors/userErrors';
import { AppError } from '../errors/AppError';

export async function createRoomService(nombre: string, anfitriónId: string) {
  const profile = await roomRepo.findProfileByUid(anfitriónId);
  if (!profile) throw profileNotFound();
  return roomRepo.createRoom(nombre, anfitriónId);
}

export async function listMyRoomsService(uid: string) {
  return roomRepo.listRoomsByHost(uid);
}

export async function updateRoomService(roomId: string, data: RoomUpdateInput, uid: string) {
  return roomRepo.updateRoom(roomId, data.nombre, uid);
}

export async function assertRoomHostService(roomId: string, uid: string): Promise<void> {
  const room = await roomRepo.findRoomById(roomId);
  if (!room) throw new AppError('Sala no encontrada', 404, { code: 'ROOM_NOT_FOUND' });
  if (room.anfitriónId !== uid) {
    throw new AppError('Solo el anfitrión puede editar la sala', 403, { code: 'FORBIDDEN' });
  }
}

export async function assertRoomAccessService(roomId: string, uid: string): Promise<Room> {
  return roomRepo.assertRoomMemberOrHost(roomId, uid);
}

export async function deleteRoomService(roomId: string, uid: string) {
  return roomRepo.deleteRoom(roomId, uid);
}

export async function joinRoomService(roomId: string, uid: string) {
  return roomRepo.addMember(roomId, uid);
}

export async function listRoomMembersService(roomId: string) {
  return roomRepo.listMembers(roomId);
}

export async function findRoomById(roomId: string): Promise<Room | null> {
  return roomRepo.findRoomById(roomId);
}

export async function removeMemberService(roomId: string, memberUid: string, requesterUid: string): Promise<void> {
  return roomRepo.removeMember(roomId, memberUid, requesterUid);
}

export async function toggleMuteService(
  roomId: string,
  targetUid: string,
  muted: boolean,
  requesterUid: string,
) {
  return roomRepo.setMemberMuted(roomId, targetUid, muted, requesterUid);
}

