# Contrato de eventos en tiempo real

Contrato vigente de `backend-realtime`, contrastado con [`src/server.ts`](../backend-realtime/src/server.ts), [`src/call.ts`](../backend-realtime/src/call.ts), [`src/callState.ts`](../backend-realtime/src/callState.ts), [`src/rateLimit.ts`](../backend-realtime/src/rateLimit.ts) y [`src/screenShareState.ts`](../backend-realtime/src/screenShareState.ts).

Los payloads de eventos son objetos salvo donde se indica que también se acepta un `roomId` string. Los callbacks de ack son opcionales. Todos los errores, destinatarios y campos descritos aquí corresponden a los handlers actuales.

## Conexión y tipos

### Handshake

El cliente conecta usando `auth` de Socket.IO:

```json
{ "token": "<Firebase ID token>", "roomId": "sala-123", "device": "web" }
```

`token` es obligatorio; `roomId` y `device` son opcionales. El servidor verifica el token con Firebase y guarda el usuario en `socket.data.user`. Si no se entrega token, `connect_error.message` es `No se proporcionó token de Firebase`; si no se verifica, es `Token de Firebase inválido o expirado`. Son errores de conexión, no eventos de aplicación ni códigos con ack.

### Tipos de payload

- `Participant`: `{ uid: string, nombre: string, username: string | null, avatar: string | null, device: string | null }`.
- `Peer`: `{ uid: string, nombre: string, username: string | null, avatar: string | null, audio: boolean, video: boolean }`.
- Mensaje: `{ id: string, roomId: string, autorId: string, autorNombre: string, texto: string, createdAt: string, tipo?: "user" | "system" }`; `createdAt` es ISO 8601.
- En las tablas, `roomId`, `uid`, `targetUid`, nombres, mensajes y códigos son strings; `muted`, `audio` y `video` son booleanos donde se validan así. `peers`/`participants` son arreglos de los tipos anteriores. Los campos de señalización se reciben como valores sin esquema validado.
- El mapa de presencia es en memoria: `roomId -> uid -> Set<socketId>`. El mapa `socketId -> usuario` también es en memoria. La llamada guarda `roomId -> uid -> conexión activa` y estado actual de medios; el presentador se guarda por `roomId`. Estos estados no se comparten entre instancias ni se persisten en Firestore.

## Salas y presencia (`room:*`)

