# Pruebas de Propiedad — Backend Realtime (Socket.IO)

Este documento especifica las pruebas de propiedad (control de acceso y aislamiento) que deben validarse en el servidor de tiempo real con Socket.IO para garantizar que:

- Solo usuarios con sesión Firebase válida pueden conectar
- Los mensajes, presencia y señales WebRTC solo llegan a los miembros de la misma sala
- Un usuario no puede enviar mensajes a salas donde no es miembro
- La presencia (entrada/salida) solo se anuncia dentro de la misma sala

---

## 1. Propiedades y resultados esperados

| ID | Propiedad | Evento Socket.IO | Resultado esperado |
|----|-----------|------------------|-------------------|
| RT-1 | Solo usuarios con token Firebase válido conectan | handshake (conexión) | `connect_error` sin token o con token inválido |
| RT-2 | Un usuario no puede enviar mensajes a una sala donde no es miembro | `chat-message` | `chat:error` y ack `{ ok: false, code: 'NOT_IN_ROOM', ... }` |
| RT-3 | Un usuario no puede enviar mensajes vacíos | `chat-message` | `chat:error` y ack `{ ok: false, code: 'EMPTY_MESSAGE', ... }` |
| RT-4 | Mensajes solo se emiten a miembros de la misma sala | `chat-message` | Solo receptores en `roomId` reciben el evento |
| RT-5 | Presencia de entrada solo se anuncia a miembros de la sala | `join-room` → `user-joined` | Solo sockets en `roomId` reciben el evento |
| RT-6 | Presencia de salida solo se anuncia a miembros de la sala | `leave-room` / `disconnect` → `user-left` | Solo sockets en `roomId` reciben el evento |
| RT-7 | WebRTC signaling solo llega al usuario destino | `webrtc-offer` / `webrtc-answer` / `webrtc-ice-candidate` | Solo el socket del `targetUid` recibe el evento |
| RT-8 | Unirse a una sala inexistente | `join-room` | `room:error` y ack `{ ok: false, code: 'ROOM_NOT_FOUND', ... }` |

---

## 2. Cómo se aplican las propiedades en el código

### RT-1 — Autenticación en handshake

**Código:** Middleware `io.use` en `src/server.ts`.
```typescript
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
```

**Propiedad:** Si no hay token o el token es inválido, `next(error)` rechaza la conexión con `connect_error`.

---

### RT-2 — Mensaje solo si el usuario es miembro de la sala

**Código:** `sendMessage` en `src/server.ts`.
```typescript
if (!memberSnapshot.exists) {
  emitChatError(socket, 'NOT_IN_ROOM', 'No perteneces a esta sala.', roomId, ack);
  return;
}
```

**Propiedad:** `sendMessage` comprueba la membresía Firestore y la pertenencia del socket a la sala; si falta cualquiera, emite `chat:error` y devuelve el ack `{ ok: false, code, message, roomId, error: code }`.

---

### RT-3 — Mensaje no vacío

**Código:** `sendMessage` en `src/server.ts`.
```typescript
if (!texto) {
  emitChatError(socket, 'EMPTY_MESSAGE', 'El mensaje no puede estar vacío', roomId, ack);
  return;
}
```

**Propiedad:** Mensajes vacíos o solo espacios son rechazados antes de guardar en Firestore.

---

### RT-4 — Mensajes solo a la misma sala

**Código:** `sendMessage` en `src/server.ts`.
```typescript
io.to(roomId).emit('chat:message', message);
io.to(roomId).emit('chat-message', message);
```

**Propiedad:** El evento `chat-message` solo se emite a sockets dentro de `roomId` (usando `io.to(roomId)`). Usuarios en otras salas no lo reciben.

---

### RT-5 — Presencia de entrada solo a miembros de la sala

**Código:** `joinRoom` en `src/server.ts`.
```typescript
socket.to(roomId).emit('room:user-joined', { roomId, uid, nombre, username, avatar, device });
socket.to(roomId).emit('user-joined', { roomId, uid, name, members });
```

**Propiedad:** Cuando un usuario entra a una sala, el anuncio `user-joined` solo llega a los sockets conectados a esa misma sala.

---

