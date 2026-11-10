# NotArca 2.0 — Subproyecto 1: Clientes en Google Sheets y VEPs en Google Drive

**Fecha:** 2026-11-10
**Estado:** Diseño aprobado en conversación, pendiente de revisión de la spec escrita.

---

## 1. Contexto y objetivo

NotArca lee hoy los clientes desde `clientes.xlsx` / `autonomos.xlsx` en la
carpeta de datos local de cada máquina. Si el usuario trabaja en dos equipos
(PC y notebook), cada uno tiene su propio Excel y se desincronizan: una clave
fiscal actualizada en un equipo no llega al otro.

**Objetivo:** que haya una única fuente de verdad en la nube para los datos de
clientes y que los VEPs descargados queden archivados en la nube, ordenados por
mes. Así cualquier equipo conectado ve siempre los datos actualizados.

**Criterio de éxito principal:** el usuario cambia una clave fiscal en Google
Sheets (desde cualquier dispositivo). La próxima corrida, en cualquier equipo
conectado, usa la clave nueva sin pasos manuales.

### Lo que forma parte de "NotArca 2.0" (visión completa)

NotArca 2.0 es la evolución de la app actual, en el mismo repo y la misma app
Electron. No es un proyecto nuevo. Se divide en tres subproyectos, cada uno con
su propia spec, plan e implementación:

1. **Google Sheets + Drive** ← *esta spec*
2. **VEPs de meses atrasados** (ver §9, solo se registran las decisiones ya tomadas)
3. **Scraping más rápido** (ver §9)

---

## 2. Decisiones tomadas

| Tema | Decisión |
|---|---|
| Usuarios de la conexión a Google | Primero solo la cuenta del usuario. El diseño queda preparado para que después cada estudio cliente conecte su propia cuenta. |
| Seguridad de claves | Claves visibles en una planilla privada (compartida solo con la cuenta del usuario, con verificación en dos pasos recomendada). Sin cifrado por ahora. |
| Claves inválidas | Se reemplaza la detección por "letra roja" con una columna **Estado clave** que NotArca mantiene. |
| Forma de integración | NotArca lee y escribe directamente con las APIs de Google (no se sincroniza un .xlsx vía Drive para escritorio ni hay sincronización bidireccional Excel↔Sheets). |
| Canal de envío | Solo WhatsApp. El envío por mail queda fuera de alcance. |
| Carpeta de Drive de cada VEP | La del **período del VEP**, no la del mes de la corrida. |

---

## 3. Arquitectura

El resto de NotArca (ARCA, WhatsApp, panel) no debe enterarse de dónde vienen
los clientes. Todo el acceso pasa por una "fuente de clientes".

### Módulos nuevos

| Archivo | Responsabilidad | Depende de |
|---|---|---|
| `src/google/auth.js` | Flujo OAuth "Conectar con Google" para app de escritorio (loopback en `localhost`). Guarda y refresca el token en `data/google_token.json`. Expone `estaConectado()`, `conectar()`, `desconectar()` y `obtenerCliente()`. | `googleapis` |
| `src/google/sheets.js` | Busca la planilla de NotArca, lee las hojas **Monotributo** y **Autónomos** y devuelve clientes con el **mismo formato** que `leerClientes()` hoy. Escribe Estado clave, Último chequeo y la huella en lotes. | `auth.js` |
| `src/google/drive.js` | Crea o encuentra las carpetas `NotArca/AAAA-MM/<Tipo>/` y sube o reemplaza PDFs. Incluye la cola de subidas con persistencia de pendientes. | `auth.js` |
| `src/google/migrar.js` | Crea la planilla desde los Excel locales (una sola vez). | `sheets.js`, `exceljs` |
| `src/clientes.js` | Fuente de clientes: elige Sheets, copia en caché o Excel, y expone `leerMonotributistas()`, `leerAutonomos()` y `marcarEstadoClave()`. | `google/sheets.js`, `excel.js` |

Las funciones de lógica pura (mapeo de encabezados, reglas de filas, huella,
nombres de archivo y carpeta) van en módulos separados de las llamadas de red,
para poder testearlas sin Google.

### Permisos de Google (scopes)

- **Solo `https://www.googleapis.com/auth/drive.file`**: acceso únicamente a los
  archivos que crea NotArca. Alcanza para usar Sheets API y Drive API sobre la
  planilla y las carpetas creadas por la app. Es un scope no sensible, lo que
  simplifica la verificación de Google cuando se distribuya a estudios.
- Consecuencia: **la planilla debe crearla NotArca** (botón "Migrar"). Una planilla
  creada a mano por el usuario no sería visible para la app.

### Descubrimiento de la planilla en otro equipo