| Evento | Dirección y payload | Destinatario / efecto | Ack y errores |
|---|---|---|---|
| `room:join` | Cliente → servidor: `{ roomId: string }` o el `roomId` como string. | Verifica sala y membresía; une el socket. | Éxito: `{ ok: true, roomId, participants: Participant[], members: Participant[], silenciados: string[] }`. Error por `room:error` y ack `{ ok: false, code, message, roomId? }`: `ROOM_ID_REQUIRED`, `ROOM_NOT_FOUND`, `FORBIDDEN`, `ROOM_JOIN_FAILED`. |
| `join-room` **alias** | Cliente → servidor: mismo payload que `room:join`. | Mismo handler que `room:join`. | Mismo ack y errores. |
| `room:joined` | Servidor → cliente: `{ roomId, participants: Participant[], silenciados: string[] }`. | Solo el socket que acaba de unirse. | No tiene ack propio; el ack de `room:join` incluye además `members`. **NO ENCONTRADO:** estado de medios o `presenting` en este evento. |
| `room:user-joined` | Servidor → cliente: `{ roomId, uid, nombre, username, avatar, device }`, con los campos de perfil nullable indicados en `Participant`. | Otros sockets de la sala; solo si es la primera conexión activa de ese UID en la sala. | Sin ack. |
| `user-joined` **alias de salida** | Servidor → cliente: `{ roomId, uid, name, members: Participant[] }`. | Se emite a los otros sockets junto con `room:user-joined`. `members` son objetos, no una lista de UIDs. | Sin ack. |
| `room:leave` | Cliente → servidor: `{ roomId: string }` o string. | Retira este socket. Si es la última conexión del UID, retira también su presencia y llamada. | Éxito: `{ ok: true, roomId }`, incluso si el socket ya no estaba en la sala. Errores `room:error`: `ROOM_ID_REQUIRED`, `ROOM_LEAVE_FAILED`. |
| `leave-room` **alias** | Cliente → servidor: mismo payload que `room:leave`. | Mismo handler. | Mismo ack y errores. |
| `room:user-left` | Servidor → cliente: `{ roomId, uid, nombre, username, device }`. | Sockets restantes de la sala, cuando sale la última conexión del UID. | Sin ack. |
| `user-left` **alias de salida** | Servidor → cliente: `{ roomId, uid, name }`. | Se emite junto con `room:user-left`. | Sin ack. |
| `room:kick` | Cliente → servidor: `{ roomId: string, targetUid: string }`; `memberUid` se acepta como alias de `targetUid`. | Solo el anfitrión puede expulsar. Notifica y retira todas las conexiones del objetivo. | Éxito: `{ ok: true, roomId, targetUid }`. Errores `room:error`: `ROOM_ID_REQUIRED`, `TARGET_UID_REQUIRED`, `ROOM_NOT_FOUND`, `FORBIDDEN`, `CANNOT_KICK_HOST`, `MEMBER_NOT_FOUND`, `KICK_FAILED`. |
| `room:kicked` | Servidor → cliente: `{ roomId, message }`. | Cada socket del miembro expulsado, antes de retirarlo. | Sin ack. |
| `room:mute` | Cliente → servidor: `{ roomId: string, targetUid: string, muted: boolean }`. | Solo el anfitrión puede cambiar el silencio de un miembro. | Éxito: `{ ok: true, roomId, targetUid, muted }`. Errores `room:error`: `ROOM_ID_REQUIRED`, `TARGET_UID_REQUIRED`, `INVALID_MUTED_VALUE`, `ROOM_NOT_FOUND`, `FORBIDDEN`, `CANNOT_MUTE_HOST`, `MEMBER_NOT_FOUND`, `MUTE_FAILED`. |
| `room:member-muted` | Servidor → cliente: `{ roomId, targetUid, muted }`. | Todos los sockets de la sala. | Sin ack. |
| `room:delete` | Cliente → servidor: `{ roomId: string }` o string. | Solo el anfitrión. Borra sala, miembros y mensajes; limpia mapas locales y desaloja los sockets. | Éxito: `{ ok: true, roomId }`. Errores `room:error`: `ROOM_ID_REQUIRED`, `ROOM_NOT_FOUND`, `FORBIDDEN`, `ROOM_DELETE_FAILED`. |
| `room:deleted` | Servidor → cliente: `{ roomId, message }`. | Todos los sockets de la sala antes del desalojo. | Sin ack. La eliminación limpia estado de llamada/presentación sin emitir `screen:stopped`. |
| `room:error` | Servidor → cliente: `{ code, message, roomId? }`. | Solo el socket que pidió la operación fallida. `roomId` se omite si no se pudo determinar. | Ack de la operación: `{ ok: false, code, message, roomId? }`. Códigos: los listados en las filas de salas. |

Una conexión adicional del mismo UID no genera otro `room:user-joined`; el usuario se anuncia como salido solo cuando se retira su último socket de la sala.

## Chat e historial (`chat:*`)