### RT-6 — Presencia de salida solo a miembros de la sala

**Código:** `leaveRoom` y el handler de `disconnect` en `src/server.ts`.
```typescript
io.to(roomId).emit('room:user-left', { roomId, uid, nombre, username, device });
io.to(roomId).emit('user-left', { roomId, uid, name });
```

**Propiedad:** Cuando un usuario sale (`leave-room`) o se desconecta (`disconnect`), el anuncio `user-left` solo llega a los sockets conectados a esa misma sala.

---

### RT-7 — WebRTC signaling solo al usuario destino

**Código:** handlers registrados por `registerCallHandlers` en `src/call.ts`.
```typescript
io.to(target.socketId).emit(event, { roomId, fromUid: user.uid, fromName: user.nombre, [field]: data[field] });
```

**Propiedad:** Las ofertas, respuestas y candidatos ICE de WebRTC se envían solo al socket del `targetUid` especificado, no a toda la sala.

---

### RT-8 — Unirse a sala inexistente

**Código:** `joinRoom` en `src/server.ts`.

**Propiedad:** `joinRoom` verifica la existencia de la sala en Firestore antes de agregar el socket. Si no existe, emite `room:error` y devuelve el ack con `ROOM_NOT_FOUND`.

---

## 3. Matriz de pruebas de propiedad (con dos clientes)

Cada prueba usa **dos navegadores/clientes** con tokens de Firebase distintos:
- **Usuario A** (uid: `uidA`, token: `tokenA`)
- **Usuario B** (uid: `uidB`, token: `tokenB`)

### RT-1 — Autenticación en handshake

| # | Escenario | Resultado esperado |
|---|-----------|-------------------|
| RT-1.1 | Conectar sin `auth.token` | `connect_error`: "No se proporcionó token de Firebase" |
| RT-1.2 | Conectar con token inválido/expirado | `connect_error`: "Token de Firebase inválido o expirado" |
| RT-1.3 | Conectar con token válido de Usuario A | `connect` exitoso, `socket.data.user.uid == uidA` |
| RT-1.4 | Conectar con token válido de Usuario B | `connect` exitoso, `socket.data.user.uid == uidB` |

### RT-2 — Mensaje solo si es miembro de la sala

| # | Escenario | Resultado esperado |
|---|-----------|-------------------|
| RT-2.1 | Usuario A emite `chat-message` a sala S sin ser miembro | `chat:error` y ack con `code: 'NOT_IN_ROOM'` |
| RT-2.2 | Usuario A hace `join-room` a S, luego emite `chat-message` a S | `{ ok: true, id: <msgId> }` |
| RT-2.3 | Usuario B (que no hizo join-room a S) emite `chat-message` a S | `chat:error` y ack con `code: 'NOT_IN_ROOM'` |

### RT-3 — Mensaje no vacío

| # | Escenario | Resultado esperado |
|---|-----------|-------------------|
| RT-3.1 | Usuario A emite `chat-message` con `texto: ""` | `chat:error` y ack con `code: 'EMPTY_MESSAGE'` |
| RT-3.2 | Usuario A emite `chat-message` con `texto: "   "` | `chat:error` y ack con `code: 'EMPTY_MESSAGE'` |
| RT-3.3 | Usuario A emite `chat-message` con `texto: "Hola"` | `{ ok: true, id: <msgId> }` |

### RT-4 — Mensajes solo a la misma sala

| # | Escenario | Resultado esperado |
|---|-----------|-------------------|
| RT-4.1 | Usuario A y B hacen `join-room` a sala S1. Usuario C hace `join-room` a sala S2. A envía mensaje a S1. | B recibe `chat:message` y su alias `chat-message`. C **no** recibe nada. |
| RT-4.2 | Usuario A y B en sala S1. A envía mensaje a S1. | B recibe el mensaje con `autorId == uidA`; A también lo recibe. |

### RT-5 — Presencia de entrada solo a miembros de la sala