Al crearla, la planilla y la carpeta raíz `NotArca` se marcan con `appProperties`
(`notarca: "clientes"` / `notarca: "root"`). En un segundo equipo conectado a la
misma cuenta, NotArca las encuentra con `files.list` filtrando por esas
propiedades. Como `drive.file` es por usuario y por app, no por equipo, los
archivos son visibles. No hace falta copiar links ni IDs. El ID encontrado se
guarda en `data/config.json` (`google.spreadsheetId`, `google.rootFolderId`).
Si hubiera más de una planilla, se usa la creada más recientemente y se muestra
un aviso.

### Credenciales OAuth de la app

El client ID / secret de tipo "Desktop app" se crea en un proyecto de Google
Cloud del usuario y se lee de `data/google_oauth_client.json` (no versionado).
Mientras la app esté en modo "testing" en Google Cloud, solo funcionan las
cuentas agregadas como testers, lo que alcanza para la etapa 1 (solo el
usuario). La verificación de la app queda para cuando se distribuya a estudios.

### Cambios en código existente

- `src/server.js`:
  - Todas las rutas usan `src/clientes.js` en lugar de `leerClientes()` directo.
  - **Corrección incluida:** las rutas de autónomos (`/api/autonomos`,
    `/api/whatsapp-autonomos`, `/api/full-autonomos`) hoy leen `leerClientes()`
    en vez de `leerAutonomos()`. Pasan a leer la hoja Autónomos.
  - Rutas nuevas: `GET /api/google/estado`, `POST /api/google/conectar`,
    `POST /api/google/desconectar`, `POST /api/google/migrar`,
    `POST /api/google/reintentar-subidas`.
- `public/index.html`: tarjeta **"Google"** con el estado (conectado / no
  conectado / usando copia del…), link a la planilla, contador de Drive
  ("42/45 subidos, 3 pendientes") y los botones Conectar, Migrar, Reintentar
  subidas y Reconectar.
- `src/arca.js` / `src/autonomos.js`: después de guardar cada PDF, lo encolan
  para subirlo a Drive. Cuando el login falla por clave incorrecta, llaman a
  `marcarEstadoClave(cuit, 'No funciona')`. Cuando el login funciona, la marcan
  como `OK`.
- `src/excel.js`: queda como lector del modo Excel y de la migración. Sin cambios
  de comportamiento.
- `.gitignore`: agregar `google_token.json`, `google_oauth_client.json`,
  `clientes_cache.json`, `drive_pendientes.json` y `sheets_pendientes.json` (ya están cubiertos por
  `data/`, pero se agregan explícitamente por las dudas).
- `package.json`: dependencia `googleapis` y script `"test": "node --test"`.

---

## 4. La planilla

Una planilla **"NotArca – Clientes"** con dos hojas: **Monotributo** y
**Autónomos**. Las dos tienen las mismas columnas:

| Columna | Quién la escribe | Formato |
|---|---|---|
| Nombre | Usuario | Texto |
| CUIT | Usuario | Texto plano (evita notación científica) |
| Clave Fiscal | Usuario | Texto |
| Teléfono | Usuario | Texto plano (conserva el `+`) |
| Método de Pago | Usuario | Desplegable: QR, Pagar, PagoMisCuentas, Interbanking, XN Group |
| Estado clave | NotArca (el usuario puede editarla) | Desplegable: `OK` / `No funciona` / `Sin verificar`. `No funciona` se pinta en rojo con formato condicional. |
| Último chequeo | NotArca | Fecha y hora (`dd/mm/aaaa hh:mm`) |
| _huella | NotArca | Columna **oculta** (ver abajo) |

### Reglas

- **NotArca solo escribe** Estado clave, Último chequeo y _huella. Nunca modifica
  las columnas del usuario.
- Los encabezados se reconocen con los mismos alias que `src/excel.js` (sin
  acentos ni mayúsculas, "Clave AFIP", "Tel", etc.). El orden de las columnas es
  libre. Si faltan CUIT o Clave Fiscal, la lectura da un error claro. Si faltan
  las columnas de NotArca, se agregan al final.
- Filas sin datos, o con CUIT de menos de 8 dígitos, se ignoran (como hoy).
- Un cliente se **saltea** si la clave está vacía, si el CUIT está vacío o si su
  estado es `No funciona` y la clave **no cambió** desde que falló.
- El método de pago se normaliza con `normalizarMetodoPago()` existente.

### Huella de clave (reintento automático tras corregir)

- Cuando un login falla por clave incorrecta, NotArca guarda en `_huella` los
  primeros 12 caracteres hex de `sha256(CUIT + ":" + clave)`. Nunca guarda la
  clave en sí.