| Evento | Dirección y payload | Destinatario / efecto | Ack y errores |
|---|---|---|---|
| `chat:send` | Cliente → servidor: `{ roomId: string, texto: string }`. | Comprueba sala, membresía, silencio y presencia del socket; persiste el mensaje. | Éxito: `{ ok: true, id }`. Error por `chat:error`; ver su fila. |
| `chat-message` **alias de entrada** | Cliente → servidor: mismo payload que `chat:send`. | Mismo handler. | Mismo ack y errores. |
| `chat:message` | Servidor → cliente: payload `Mensaje`. | Todos los sockets de la sala, incluido el emisor. | Sin ack de salida. |
| `chat-message` **alias de salida** | Servidor → cliente: mismo payload que `chat:message`. | Se emite junto con `chat:message`. | Sin ack de salida. Los clientes no deben procesar ambos nombres como acciones distintas porque recibirían duplicados. |
| `chat-history` | Cliente → servidor: `{ roomId: string, limit?: number }`. | Solo si el socket está en la sala; `limit` se trunca y limita al rango 1–100, default 50. | Éxito: `{ ok: true, messages: Mensaje[] }`. Error solo por ack: `{ ok: false, code, error }`, con `ROOM_ID_REQUIRED`, `NOT_IN_ROOM`, `ROOM_NOT_FOUND` o `HISTORY_LOAD_FAILED`. No emite evento de error. |
| `chat:error` | Servidor → cliente: `{ code, message, roomId }`. | Solo el socket que intentó enviar el mensaje. `roomId` se incluye incluso cuando es `""`. | Ack: `{ ok: false, code, message, roomId, error: code }`. Códigos: `ROOM_ID_REQUIRED`, `EMPTY_MESSAGE`, `ROOM_NOT_FOUND`, `NOT_IN_ROOM`, `USER_MUTED`, `MESSAGE_SEND_FAILED`. |

Los mensajes de llamada del sistema también se emiten como `chat:message` y `chat-message`, con `autorId: "system"`, `autorNombre: "Sistema"` y `tipo: "system"`.

## Llamada y estado de medios (`call:*`, `media:*`)

| Evento | Dirección y payload | Destinatario / efecto | Ack y errores |
|---|---|---|---|
| `call:join` | Cliente → servidor: `{ roomId: string, audio?: unknown, video?: unknown }`. | Requiere que el socket ya esté en la sala. `audio` y `video` no se validan: se inicializan en `true` solo si el valor es literalmente `true`; de lo contrario quedan `false`. Reemplaza la conexión anterior del mismo UID. | Éxito: `{ ok: true, roomId, peers: Peer[], presenting: { uid, nombre } \| null }`. `peers` excluye al solicitante e incluye el audio/video actual. Error `call:error`: `NOT_IN_ROOM`. |
| `call:peer-joined` | Servidor → cliente: `{ roomId, ...Peer }`. | Otros sockets de la sala cuando una conexión entra o reemplaza la entrada de su UID. | Sin ack. |
| `call:leave` | Cliente → servidor: `{ roomId: string }`. | Retira la conexión activa de la llamada, si corresponde. | `{ ok: true, roomId }`, también si no estaba activa. |
| `call:peer-left` | Servidor → cliente: `{ roomId, uid }`. | Sockets restantes de la sala cuando se retira la conexión activa de ese UID. | Sin ack. |
| `call:replaced` | Servidor → cliente: `{ roomId }`. | Solo la conexión anterior cuando el mismo UID se une a la llamada desde otro socket. | Sin ack. La conexión anterior pierde su llamada y presentación; la nueva debe volver a enviar sus medios en `call:join` y ejecutar `screen:start` de nuevo si seguía presentando. |
| `media:state` | Cliente → servidor: `{ roomId: string, audio?: boolean, video?: boolean }`; se requiere al menos uno de `audio`/`video`, y cada campo presente debe ser booleano. | Límite compartido por socket: 30 eventos en 10 segundos, aplicado antes de validar; luego valida y exige que este socket sea la conexión activa de llamada. Aplica solo los campos enviados. | Éxito: `{ ok: true, roomId, uid, audio, video }`, incluso si el estado no cambió. Errores `call:error`: `RATE_LIMITED`, `INVALID_PAYLOAD`, `NOT_IN_CALL`. |
| `media:state-changed` | Servidor → cliente: `{ roomId, uid, audio: boolean, video: boolean }`. | Otros sockets de la sala, solo cuando el estado efectivamente cambia. | Sin ack. No se emite para una actualización sin cambios. |
| `media:force-off` | Cliente → servidor: `{ roomId: string, targetUid: string, medios: "audio" \| "video" \| "ambos" }`. | Solo el anfitrión, desde un socket miembro de sala y conexión activa de llamada. Rate limit compartido de 30 eventos/10 s aplicado antes de validar. Solo apaga el estado del peer objetivo; no enciende medios. | Éxito: `{ ok: true, roomId, targetUid, audio, video }`. Sin cambio: ack exitoso sin emisiones. `call:error`: `RATE_LIMITED`, `INVALID_PAYLOAD`, `NOT_IN_ROOM`, `NOT_IN_CALL`, `FORBIDDEN`, `PEER_NOT_AVAILABLE`, `ROOM_NOT_FOUND`, `ROOM_LOOKUP_FAILED`. |
| `media:forced-off` | Servidor → cliente: `{ roomId, byUid, medios: "audio" \| "video" \| "ambos" }`. | Solo el socket activo del objetivo; su cliente debe detener las pistas locales indicadas. | Sin ack. Solo se emite si el estado del objetivo cambió. |
| `call:error` | Servidor → cliente: `{ code, message, roomId }`. | Solo el socket que solicitó la operación fallida. `roomId` puede ser `""` si no se pudo obtener. | Ack de llamada: `{ ok: false, code, message, roomId }`. Códigos: `NOT_IN_ROOM`, `NOT_IN_CALL`, `INVALID_SIGNAL`, `PEER_NOT_AVAILABLE`, `INVALID_PAYLOAD`, `RATE_LIMITED`, `SCREEN_BUSY`, `FORBIDDEN`, `ROOM_NOT_FOUND`, `ROOM_LOOKUP_FAILED`. |

