# Eventos de tiempo real

Este contrato describe el servicio `backend-realtime` (Socket.IO). Los payloads se envían como objetos JSON salvo cuando se indica lo contrario. La presencia se mantiene en memoria del proceso; abrir varias conexiones del mismo usuario a una sala no duplica su entrada o salida en la lista de participantes.

## Tabla maestra

| Nombre del evento / dato | Dirección | Datos exactos que envía (payload) | Quién lo recibe |
|---|---|---|---|
| `handshake.auth` (no es un evento) | Cliente → Servidor | `{ "token": "<Firebase ID token>", "roomId": "<id opcional para reconectar>", "device": "<dispositivo opcional>" }` | El servidor, durante la autenticación Socket.IO. `token` es obligatorio; `roomId` y `device` son opcionales. |
| `room:join` | Cliente → Servidor | `{ "roomId": "sala-123" }` (también se acepta `"sala-123"`) | El servidor verifica que el usuario sea anfitrión o miembro activo antes de unir este socket. |
| `room:joined` | Servidor → Cliente | `{ "roomId": "sala-123", "participants": [{ "uid": "uid-1", "nombre": "Ana Pérez", "username": "ana", "avatar": null, "device": "web" }], "silenciados": ["uid-2"] }` | Solo el socket que acaba de entrar. Incluye participantes conectados y UIDs silenciados. |
| `room:user-joined` | Servidor → Cliente | `{ "roomId": "sala-123", "uid": "uid-2", "nombre": "Luis Soto", "username": null, "device": null }` | Los demás sockets en esa sala; se emite una sola vez cuando el usuario no tenía otra conexión activa allí. |
| `room:leave` | Cliente → Servidor | `{ "roomId": "sala-123" }` (también se acepta `"sala-123"`) | El servidor para el socket que solicita salir. |
| `room:user-left` | Servidor → Cliente | `{ "roomId": "sala-123", "uid": "uid-2", "nombre": "Luis Soto", "username": null, "device": null }` | Los sockets que permanecen en la sala, cuando el último socket de ese usuario sale o se desconecta. |
| `room:kick` | Cliente → Servidor | `{ "roomId": "sala-123", "targetUid": "uid-2" }` (se acepta `memberUid` como alias de `targetUid`) | El servidor; solo el anfitrión puede expulsar a otro miembro activo. |
| `room:kicked` | Servidor → Cliente | `{ "roomId": "sala-123", "message": "Has sido expulsado de la sala por el anfitrión." }` | Todos los sockets del participante expulsado conectados a esa sala, antes de retirarlos. |
| `room:mute` | Cliente → Servidor | `{ "roomId": "sala-123", "targetUid": "uid-2", "muted": true }` | El servidor; solo el anfitrión puede cambiar el silencio de otro miembro activo. |
| `room:member-muted` | Servidor → Cliente | `{ "roomId": "sala-123", "targetUid": "uid-2", "muted": true }` | Todos los sockets conectados a la sala. |
| `chat:send` | Cliente → Servidor | `{ "roomId": "sala-123", "texto": "Hola" }` | El servidor, que comprueba la pertenencia a sala y persiste el mensaje. El texto se recorta; no puede quedar vacío. |
| `chat:message` | Servidor → Cliente | `{ "id": "firestore-message-id", "roomId": "sala-123", "autorId": "uid-1", "autorNombre": "Ana Pérez", "texto": "Hola", "createdAt": "2026-11-25T15:00:00.000Z" }` | Todos los sockets conectados a esa sala, incluido el emisor; nunca se emite a otra sala. |
| `room:delete` | Cliente → Servidor | `{ "roomId": "sala-123" }` (también se acepta `"sala-123"`) | El servidor, que verifica que el UID autenticado sea exactamente el `anfitriónId`. |
| `room:deleted` | Servidor → Cliente | `{ "roomId": "sala-123", "message": "La sala fue eliminada por el anfitrión" }` | Todos los sockets en esa sala antes de desalojarlos. El servidor elimina mensajes/miembros asociados y la sala. |
| `connect_error` (error de conexión; no es un evento de aplicación del servidor) | Servidor → Cliente | Error Socket.IO con `message`, por ejemplo `"No se proporcionó token de Firebase"` o `"Token de Firebase inválido o expirado"`. | Solo el cliente cuya conexión no pudo autenticarse. El cliente lo recibe mediante el evento Socket.IO `connect_error`. |
| `room:error` | Servidor → Cliente | `{ "code": "ROOM_NOT_FOUND", "message": "Sala no encontrada", "roomId": "sala-123" }` | Solo el socket que solicitó la operación fallida. Incluye `FORBIDDEN`, `CANNOT_KICK_HOST`, `CANNOT_MUTE_HOST`, `TARGET_UID_REQUIRED`, `INVALID_MUTED_VALUE`, `MEMBER_NOT_FOUND`, `KICK_FAILED` y `MUTE_FAILED`. `roomId` se omite si no se pudo determinar. |
| `chat:error` | Servidor → Cliente | `{ "code": "EMPTY_MESSAGE", "message": "El mensaje no puede estar vacío", "roomId": "sala-123" }` | Solo el socket que intentó enviar el mensaje. Incluye `NOT_IN_ROOM` y `USER_MUTED` para usuarios expulsados o silenciados. |
| `join-room` (alias heredado de `room:join`) | Cliente → Servidor | `{ "roomId": "sala-123" }` o `"sala-123"` | El servidor; tiene el mismo comportamiento que `room:join`. |
| `user-joined` (alias heredado) | Servidor → Cliente | `{ "roomId": "sala-123", "uid": "uid-2", "name": "Luis Soto", "members": [{ "uid": "uid-1", "nombre": "Ana Pérez", "username": "ana", "avatar": null, "device": "web" }] }` | Los demás sockets en la sala cuando entra un usuario nuevo. `members` contiene objetos de participante, no UIDs planos. |
| `leave-room` (alias heredado de `room:leave`) | Cliente → Servidor | `{ "roomId": "sala-123" }` o `"sala-123"` | El servidor; tiene el mismo comportamiento que `room:leave`. |
| `user-left` (alias heredado) | Servidor → Cliente | `{ "roomId": "sala-123", "uid": "uid-2", "name": "Luis Soto" }` | Los sockets restantes cuando se retira la última conexión del usuario. |
| `chat-message` (alias heredado, entrada) | Cliente → Servidor | `{ "roomId": "sala-123", "texto": "Hola" }` | El servidor; tiene el mismo comportamiento que `chat:send`. |
| `chat-message` (alias heredado, salida) | Servidor → Cliente | El mismo payload que `chat:message`. | Todos los sockets conectados a esa sala. |
| `chat-history` | Cliente → Servidor | `{ "roomId": "sala-123", "limit": 50 }` (`limit` es opcional) | El servidor, solo si el socket ya pertenece a esa sala. Devuelve el resultado mediante callback Socket.IO, no mediante otro evento. |