- Al leer: si el estado es `No funciona` y la huella de la clave actual **no
  coincide** con `_huella`, el cliente se procesa igual (la clave fue
  corregida). Si el login funciona, el estado pasa a `OK` y `_huella` se vacía.
- Si el usuario pone `Sin verificar` u `OK` a mano, se procesa normalmente.

### Escrituras

- Las escrituras se acumulan y se mandan en un único `spreadsheets.values.batchUpdate`
  al terminar cada cliente (no una llamada por celda).
- La fila se identifica por **CUIT** releyendo la columna antes de escribir, no
  por número de fila fijo, porque el usuario puede haber ordenado o insertado
  filas durante la corrida.
- Ante un error 429 o 5xx se reintenta con backoff exponencial (1s, 2s, 4s,
  máximo 4 intentos). Si sigue fallando, la escritura va a pendientes (ver §6).

### Migración desde Excel

- Botón **"Migrar mi Excel a Google Sheets"**, disponible solo si está conectado
  y todavía no existe una planilla de NotArca.
- Copia `clientes*.xlsx` → hoja Monotributo y `autonomos*.xlsx` → hoja Autónomos,
  usando el mismo `elegirExcel()` de hoy.
- Las claves en **rojo** pasan como `No funciona` (con su huella). Las demás pasan
  como `Sin verificar`.
- Crea los desplegables, el formato condicional y oculta `_huella`.
- Los Excel originales se renombran a `*_migrado.xlsx` (no se borran).
- **Advertencia en el panel antes de migrar:** "Migrá desde el equipo que tenga
  el Excel más actualizado. NotArca no fusiona Excels de distintos equipos."

---

## 5. Google Drive

### Estructura

```
NotArca/
  AAAA-MM/                       ← período del VEP
    Monotributo/
    Autónomos/
```

- **La carpeta es siempre la del período del VEP**, no la del mes de la corrida.
- Nombre del archivo:
  - VEP normal: `Nombre - CUIT - MM-AAAA.pdf`
  - VEP atrasado (subproyecto 2): `Nombre - CUIT - MM-AAAA (atrasado, gen MM-AAAA).pdf`,
    donde el segundo MM-AAAA es el mes en que se generó.
- Los caracteres inválidos en el nombre (`/ \ : * ? " < > |`) se reemplazan por `-`.
- Si ya existe un archivo con el mismo nombre en esa carpeta, se **reemplaza su
  contenido** (`files.update`), sin duplicar.
- Las carpetas se crean cuando hacen falta y sus IDs se cachean en memoria
  durante la corrida.
- La copia local en `veps_descargados/` / `autonomos_descargados/` se mantiene,
  porque WhatsApp Web necesita el archivo local.

### Cola de subidas

- `arca.js` / `autonomos.js` encolan `{ rutaLocal, cuit, nombre, tipo, periodo, atrasadoGen? }`
  y siguen con el próximo cliente sin esperar.
- La cola sube de a un archivo por vez, en segundo plano.
- Si una subida falla después de los reintentos, se agrega a
  `data/drive_pendientes.json`. Los pendientes se reintentan al final de cada
  corrida, al iniciar NotArca y con el botón "Reintentar subidas".
- Si el archivo local ya no existe al reintentar, se descarta el pendiente y se
  registra en el log.
- El panel muestra el contador de subidos, pendientes y errores por SSE (el
  mismo canal de logs que existe hoy).

---

## 6. Manejo de errores y modo sin conexión

| Situación | Comportamiento |
|---|---|
| Conectado y Google responde | Lee la planilla y actualiza `data/clientes_cache.json` (con fecha de lectura). |
| Conectado pero Google no responde o no hay internet | Usa `clientes_cache.json` y muestra el aviso: *"Usando copia del dd/mm hh:mm – puede no tener los últimos cambios"*. |
| Token vencido o revocado | Estado "Reconectar Google" en el panel. Mientras tanto usa la copia en caché. |
| Nunca se conectó (o se desconectó) | Usa el Excel local como hoy (modo compatibilidad). |
| Conectado, sin copia y sin acceso a Google | Error claro en el panel. No corre. |
| Falla una escritura de Estado clave | Se guarda en `data/sheets_pendientes.json` y se reintenta junto con las subidas pendientes. No corta la corrida. |
| Falla una subida a Drive | Va a `drive_pendientes.json` (ver §5). |

- `clientes_cache.json` contiene claves, igual que hoy las contiene el Excel
  local. No empeora la situación actual. Se documenta en el README.
- **Fuera de alcance:** impedir que dos equipos corran VEPs al mismo tiempo. Se
  documenta como regla de uso ("correr desde un equipo a la vez").