Las entradas de llamada, audio/video y presentador viven en memoria del proceso. Un UID tiene una sola conexión activa por sala de llamada; `call:replaced` no conserva el audio/video anterior. El ack de `call:join` es la fuente de estado actual para quien entra tarde. **NO ENCONTRADO:** estado de llamada incluido en `room:joined`.

La autorización de `media:force-off` usa el `anfitriónId` del documento Firestore de la sala y la misma comparación de UID que la expulsión y `room:mute`. `targetUid` igual al UID del anfitrión se rechaza como `INVALID_PAYLOAD`. Si la cámara se apaga mientras el objetivo comparte pantalla, el servidor conserva el estado de presentación y no emite `screen:stopped`; el cliente debe detener la cámara sin detener la pista de pantalla.

## Compartir pantalla (`screen:*`)

La pantalla reemplaza una pista en el cliente; el servidor no renegocia ni cierra conexiones WebRTC.

| Evento | Dirección y payload | Destinatario / efecto | Ack y errores |
|---|---|---|---|
| `screen:start` | Cliente → servidor: `{ roomId: string }`. | Requiere estar en la sala y ser la conexión activa de llamada. Un presentador por sala; repetir para el mismo UID/socket es idempotente. Comparte el rate limit de `media:state`. | Éxito: `{ ok: true, roomId }`; repetición idempotente no emite evento. Errores `call:error`: `RATE_LIMITED`, `INVALID_PAYLOAD`, `NOT_IN_ROOM`, `NOT_IN_CALL`, `SCREEN_BUSY`. |
| `screen:started` | Servidor → cliente: `{ roomId, uid, nombre }`. | Otros sockets de la sala cuando empieza una presentación nueva. | Sin ack. |
| `screen:stop` | Cliente → servidor: `{ roomId: string }`. | Requiere estar en la sala y ser la conexión activa de llamada. Comparte el rate limit de `media:state`. | Éxito: `{ ok: true, roomId }`; si ese UID no presenta, no emite evento. Errores `call:error`: `RATE_LIMITED`, `INVALID_PAYLOAD`, `NOT_IN_ROOM`, `NOT_IN_CALL`. |
| `screen:stopped` | Servidor → cliente: `{ roomId, uid, motivo }`, donde `motivo` es `stopped`, `left`, `disconnected`, `kicked` o `replaced`. | Otros sockets de la sala cuando se detiene o limpia una presentación. | Sin ack. `room:delete` limpia el mapa sin emitir este evento, porque emite `room:deleted`. |