> **Errores:** no se emite un evento de aplicación llamado literalmente `error`. Para cumplir el flujo de error de Socket.IO, escucha `connect_error` durante el handshake y `room:error` / `chat:error` para errores de operaciones ya conectadas.
>
> Los clientes heredados pueden usar los alias listados arriba. No escuches simultáneamente el alias y el evento canónico para la misma acción: el servidor emite ambos eventos de salida de chat/presencia y el cliente podría procesar duplicados.

## Ejemplos de uso

### Autenticación y reconexión

`roomId` se incluye en el handshake únicamente cuando el cliente desea reingresar automáticamente a la sala activa tras reconectarse. El servidor vuelve a comprobar que la sala exista y que el usuario siga siendo anfitrión o miembro activo; en caso contrario emite `room:error` con `FORBIDDEN`.

```json
{
  "auth": {
    "token": "<Firebase ID token>",
    "roomId": "sala-123",
    "device": "web"
  }
}
```

### Ingreso y presencia

Cliente:

```json
{ "roomId": "sala-123" }
```

Confirmación privada al socket que se unió:

```json
{
  "roomId": "sala-123",
  "participants": [
    { "uid": "uid-1", "nombre": "Ana Pérez", "username": "ana", "avatar": null, "device": "web" },
    { "uid": "uid-2", "nombre": "Luis Soto", "username": null, "device": null }
  ]
}
```

Aviso al resto de participantes:

```json
{
  "roomId": "sala-123",
  "uid": "uid-2",
  "nombre": "Luis Soto",
  "username": null,
  "device": null
}
```

`room:leave` usa `{ "roomId": "sala-123" }`. Al salir el último socket de ese usuario, los miembros restantes reciben:

```json
{
  "roomId": "sala-123",
  "uid": "uid-2",
  "nombre": "Luis Soto",
  "username": null,
  "device": null
}
```

La desconexión de transporte ejecuta la misma limpieza de presencia que `room:leave`. Si el usuario no es anfitrión y ya no existe en `rooms/{roomId}/members/{uid}`, `room:join` se rechaza con `FORBIDDEN` y no se une ningún socket.

### Expulsión y silencio

El anfitrión expulsa un miembro enviando `{ "roomId": "sala-123", "targetUid": "uid-2" }` con `room:kick`. El servidor elimina el documento del miembro y su UID de `silenciados`, notifica a cada socket activo de esa persona con `room:kicked`, los retira de la sala y emite `room:user-left` al resto. No se puede expulsar al anfitrión (`CANNOT_KICK_HOST`). El callback exitoso es `{ "ok": true, "roomId": "sala-123", "targetUid": "uid-2" }`.