- **Fuera de alcance:** sincronizar `logs/audit.json` (registro de envíos) entre
  equipos. Queda como posible mejora futura (hoja "Envíos").

---

## 7. Tests

### Automáticos (`npm test` → `node --test`, sin dependencias nuevas)

Usan un cliente de Google falso (objeto en memoria con la misma interfaz que el
wrapper de `googleapis`). No tocan red, Google ni ARCA.

| Área | Casos |
|---|---|
| Mapeo de encabezados | Alias ("Clave AFIP", "Tel", con o sin acentos), orden libre, faltan CUIT o Clave → error claro, faltan columnas de NotArca → se agregan |
| Reglas de filas | Fila vacía y CUIT < 8 dígitos se ignoran; clave vacía se saltea; método de pago normalizado |
| Huella | `No funciona` con clave sin cambios → se saltea; clave corregida → se procesa; login OK → estado `OK` y huella vacía |
| Nombres y carpetas | VEP 11/2026 → `2026-11/Monotributo/Nombre - CUIT - 11-2026.pdf`; atrasado 10/2026 generado en 11/2026 → `2026-10/Monotributo/... (atrasado, gen 11-2026).pdf`; caracteres inválidos saneados |
| Drive | Archivo existente → `update`, no `create`; carpetas faltantes se crean una sola vez |
| Cola de subidas | Falla → queda en pendientes; reintento OK → sale de pendientes; archivo local borrado → se descarta |
| Fuente de clientes | Google OK → lee y cachea; Google caído → copia + aviso con fecha; sin conexión ni copia → Excel |
| Escrituras | Se identifica la fila por CUIT aunque las filas se hayan reordenado; las escrituras se agrupan en lote |
| Migración | Excel generado en el test con una clave en rojo → `No funciona` con huella; resto `Sin verificar`; Excel renombrado a `_migrado` |

### Checklist de aceptación manual (cuenta real del usuario)

1. PC: Conectar con Google → Migrar mi Excel → aparece "NotArca – Clientes" en Drive.
2. Notebook: Conectar con Google → encuentra la misma planilla sola.
3. Cambiar una clave en Sheets desde el celular → correr en la notebook → usa la clave nueva. **(criterio de éxito principal)**
4. Corrida real de 2 o 3 clientes → los PDFs aparecen en `NotArca/AAAA-MM/Monotributo/` y Estado clave queda en `OK`.
5. Poner una clave incorrecta → queda `No funciona` en rojo → corregirla → la siguiente corrida la reintenta y queda `OK`.
6. Sin wifi → la corrida usa la copia con el aviso; al volver la conexión, "Reintentar subidas" sube los pendientes.

El scraping de ARCA sigue sin tests automáticos.

---

## 8. Fuera de alcance de este subproyecto

- Envío por mail (decidido: solo WhatsApp).
- Cifrado de claves (decidido: opción A; se reevalúa al distribuir a estudios).
- Conexión de Google por estudio y verificación de la app en Google (etapa posterior; el diseño ya lo permite).
- Sincronización del registro de envíos entre equipos.
- Bloqueo de corridas simultáneas en dos equipos.

---

## 9. Decisiones ya tomadas para los subproyectos siguientes

Se registran acá para que no se pierdan. Cada uno tendrá su propia spec.

### Subproyecto 2: VEPs de meses atrasados

- Hoy NotArca ya detecta períodos anteriores adeudados (`deudasAnteriores` en
  `src/arcaObligaciones.js`) y solo genera un aviso de texto.
- **Flujo acordado (opción A):** primero se procesan todos los VEPs del mes
  actual. Al terminar, el panel lista los clientes con meses adeudados (por
  ejemplo, "Fulano debe 09/2026 y 10/2026") con casillas. El usuario tilda y
  aprieta "Generar y enviar".
- Se genera **un VEP separado por cada mes** adeudado (nunca varios meses en el
  mismo VEP) y se envía por WhatsApp aparte.
- Cada VEP atrasado se sube a Drive en la carpeta **de su período**, con el sufijo
  `(atrasado, gen MM-AAAA)` (ver §5).
- A confirmar en su spec: si se incluyen intereses (supuesto actual: solo
  obligaciones, sin intereses, igual que el aviso existente).

### Subproyecto 3: Scraping más rápido

- Hoy los clientes se procesan en serie y se abren dos navegadores visibles.
- Ideas a evaluar: procesar varios clientes en paralelo (varios contextos de
  Playwright), reemplazar esperas fijas (`sleep`) por esperas a condiciones y
  reutilizar navegadores.
- Para grabar flujos nuevos de ARCA, el usuario puede usar `npx playwright codegen`
  en su PC y compartir el código generado.