Después de `call:replaced`, el cliente debe enviar otra vez su estado actual en `call:join` y emitir `screen:start` si seguía presentando. El rate limit conserva sus marcas entre acciones de medios y pantalla; se borra al desconectarse el socket.

## Señalización WebRTC (`webrtc-*`)

`webrtc-offer`, `webrtc-answer` y `webrtc-ice-candidate` usan el mismo patrón. Mensajes entrantes: `{ roomId, targetUid, offer }`, `{ roomId, targetUid, answer }` o `{ roomId, targetUid, candidate }`. Los datos de SDP/candidate se reenvían sin validar su estructura. El remitente debe estar en la sala y ser su conexión activa de llamada; el destinatario debe estar en esa llamada.

| Evento | Dirección y payload | Destinatario / efecto | Ack y errores |
|---|---|---|---|
| `webrtc-offer` | Cliente → servidor → cliente: salida `{ roomId, fromUid, fromName, offer }`. | Se enruta solo al `socketId` activo del `targetUid` en esa llamada. | Éxito: `{ ok: true, roomId, targetUid }`. `call:error`: `INVALID_SIGNAL`, `NOT_IN_CALL`, `PEER_NOT_AVAILABLE`. |
| `webrtc-answer` | Cliente → servidor → cliente: salida `{ roomId, fromUid, fromName, answer }`. | Igual que `webrtc-offer`. | Mismo ack y errores. |
| `webrtc-ice-candidate` | Cliente → servidor → cliente: salida `{ roomId, fromUid, fromName, candidate }`. | Igual que `webrtc-offer`. | Mismo ack y errores. |

`INVALID_SIGNAL` se devuelve si falta `targetUid`, el destino es el mismo UID del remitente o falta el campo de señal correspondiente. Si `roomId` falta/no es string o el remitente no es la conexión activa de esa sala, responde `NOT_IN_CALL`. No se rechazan ofertas por ya existir una conexión: el handler no impide una nueva oferta/respuesta y admite renegociación. `GET /api/webrtc/ice-servers` es un endpoint REST de `backend-api`, no un evento Socket.IO.

## Códigos de error completos

La unión de códigos de aplicación emitidos actualmente, sin duplicados:

`ROOM_ID_REQUIRED`, `ROOM_NOT_FOUND`, `ROOM_LOOKUP_FAILED`, `FORBIDDEN`, `ROOM_JOIN_FAILED`, `ROOM_LEAVE_FAILED`, `TARGET_UID_REQUIRED`, `CANNOT_KICK_HOST`, `MEMBER_NOT_FOUND`, `KICK_FAILED`, `INVALID_MUTED_VALUE`, `CANNOT_MUTE_HOST`, `MUTE_FAILED`, `ROOM_DELETE_FAILED`, `EMPTY_MESSAGE`, `NOT_IN_ROOM`, `USER_MUTED`, `MESSAGE_SEND_FAILED`, `HISTORY_LOAD_FAILED`, `NOT_IN_CALL`, `INVALID_SIGNAL`, `PEER_NOT_AVAILABLE`, `INVALID_PAYLOAD`, `RATE_LIMITED`, `SCREEN_BUSY`.

**NO ENCONTRADO:** evento de aplicación genérico llamado `error`; los errores se envían por `room:error`, `chat:error`, `call:error`, por ack de `chat-history` o por `connect_error` durante el handshake.