| # | Escenario | Resultado esperado |
|---|-----------|-------------------|
| RT-5.1 | Usuario A hace `join-room` a S1. Luego Usuario B hace `join-room` a S1. | A recibe `room:user-joined` y `user-joined` de B. B recibe su ack/`room:joined`, no su propio evento de entrada. |
| RT-5.2 | Usuario A en S1, Usuario C en S2. C hace `join-room` a S2. | A **no** recibe eventos de entrada de C. |

### RT-6 — Presencia de salida solo a miembros de la sala

| # | Escenario | Resultado esperado |
|---|-----------|-------------------|
| RT-6.1 | Usuario A y B en sala S1. A hace `leave-room` de S1 y era su último socket allí. | B recibe `room:user-left` y `user-left` de A. |
| RT-6.2 | Usuario A y B en sala S1. A se desconecta (cerrar pestaña) y era su último socket allí. | B recibe `room:user-left` y `user-left` de A. |
| RT-6.3 | Usuario A en S1, Usuario C en S2. C hace `leave-room` de S2. | A **no** recibe eventos de salida de C. |

### RT-7 — WebRTC signaling solo al destino

| # | Escenario | Resultado esperado |
|---|-----------|-------------------|
| RT-7.1 | A y B están en la sala y en la llamada. A emite una oferta a `uidB`. | B recibe `webrtc-offer` con `fromUid: uidA`; A recibe ack `{ ok: true, roomId, targetUid: uidB }`. |
| RT-7.2 | A emite una oferta a un UID que no está en la llamada. | A recibe `call:error` y ack con `code: 'PEER_NOT_AVAILABLE'`. |

---

## 4. Códigos de error esperados en Socket.IO

| Canal/código | Significado | Contexto |
|--------|-------------|----------|
| `connect_error` | Handshake fallido; incluye `message` | Sin token o token inválido |
| `chat:error` / `NOT_IN_ROOM` | Socket sin membresía o fuera de la sala | `chat-message` sin membresía activa; ack incluye `error: 'NOT_IN_ROOM'` |
| `chat:error` / `EMPTY_MESSAGE` | Texto vacío tras `trim()` | Enviar `chat-message` vacío |
| `chat:error` / `ROOM_NOT_FOUND` | Sala inexistente | Enviar `chat-message` a sala inexistente |
| `chat:error` / `MESSAGE_SEND_FAILED` | No se pudo persistir/procesar el mensaje | Error interno |
| `room:error` / `ROOM_NOT_FOUND` | Sala inexistente | `join-room` a sala inexistente |
| `call:error` / `PEER_NOT_AVAILABLE` | Destinatario no está en la llamada | Señalización WebRTC a peer no disponible |

`chat:error` tiene `{ code, message, roomId }`; su ack es `{ ok: false, code, message, roomId, error: code }`. `room:error` y `call:error` usan ack `{ ok: false, code, message, roomId? }` según operación.

---

## 5. Cómo ejecutar las pruebas

Las pruebas automatizadas usan `node:test` y están en `test/`. Ejecuta desde `backend-realtime`:

```powershell
npm test
```

El script compila TypeScript y luego ejecuta `node --test`. Para compilar sin ejecutar las pruebas:

```powershell
npm run build
```

Las siguientes pruebas manuales requieren clientes Socket.IO autenticados; no se añade `socket.io-client` como dependencia:

### Opción A: Pruebas manuales con dos navegadores (recomendado para validación inicial)

1. Levantar el servidor: `cd backend-realtime && npm run dev`
2. Abrir dos pestañas del navegador en `http://localhost:3002` (o cualquier cliente Socket.IO)
3. En cada pestaña, obtener un `idToken` de Firebase Auth (usuario A y usuario B)
4. Conectar cada cliente con `io(url, { auth: { token } })`
5. Ejecutar los escenarios de la matriz anterior usando la consola del navegador

Ejemplo de prueba RT-2 en consola del navegador (Usuario B no miembro):
```javascript
const socketB = io('http://localhost:3002', { auth: { token: tokenB } });
socketB.on('connect', () => {
  socketB.emit('chat-message', { roomId: 'sala-A', texto: 'Hola' }, (res) => {
    console.log('Respuesta:', res); // Esperado: { ok: false, code: 'NOT_IN_ROOM', message, roomId, error: 'NOT_IN_ROOM' }
  });
});
```

---

