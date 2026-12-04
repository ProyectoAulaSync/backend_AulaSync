export interface Room {
  id: string;
  nombre: string;
  anfitriónId: string;
  silenciados?: string[];
  createdAt: unknown;
  updatedAt: unknown;
}

export interface RoomMember {
  roomId: string;
  uid: string;
  joinedAt: unknown;
  silenciado?: boolean;
}

export interface RoomMemberProfile {
  uid: string;
  nombre: string;
  username: string;
  avatar: string | null;
  esAnfitrion: boolean;
  esSilenciado: boolean;
}

export interface Message {
  id: string;
  roomId: string;
  autorId: string;
  autorNombre: string;
  texto: string;
  createdAt: string;
  tipo?: 'user' | 'system';
}