El anfitrión silencia o rehabilita a un miembro enviando `{ "roomId": "sala-123", "targetUid": "uid-2", "muted": true }` con `room:mute`. El servidor actualiza `rooms/{roomId}.silenciados` y `members/{uid}.silenciado`, y emite `room:member-muted` a todos los participantes. No se puede silenciar al anfitrión (`CANNOT_MUTE_HOST`). El callback exitoso es `{ "ok": true, "roomId": "sala-123", "targetUid": "uid-2", "muted": true }`.

`chat:send` rechaza con `NOT_IN_ROOM` a usuarios que ya no tienen membresía activa y con `USER_MUTED` a quienes figuran en `silenciados`; en ambos casos no guarda ni emite el mensaje.

### Chat

El cliente envía:

```json
{ "roomId": "sala-123", "texto": "Hola a todos" }
```

Después de guardar en Firestore, el servidor emite a esa sala:

```json
{
  "id": "firestore-message-id",
  "roomId": "sala-123",
  "autorId": "uid-1",
  "autorNombre": "Ana Pérez",
  "texto": "Hola a todos",
  "createdAt": "2026-11-25T15:00:00.000Z"
}
```

Los mensajes se guardan bajo `rooms/{roomId}/messages/{messageId}` con fecha de servidor y se distribuyen exclusivamente con `io.to(roomId)`. Si el socket no pertenece a la sala, el error es `NOT_IN_ROOM`; si `texto.trim()` está vacío, el error es `EMPTY_MESSAGE`.

### Eliminar sala

El cliente anfitrión envía `{ "roomId": "sala-123" }` con `room:delete`. Tras comprobar permisos y eliminar los documentos relacionados, el servidor emite `room:deleted` a los participantes de esa sala y luego los desaloja. Una petición de otro usuario recibe `room:error` con código `FORBIDDEN`.

### Historial y señalización WebRTC

El historial en tiempo real es una solicitud con callback Socket.IO:

```json
{ "roomId": "sala-123", "limit": 50 }
```

Respuesta exitosa del callback: `{ "ok": true, "messages": [{ "id": "...", "roomId": "sala-123", "autorId": "uid-1", "autorNombre": "Ana Pérez", "texto": "Hola", "createdAt": "2026-11-25T15:00:00.000Z" }] }`. El servidor limita el tamaño a 100 y solo permite consultar al socket que pertenece a la sala.

## Videollamada (WebRTC en malla)

El video y el audio viajan directamente entre navegadores; el servidor solo intercambia la señalización. Los servidores STUN/TURN se piden a la API: `GET /api/webrtc/ice-servers`.

### Eventos

| Evento | Dirección | Payload | Quién lo recibe / respuesta |
|---|---|---|---|
| `call:join` | Cliente → Servidor | `{ "roomId", "audio": true, "video": true }` | El cliente debe enviar el estado actual de sus medios; el reemplazo de conexión no conserva el estado anterior. Callback: `{ "ok": true, "roomId", "peers": [Peer], "presenting": { "uid", "nombre" } | null }` |
| `call:peer-joined` | Servidor → Cliente | `{ "roomId", ...Peer }` | Los demás sockets de la sala |
| `call:leave` | Cliente → Servidor | `{ "roomId" }` | Callback: `{ "ok": true, "roomId" }` |
| `call:peer-left` | Servidor → Cliente | `{ "roomId", "uid" }` | Los sockets restantes de la sala |
| `call:replaced` | Servidor → Cliente | `{ "roomId" }` | La conexión anterior cuando el mismo usuario entra a la llamada desde otra |
| `screen:start` | Cliente → Servidor | `{ "roomId" }` | Requiere estar en la sala y ser la conexión activa de la llamada. Ack: `{ "ok": true, "roomId" }` |
| `screen:started` | Servidor → Cliente | `{ "roomId", "uid", "nombre" }` | Los demás sockets de la sala de llamada |
| `screen:stop` | Cliente → Servidor | `{ "roomId" }` | Requiere estar en la sala y ser la conexión activa de la llamada. Ack: `{ "ok": true, "roomId" }` |
| `screen:stopped` | Servidor → Cliente | `{ "roomId", "uid", "motivo" }`; `motivo`: `stopped`, `left`, `disconnected`, `kicked` o `replaced` | Los demás sockets de la sala de llamada |
| `media:state` | Cliente → Servidor | `{ "roomId", "audio"?: boolean, "video"?: boolean }` | Callback con el estado resultante |
| `media:state-changed` | Servidor → Cliente | `{ "roomId", "uid", "audio", "video" }` | Los demás sockets de la sala |
| `webrtc-offer` | Cliente → Servidor → Cliente | Envía `{ "roomId", "targetUid", "offer" }`; llega `{ "roomId", "fromUid", "fromName", "offer" }` | Solo la conexión del destino que está en la llamada |
| `webrtc-answer` | Igual | Igual, con `answer` | Igual |
| `webrtc-ice-candidate` | Igual | Igual, con `candidate` | Igual |
| `call:error` | Servidor → Cliente | `{ "code", "message", "roomId" }` | El solicitante. Códigos: `NOT_IN_ROOM`, `NOT_IN_CALL`, `INVALID_SIGNAL`, `PEER_NOT_AVAILABLE`, `INVALID_PAYLOAD`, `RATE_LIMITED`, `SCREEN_BUSY` |