## 6. Análisis de cobertura de propiedad

| Propiedad | Estado | Evidencia en código |
|-----------|--------|---------------------|
| RT-1 — Solo usuarios autenticados conectan | ✅ Implementada | Middleware `io.use` verifica Firebase ID token |
| RT-2 — Mensaje solo si es miembro | ✅ Implementada | `sendMessage` verifica membresía y socket en sala |
| RT-3 — Mensaje no vacío | ✅ Implementada | `getText` recorta y rechaza el texto vacío |
| RT-4 — Mensajes solo a la misma sala | ✅ Implementada | `io.to(roomId)` emite los dos nombres del evento |
| RT-5 — Presencia entrada solo a sala | ✅ Implementada | `socket.to(roomId)` emite presencia a otros sockets |
| RT-6 — Presencia salida solo a sala | ✅ Implementada | La última conexión del UID activa la salida |
| RT-7 — WebRTC solo al destino | ✅ Implementada | La llamada resuelve y usa el `socketId` activo del destinatario |
| RT-8 — Unirse a sala inexistente | ✅ Implementada | `joinRoom` valida el documento de sala antes de unir |

**Conclusión:** El comportamiento actual del servidor implementa RT-1 a RT-8. La matriz describe escenarios manuales pendientes de ejecución con clientes autenticados; no representa una prueba de integración ya ejecutada. Los eventos heredados siguen disponibles como aliases; para el contrato y formatos exactos de todos los eventos, consulta `docs/EVENTOS_TIEMPO_REAL.md`.

---

## US-14 — Escenarios manuales de compartir pantalla

Ejecutar con dos clientes autenticados en la misma sala Socket.IO y ambos dentro de la llamada. Los acks se reciben en el callback del evento emitido.

1. **Inicio:** A emite `screen:start` con `{ roomId }`. A recibe `{ ok: true, roomId }`; B recibe `screen:started` con `{ roomId, uid: uidA, nombre }`.
2. **Inicio idempotente:** A repite `screen:start`. Recibe ack exitoso; B no recibe otro `screen:started`.
3. **Sala ocupada:** B emite `screen:start`. B recibe `call:error` y ack `{ ok: false, code: 'SCREEN_BUSY', message, roomId }`; A no recibe evento de inicio.
4. **Parada explícita:** A emite `screen:stop`. A recibe ack exitoso; B recibe `screen:stopped` con `motivo: 'stopped'`. Si A repite `screen:stop`, recibe ack exitoso y B no recibe otro evento.
5. **Payload y membresía:** emitir `screen:start` o `screen:stop` con `roomId` ausente/no string debe producir `INVALID_PAYLOAD`. Desde un socket que no está en la sala se espera `NOT_IN_ROOM`; desde la sala pero fuera de la llamada, `NOT_IN_CALL`.
6. **Rate limit previo a validación:** con una conexión limpia, emitir más de 30 operaciones de pantalla en 10 segundos, incluyendo payloads inválidos. Las primeras 30 consumen límite; la siguiente recibe `RATE_LIMITED` por `call:error` y ack, antes de `INVALID_PAYLOAD`.
7. **Salida de llamada/sala:** A inicia compartir y luego emite `call:leave`, o sale de la sala con `room:leave`. B recibe una sola parada con `motivo: 'left'`.
8. **Desconexión:** A inicia compartir y se desconecta. B recibe `screen:stopped` con `motivo: 'disconnected'`.
9. **Expulsión:** A inicia compartir y el anfitrión lo expulsa. Los participantes restantes reciben `screen:stopped` con `motivo: 'kicked'`.
10. **Reemplazo:** A inicia compartir y conecta una segunda conexión del mismo UID a la llamada. La anterior recibe `call:replaced`; B recibe parada con `motivo: 'replaced'`. El ack de `call:join` nuevo tiene `presenting: null`; si A sigue compartiendo, debe emitir `screen:start` otra vez.
11. **Entrada tardía:** mientras A presenta, C entra a la llamada. El ack de `call:join` de C incluye `presenting: { uid: uidA, nombre }`.
12. **Eliminación de sala:** si la sala se elimina durante una presentación, los clientes reciben `room:deleted`; no se espera `screen:stopped`.

