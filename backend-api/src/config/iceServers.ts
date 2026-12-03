export interface IceServer {
  urls: string[];
  username?: string;
  credential?: string;
}

const DEFAULT_STUN = 'stun:stun.l.google.com:19302';

function list(value: string | undefined): string[] {
  return (value ?? '').split(',').map((url) => url.trim()).filter(Boolean);
}

/** Servidores STUN/TURN definidos en variables de entorno. */
export function getIceServers(): IceServer[] {
  const stun = list(process.env.STUN_URLS);
  const servers: IceServer[] = [{ urls: stun.length ? stun : [DEFAULT_STUN] }];

  const turn = list(process.env.TURN_URLS);
  const username = process.env.TURN_USERNAME?.trim();
  const credential = process.env.TURN_CREDENTIAL?.trim();
  if (turn.length && username && credential) servers.push({ urls: turn, username, credential });

  return servers;
}