`Peer` = `{ "uid", "nombre", "username", "avatar", "audio", "video" }`.

`media:state` requiere un `roomId` string y al menos uno de `audio`/`video` booleano; los payloads inválidos responden `INVALID_PAYLOAD`. Se limita la frecuencia por socket (`RATE_LIMITED`). No se emite `media:state-changed` si no hubo cambio; el ack devuelve el estado actual.

Solo puede presentar un participante a la vez. Repetir `screen:start` para el mismo UID es idempotente; otro UID recibe `SCREEN_BUSY`. `screen:stop` de quien no presenta confirma sin emitir. Los payloads inválidos usan `INVALID_PAYLOAD` y ambos eventos comparten el límite por socket (`RATE_LIMITED`). Al recibir `call:replaced`, el cliente debe enviar `screen:start` de nuevo si sigue compartiendo.

### Flujo que debe seguir el cliente

1. Pedir cámara y micrófono. Si se niegan o no existen, continuar con `audio: false, video: false`; el chat sigue funcionando y aún se puede recibir a los demás (añadir transceptores `recvonly` a la oferta).
2. Emitir `room:join` y, a continuación, `call:join`.
3. **Quien entra** crea una `RTCPeerConnection` y envía `webrtc-offer` a cada elemento de `peers`. Los que ya estaban no ofertan: esperan la oferta y responden con `webrtc-answer`.
4. Ambos lados envían sus candidatos con `webrtc-ice-candidate`. Los que lleguen antes de `setRemoteDescription` deben guardarse y aplicarse después.
5. Al activar o apagar cámara o micrófono, emitir `media:state`.
6. Al recibir `call:peer-left`, cerrar la conexión de ese `uid` y quitar su recuadro. Al recibir `call:replaced`, `room:kicked` o `room:deleted`, cerrar todas las conexiones y detener las pistas locales.
7. Al salir: emitir `call:leave` y `room:leave`, cerrar las conexiones y ejecutar `track.stop()` en cada pista local. El servidor no puede apagar la cámara del navegador.
8. Tras una reconexión del socket: cerrar las conexiones anteriores y repetir `room:join` y `call:join`.

Cerrar la pestaña o perder la conexión retira al usuario de la llamada automáticamente (si la red cae sin aviso, puede tardar hasta que venza el ping de Socket.IO). Para expulsar a alguien durante una llamada hay que usar `room:kick`: el `DELETE` REST de miembros no notifica al servidor de tiempo real.

## Callback de confirmación opcional

Los manejadores aceptan un callback Socket.IO opcional. Sus respuestas no son eventos adicionales:

- Operación exitosa: `{ "ok": true, "roomId": "...", ... }`; `room:join` incluye `participants` y `members` como arreglos de objetos `{ "uid", "nombre", "username", "device" }`, además de `silenciados` como arreglo de UIDs. `chat:send` incluye `id`.
- Error de sala: `{ "ok": false, "code": "...", "message": "...", "roomId": "..." }`.
- Error de chat: `{ "ok": false, "code": "...", "message": "...", "roomId": "...", "error": "..." }`.
- `chat-history` exitosa: `{ "ok": true, "messages": [...] }`. Si falla, devuelve `{ "ok": false, "code": "...", "error": "..." }`.

Los errores de ingreso incluyen `ROOM_ID_REQUIRED`, `ROOM_NOT_FOUND` o `ROOM_JOIN_FAILED`. Las operaciones de sala pueden responder `ROOM_LEAVE_FAILED` o `ROOM_DELETE_FAILED`; chat puede responder `ROOM_ID_REQUIRED`, `NOT_IN_ROOM`, `EMPTY_MESSAGE`, `ROOM_NOT_FOUND` o `MESSAGE_SEND_FAILED`; `chat-history` puede responder `ROOM_ID_REQUIRED`, `NOT_IN_ROOM`, `ROOM_NOT_FOUND` o `HISTORY_LOAD_FAILED`.