## S5-C08 — Prueba de estabilidad en producción (10 minutos)

Realizar después del despliegue en Render con cuatro usuarios de prueba y, para validar conectividad entre redes, clientes en al menos dos redes distintas. Configurar TURN antes de la prueba si las redes lo requieren. Mantener el servicio realtime en una sola instancia mientras su estado de llamada y presentación se guarde en memoria.

1. Abrir la sala con dos usuarios, iniciar la llamada y comprobar que el audio/video funciona en ambos sentidos.
2. Iniciar un cronómetro de diez minutos. Durante la sesión, alternar micrófono y cámara varias veces; los demás deben ver cada cambio y no recibir una emisión duplicada cuando el estado no cambia.
3. Mientras la llamada continúa, hacer que un tercer y luego un cuarto usuario entren tarde. Sus acknowledgements de `call:join` deben mostrar el estado actual de cada peer.
4. Iniciar pantalla compartida; comprobar que un segundo usuario recibe `SCREEN_BUSY`. Detener la primera presentación y permitir que el segundo usuario inicie la suya.
5. Reemplazar una conexión de un usuario de prueba. La conexión anterior recibe `call:replaced`; la nueva debe volver a unirse y enviar sus estados actuales en `call:join`, y volver a enviar `screen:start` si sigue presentando.
6. Durante los diez minutos, revisar `/health` de ambos servicios y que no haya desconexiones inesperadas. Al finalizar, cada cliente debe poder salir y volver a entrar sin quedar presencia ni presentador obsoletos.

**Aprobado:** los cuatro usuarios permanecen en la llamada durante los diez minutos, las señales de medios/pantalla llegan a los participantes correctos, solo existe un presentador a la vez y ambos health checks responden correctamente. `SCREEN_BUSY` es el único error esperado al intentar iniciar una segunda presentación simultánea.

## US-15 — Escenarios manuales de moderación de medios

Preparar una sala con un anfitrión y dos participantes autenticados; todos deben estar en la sala Socket.IO y en la llamada. Escuchar `media:state-changed`, `media:forced-off` y `call:error` en los clientes correspondientes.

1. **Apagar micrófono:** el anfitrión emite `media:force-off` `{ roomId, targetUid, medios: 'audio' }`. Recibe ack `{ ok: true, roomId, targetUid, audio: false, video }`; la sala recibe `media:state-changed` con el UID objetivo y `audio: false`; solo el socket activo objetivo recibe `media:forced-off` `{ roomId, byUid, medios: 'audio' }` y detiene su pista de micrófono.
2. **Apagar cámara:** repetir con `medios: 'video'`; se actualiza `video: false`, y el cliente objetivo detiene la pista de cámara.
3. **Apagar ambos:** repetir con `medios: 'ambos'`; `audio` y `video` quedan falsos y el cliente objetivo detiene micrófono y cámara.
4. **No anfitrión:** un participante llama `media:force-off` con datos válidos. Solo su socket recibe `call:error` y ack `{ ok: false, code: 'FORBIDDEN', message, roomId }`; no cambia el peer ni se emite evento de estado.
5. **Objetivo fuera de llamada:** el anfitrión intenta moderar a un UID que ya no está en la llamada. Recibe `PEER_NOT_AVAILABLE` por `call:error` y ack; no se emite evento de estado.
6. **Idempotencia:** apagar nuevamente un medio que ya está en falso devuelve ack exitoso con el estado actual. No se emiten `media:state-changed` ni `media:forced-off` adicionales.
7. **Entrada tardía:** después del apagado, un nuevo participante ejecuta `call:join`; el `Peer` del objetivo en `peers` refleja el medio apagado.
8. **Rate limit:** emitir más de 30 operaciones de llamada/pantalla/medios dentro de 10 segundos desde el anfitrión, incluyendo `media:force-off`. La operación sobre el límite obtiene `RATE_LIMITED` antes de validarse el payload.
9. **Presentación activa:** si el objetivo presenta y se fuerza `video`, la llamada conserva la presentación: no se emite `screen:stopped`. Verificar que el cliente detiene la cámara sin detener la pista de pantalla.
