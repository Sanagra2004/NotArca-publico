# NotArca 2.0 — Google Sheets + Drive: plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Que NotArca lea clientes y claves desde una planilla de Google Sheets compartida entre equipos, y suba cada VEP a Google Drive en la carpeta de su período.

**Architecture:** Una capa delgada `src/google/api.js` envuelve `googleapis` detrás de una interfaz chica (drive + sheets) que los tests reemplazan por un fake en memoria. Encima viven módulos con lógica pura (`formatoClientes`, `rutasDrive`) y módulos con estado (`sheets`, `drive`, `migrar`). `src/clientes.js` elige la fuente (Sheets → caché → Excel). `arca.js` y `autonomos.js` no conocen Google: reciben un hook `onResultado` que el servidor conecta con Sheets y Drive.

**Tech Stack:** Node ≥ 18 (CommonJS), `googleapis`, `exceljs` (ya instalado), Express, runner `node:test` + `node:assert/strict`.

**Spec:** `docs/superpowers/specs/2026-11-10-google-sync-design.md`

## Global Constraints

- Único scope OAuth: `https://www.googleapis.com/auth/drive.file`.
- Nombre de la planilla: `NotArca – Clientes` (con guion largo). Hojas: `Monotributo` y `Autónomos` (con tilde).
- Columnas que agrega NotArca, en este orden al final: `Estado clave`, `Último chequeo`, `_huella` (esta última oculta).
- Valores de Estado clave: exactamente `OK`, `No funciona`, `Sin verificar`.
- Métodos de pago del desplegable: `QR`, `Pagar`, `PagoMisCuentas`, `Interbanking`, `XN Group`.
- Formato de Último chequeo: `dd/mm/aaaa hh:mm` (hora local).
- Huella: primeros 12 caracteres hex de `sha256(cuitSoloDigitos + ":" + clave)`. La clave nunca se escribe fuera de su columna.
- `appProperties`: planilla `{ notarca: "clientes" }`, carpeta raíz `{ notarca: "root" }`. Carpeta raíz llamada `NotArca`.
- Ruta en Drive: `NotArca/AAAA-MM/<Monotributo|Autónomos>/`. AAAA-MM es **el período del VEP**.
- Archivo normal: `Nombre - CUIT - MM-AAAA.pdf`. Atrasado: `Nombre - CUIT - MM-AAAA (atrasado, gen MM-AAAA).pdf`. Se reemplazan `/ \ : * ? " < > |` por `-`.
- Archivos en `data/` (vía `config.DATA_DIR`): `google_token.json`, `google_oauth_client.json`, `clientes_cache.json`, `drive_pendientes.json`, `sheets_pendientes.json`. IDs encontrados en `config.json` bajo `google.spreadsheetId` / `google.rootFolderId`.
- Reintentos ante 429/5xx: backoff 1s, 2s, 4s, 8s (4 intentos), luego a pendientes.
- Texto del aviso de caché: `Usando copia del dd/mm hh:mm – puede no tener los últimos cambios`.
- Los módulos de lógica no hacen `require('./config')` (tiene efectos al cargarse). Reciben rutas y dependencias por parámetro. Solo `server.js` y `src/google/index.js` leen `config`.
- Estado clave según resultado de ARCA: `claveEquivocada` → `No funciona` + huella; `ok` / `yaPago` / `metodoNoEncontrado` → `OK` + huella vacía; `cambioClave` → solo Último chequeo; `error` / `saltado` → no se escribe nada.
- Período de un VEP normal = mes y año de la corrida (igual que `periodoActual` en `src/arca.js`).
- Todo texto visible al usuario, en español.

## Review Focus

1. **CUIT con guiones en la planilla** (`20-12345678-9`) frente a CUIT sin guiones del resultado de ARCA → la búsqueda de la fila compara solo dígitos. Test en Task 4.
2. **CUIT duplicado en la planilla** → se escribe en la primera fila que coincide y se loguea un aviso, sin romper. Test en Task 4.
3. **`clientes_cache.json` corrupto o a medio escribir** (corte de luz) → se trata como "sin copia", sin crashear; la caché se escribe en un archivo temporal y se renombra. Tests en Task 6.
4. **Permiso de Google revocado a mitad de corrida** → las subidas y escrituras que fallan van a pendientes y la corrida de ARCA sigue. Tests en Tasks 5 y 6.
5. **Nombre vacío o con caracteres raros** (`Pérez / Hnos.`, sin nombre) → archivo saneado; si no hay nombre se usa el CUIT. Test en Task 2.

---

## Estructura de archivos

| Archivo | Responsabilidad |
|---|---|
| `src/formatoClientes.js` (nuevo) | Alias de encabezados, `normalizarMetodoPago`, armado de un cliente a partir de una fila, huella y decisión de saltear. Lógica pura compartida por Excel y Sheets. |
| `src/excel.js` (modificar) | Pasa a importar alias y normalización de `formatoClientes.js`. Mismo comportamiento. |
| `src/google/rutasDrive.js` (nuevo) | Lógica pura: período → carpeta, nombre de archivo, saneado. |
| `src/google/api.js` (nuevo) | Único archivo que llama a `googleapis`. Interfaz `GoogleApi` (ver Task 3). |
| `src/google/auth.js` (nuevo) | OAuth de escritorio con loopback y persistencia del token. |
| `src/google/sheets.js` (nuevo) | Buscar la planilla, leer una hoja como clientes y escribir estados en lote. |
| `src/google/drive.js` (nuevo) | Carpetas, subir o reemplazar PDF y cola de subidas con pendientes. |
| `src/google/migrar.js` (nuevo) | Crear la planilla desde los Excel. |
| `src/google/index.js` (nuevo) | Arma todo con `config` y expone una única instancia a `server.js`. |
| `src/clientes.js` (nuevo) | Fuente de clientes: Sheets, caché o Excel, más `marcarResultado`. |
| `src/arca.js`, `src/autonomos.js` (modificar) | Parámetro opcional `hooks.onResultado`. |
| `src/server.js` (modificar) | Usar la fuente nueva, rutas `/api/google/*` y corrección de las rutas de autónomos. |
| `public/index.html` (modificar) | Tarjeta "Google". |
| `test/helpers/fakeGoogle.js` (nuevo) | Fake en memoria de `GoogleApi`. |
| `test/*.test.js` (nuevos) | Tests por módulo. |
| `docs/GOOGLE_SETUP.md` (nuevo) | Pasos de Google Cloud y checklist de aceptación. |

---

### Task 1: Formato de clientes compartido + infraestructura de tests

**Files:**
- Create: `src/formatoClientes.js`, `test/formatoClientes.test.js`
- Modify: `src/excel.js` (sacar `ALIAS`, `norm`, `normalizarMetodoPago` y usar los de `formatoClientes`), `package.json` (`"test": "node --test test/"`)

**Interfaces:**
- Produces:
  - `ALIAS: Record<string,string>`. Se mueve tal cual desde `excel.js`. `norm(s): string`.
  - `normalizarMetodoPago(valor): string`. Se mueve tal cual. `excel.js` lo sigue reexportando.
  - `mapearEncabezados(fila: string[]): { idx: Record<campo, number /*0-based*/>, faltantesNotarca: string[] }`. `campo` ∈ `Nombre`, `CUIT`, `Clave Fiscal`, `Teléfono`, `Método de Pago`, `Estado clave`, `Último chequeo`, `_huella`. Tira `Error('No se encontro la columna "CUIT"...')` igual que hoy si falta CUIT o Clave Fiscal.
  - `huellaClave(cuit: string, clave: string): string`, con 12 hex.
  - `soloDigitos(cuit): string`.
  - `armarCliente(valores: Record<campo,string>, fila: number): Cliente | null`. Devuelve `null` si la fila está vacía o el CUIT tiene menos de 8 dígitos. `Cliente` = la forma actual de `leerClientes()` (`Nombre`, `CUIT`, `Clave Fiscal`, `Teléfono`, `Método de Pago`, `_fila`, `_claveRoja`, `_saltar`, `_razonesSaltar`, `_sinTelefono`) más `_estadoClave`, `_huella`. `_claveRoja` = `true` cuando el cliente se saltea por `No funciona`, así el UI actual lo sigue mostrando como hoy.

- [ ] **Step 1: Escribir los tests que fallan**

```js
// test/formatoClientes.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const f = require('../src/formatoClientes');

test('mapea alias y orden libre', () => {
  const { idx, faltantesNotarca } = f.mapearEncabezados(['Tel', 'Clave AFIP', 'Contribuyente', 'CUIT']);
  assert.deepEqual([idx['Teléfono'], idx['Clave Fiscal'], idx['Nombre'], idx['CUIT']], [0, 1, 2, 3]);
  assert.deepEqual(faltantesNotarca, ['Estado clave', 'Último chequeo', '_huella']);
});
test('falta CUIT -> error claro', () => {
  assert.throws(() => f.mapearEncabezados(['Nombre', 'Clave']), /columna "CUIT"/);
});
test('huella: 12 hex, ignora guiones del CUIT', () => {
  assert.match(f.huellaClave('20123456789', 'abc'), /^[0-9a-f]{12}$/);
  assert.equal(f.huellaClave('20-12345678-9', 'abc'), f.huellaClave('20123456789', 'abc'));
});
test('fila con CUIT corto -> null', () => {
  assert.equal(f.armarCliente({ CUIT: '123', 'Clave Fiscal': 'x' }, 2), null);
});
test('No funciona con misma clave -> se saltea', () => {
  const v = { CUIT: '20123456789', 'Clave Fiscal': 'vieja', 'Estado clave': 'No funciona', _huella: f.huellaClave('20123456789', 'vieja') };
  const c = f.armarCliente(v, 2);
  assert.equal(c._saltar, true);
  assert.ok(c._razonesSaltar.some(r => /no funciona/i.test(r)));
});
test('No funciona con clave corregida -> se procesa', () => {
  const v = { CUIT: '20123456789', 'Clave Fiscal': 'nueva', 'Estado clave': 'No funciona', _huella: f.huellaClave('20123456789', 'vieja') };
  assert.equal(f.armarCliente(v, 2)._saltar, false);
});
test('método de pago normalizado y clave vacía saltea', () => {
  const c = f.armarCliente({ CUIT: '20123456789', 'Clave Fiscal': '', 'Método de Pago': 'banelco' }, 3);
  assert.equal(c['Método de Pago'], 'PagoMisCuentas');
  assert.equal(c._saltar, true);
});
```

- [ ] **Step 2: Correr y ver que falla**

Run: `npm install && npm test`
Expected: FAIL con `Cannot find module '../src/formatoClientes'`.

- [ ] **Step 3: Implementar `src/formatoClientes.js` y hacer que `excel.js` lo use**

Al `ALIAS` existente se le suman `estado clave → Estado clave`, `ultimo chequeo → Último chequeo` y `_huella → _huella`. Las razones para saltear mantienen los textos actuales (`clave vacia`, `CUIT vacio`) y suman `clave marcada como No funciona (sin cambios)`.

- [ ] **Step 4: Correr tests y comprobar que `excel.js` sigue cargando**

Run: `npm test && node -e "require('./src/excel')"`
Expected: todos PASS y sin errores.

- [ ] **Step 5: Commit**

```bash
git add src/formatoClientes.js src/excel.js test/formatoClientes.test.js package.json package-lock.json
git commit -m "refactor: extraer formato de clientes compartido y agregar npm test"
```

---

### Task 2: Rutas y nombres en Drive (lógica pura)

**Files:**
- Create: `src/google/rutasDrive.js`, `test/rutasDrive.test.js`

**Interfaces:**
- Produces:
  - `periodoDeFecha(fecha: Date): string` → `'MM/AAAA'`.
  - `carpetaPeriodo(periodo: 'MM/AAAA'): string` → `'AAAA-MM'`.
  - `carpetaTipo(tipo: 'monotributo'|'autonomos'): 'Monotributo'|'Autónomos'`.
  - `nombreArchivo({ nombre, cuit, periodo, generadoEn?: 'MM/AAAA' }): string`.

- [ ] **Step 1: Escribir los tests que fallan**

```js
const r = require('../src/google/rutasDrive');
test('carpeta por período', () => assert.equal(r.carpetaPeriodo('10/2026'), '2026-10'));
test('período de fecha', () => assert.equal(r.periodoDeFecha(new Date(2026, 10, 10)), '11/2026'));
test('nombre normal', () =>
  assert.equal(r.nombreArchivo({ nombre: 'Fulano', cuit: '20123456789', periodo: '11/2026' }), 'Fulano - 20123456789 - 11-2026.pdf'));
test('nombre atrasado', () =>
  assert.equal(r.nombreArchivo({ nombre: 'Fulano', cuit: '20123456789', periodo: '10/2026', generadoEn: '11/2026' }),
    'Fulano - 20123456789 - 10-2026 (atrasado, gen 11-2026).pdf'));
test('saneado y nombre vacío', () => {
  assert.equal(r.nombreArchivo({ nombre: 'Pérez / Hnos: "SA"', cuit: '20123456789', periodo: '11/2026' }),
    'Pérez - Hnos- -SA- - 20123456789 - 11-2026.pdf');
  assert.equal(r.nombreArchivo({ nombre: '  ', cuit: '20123456789', periodo: '11/2026' }), '20123456789 - 11-2026.pdf');
});
test('tipo', () => assert.equal(r.carpetaTipo('autonomos'), 'Autónomos'));
```

- [ ] **Step 2: Correr y ver que falla** — Run: `node --test test/rutasDrive.test.js`. Expected: FAIL (módulo inexistente).
- [ ] **Step 3: Implementar `src/google/rutasDrive.js`.**
- [ ] **Step 4: Correr y ver que pasa** — Run: `node --test test/rutasDrive.test.js`. Expected: PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(google): rutas y nombres de VEPs en Drive"`

---

### Task 3: Capa `GoogleApi`, fake en memoria y autenticación

**Files:**
- Create: `src/google/api.js`, `src/google/auth.js`, `test/helpers/fakeGoogle.js`, `test/auth.test.js`
- Modify: `package.json` (dependencia `googleapis`), `.gitignore` (los cinco archivos de `data/` de Global Constraints)

**Interfaces:**
- Produces: `GoogleApi`, la interfaz que usan todas las tareas siguientes. Todos los métodos son async.
  ```
  drive.buscar({ appProperties?: {k:v}, nombre?: string, padreId?: string, carpeta?: boolean })
      -> [{ id, name, createdTime }]          // ignora papelera
  drive.crearCarpeta(nombre, padreId|null, appProperties?) -> id
  drive.subirPdf({ nombre, padreId, rutaLocal }) -> id
  drive.reemplazarPdf(fileId, rutaLocal) -> void
  sheets.crearPlanilla(titulo, hojas: [{ titulo, filas: string[][] }], appProperties) -> { id, url, hojaIds: {titulo: sheetId} }
  sheets.leer(spreadsheetId, rangoA1) -> string[][]         // valores formateados como texto
  sheets.escribir(spreadsheetId, [{ rango, valores: string[][] }]) -> void   // un solo values.batchUpdate, RAW
  sheets.formatear(spreadsheetId, requests: object[]) -> void                // un solo spreadsheets.batchUpdate
  sheets.url(spreadsheetId) -> string
  ```
  - `crearApi(oauthClient): GoogleApi`, en `api.js`. Usa `google.drive({version:'v3'})` y `google.sheets({version:'v4'})`. `crearPlanilla` crea con `sheets.spreadsheets.create` y después le pone `appProperties` con `drive.files.update`.
  - `crearFakeGoogle(): GoogleApi & { archivos, planillas, fallar(metodo, error, veces=Infinity) }`, en `fakeGoogle.js`. `planillas[id].hojas[titulo]` es `string[][]`. `fallar` hace que el método indicado tire el error dado las próximas `veces` llamadas.
  - `crearAuth({ dataDir, abrirNavegador }) -> { estaConectado(): boolean, conectar(): Promise<void>, desconectar(): void, obtenerCliente(): OAuth2Client }`, en `auth.js`. Lee `google_oauth_client.json` (formato JSON "installed" que descarga Google Cloud) y guarda `google_token.json`. `conectar()` levanta un `http.createServer` en `127.0.0.1` con puerto libre, genera la URL con `access_type: 'offline'`, `prompt: 'consent'` y el scope de Global Constraints, abre el navegador, recibe `?code`, guarda los tokens y responde una página "Listo, ya podés volver a NotArca". También escucha `oauth2Client.on('tokens')` para persistir los refrescos. Si falta `google_oauth_client.json`, tira `Error('Falta data/google_oauth_client.json – ver docs/GOOGLE_SETUP.md')`.

- [ ] **Step 1: Escribir tests de `auth` que fallan** (con un directorio temporal de `fs.mkdtempSync`)

```js
test('sin token -> no conectado; con token -> conectado; desconectar borra', () => {
  const dir = tmp(); escribirClienteOAuth(dir);
  const a = crearAuth({ dataDir: dir, abrirNavegador: () => {} });
  assert.equal(a.estaConectado(), false);
  fs.writeFileSync(path.join(dir, 'google_token.json'), JSON.stringify({ refresh_token: 'r' }));
  assert.equal(a.estaConectado(), true);
  a.desconectar();
  assert.equal(fs.existsSync(path.join(dir, 'google_token.json')), false);
});
test('sin google_oauth_client.json -> error con guía', async () => {
  const a = crearAuth({ dataDir: tmp(), abrirNavegador: () => {} });
  await assert.rejects(a.conectar(), /GOOGLE_SETUP\.md/);
});
test('conectar: abre URL con scope drive.file y loopback', async () => {
  const dir = tmp(); escribirClienteOAuth(dir);
  let url;
  const a = crearAuth({ dataDir: dir, abrirNavegador: (u) => { url = u; } });
  const p = a.conectar();
  await esperar(() => url);
  assert.match(url, /drive\.file/);
  assert.match(decodeURIComponent(url), /redirect_uri=http:\/\/127\.0\.0\.1:\d+/);
  // no se completa el intercambio de código (requiere Google real); se cancela:
  a._cancelar(); await assert.rejects(p, /cancelad/i);
});
```

- [ ] **Step 2: Correr y ver que falla** — Run: `node --test test/auth.test.js`. Expected: FAIL.
- [ ] **Step 3: Implementar `auth.js` (con `_cancelar()` para los tests), `api.js` y `fakeGoogle.js`.** El fake no tiene tests propios: lo ejercitan las Tasks 4 a 7.
- [ ] **Step 4: Correr y ver que pasa** — Run: `npm install googleapis && node --test test/auth.test.js && node -e "require('./src/google/api')"`. Expected: PASS y sin errores.
- [ ] **Step 5: Commit** — `git commit -m "feat(google): capa de API, fake para tests y conexión OAuth"`

---

### Task 4: Planilla — buscar, leer y escribir estados

**Files:**
- Create: `src/google/sheets.js`, `test/sheets.test.js`

**Interfaces:**
- Consumes: `GoogleApi` (Task 3); `mapearEncabezados`, `armarCliente`, `huellaClave`, `soloDigitos` (Task 1).
- Produces: `crearRepoPlanilla({ api, spreadsheetId, log }) -> { leer(tipo), escribirEstados(tipo, cambios), url() }` y `buscarPlanilla(api) -> Promise<{ id, avisoVarias: boolean } | null>`.
  - `tipo` ∈ `'monotributo'|'autonomos'` → hoja `Monotributo` / `Autónomos`.
  - `leer(tipo) -> Promise<Cliente[]>`. Si faltan columnas de NotArca, las agrega a la fila 1 con `api.sheets.escribir`. Si no existe la hoja, tira `Error('La planilla no tiene la hoja "Autónomos"')`.
  - `escribirEstados(tipo, cambios: [{ cuit, estado?: string, chequeo: string, huella?: string }]) -> Promise<{ noEncontrados: string[] }>`. Relee la columna CUIT **en ese momento**, busca cada fila comparando con `soloDigitos` y usa la primera coincidencia (si hay duplicados, `log('⚠ CUIT … duplicado en la planilla; se actualizó la fila N')`). Manda **un solo** `api.sheets.escribir` con todos los rangos. `estado`/`huella` en `undefined` = no tocar esa celda; `huella: ''` = vaciarla.
  - `buscarPlanilla`: `api.drive.buscar({ appProperties: { notarca: 'clientes' } })`. Si hay varias, devuelve la de `createdTime` más reciente con `avisoVarias: true`.

- [ ] **Step 1: Escribir los tests que fallan**

```js
test('leer arma clientes y agrega columnas faltantes', async () => {
  const g = crearFakeGoogle();
  const { id } = await g.sheets.crearPlanilla('NotArca – Clientes',
    [{ titulo: 'Monotributo', filas: [['Nombre', 'CUIT', 'Clave Fiscal'], ['Fulano', '20123456789', 'x']] }, { titulo: 'Autónomos', filas: [['CUIT','Clave']] }],
    { notarca: 'clientes' });
  const repo = crearRepoPlanilla({ api: g, spreadsheetId: id, log: () => {} });
  const cs = await repo.leer('monotributo');
  assert.equal(cs.length, 1); assert.equal(cs[0].CUIT, '20123456789');
  assert.deepEqual(g.planillas[id].hojas.Monotributo[0].slice(3), ['Estado clave', 'Último chequeo', '_huella']);
});
test('escribirEstados: busca por dígitos, tolera filas reordenadas, una sola llamada', async () => {
  // planilla con CUIT '20-12345678-9' en fila 3 y otro cliente en fila 2
  // escribirEstados('monotributo', [{ cuit: '20123456789', estado: 'OK', chequeo: '10/11/2026 14:32', huella: '' }])
  // -> fila 3 actualizada; g.contar('sheets.escribir') === 1
});
test('CUIT duplicado -> primera fila + aviso', async () => { /* log recibe /duplicado/ ; solo cambia la primera */ });
test('CUIT inexistente -> noEncontrados', async () => { /* devuelve { noEncontrados: ['27999999990'] } */ });
test('hoja faltante -> error claro', async () => { /* leer('autonomos') sin hoja Autónomos -> rejects /hoja "Autónomos"/ */ });
test('buscarPlanilla: la más reciente con avisoVarias', async () => { /* dos planillas con appProperties -> la de createdTime mayor */ });
```

(Los casos con comentarios se escriben con el mismo armado que el primero y los asserts indicados.)

- [ ] **Step 2: Correr y ver que falla** — Run: `node --test test/sheets.test.js`. Expected: FAIL.
- [ ] **Step 3: Implementar `src/google/sheets.js`.** Los rangos A1 usan comillas porque la hoja tiene tilde: `'Autónomos'!F7`. Agregar `contar(nombreMetodo)` al fake si no existe.
- [ ] **Step 4: Correr y ver que pasa** — Run: `node --test test/sheets.test.js`. Expected: PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(google): leer clientes y escribir estado de clave en la planilla"`

---

### Task 5: Drive — carpetas, subida y cola con pendientes

**Files:**
- Create: `src/google/drive.js`, `test/drive.test.js`

**Interfaces:**
- Consumes: `GoogleApi` (Task 3); `carpetaPeriodo`, `carpetaTipo`, `nombreArchivo` (Task 2).
- Produces:
  - `crearRepoDrive({ api, rootFolderId?, guardarRootId(id) }) -> { subir(item) }`. `item = { rutaLocal, cuit, nombre, tipo, periodo, generadoEn? }`. Busca o crea `NotArca` (con `appProperties` root), después `AAAA-MM` y después el tipo, cacheando los IDs en memoria. Si existe un archivo con ese nombre en la carpeta, llama a `reemplazarPdf`; si no, a `subirPdf`.
  - `crearColaSubidas({ repo, archivoPendientes, log, esperar = ms => sleep(ms) }) -> { encolar(item), terminar(): Promise<void>, reintentarPendientes(): Promise<{subidos, pendientes}>, estado(): { subidos, pendientes, errores } , onCambio(fn) }`. Procesa de a un archivo. Ante un error reintenta con el backoff de Global Constraints y, si sigue fallando, agrega el item a `archivoPendientes` (JSON con un array). Los errores 401/403 o `invalid_grant` no se reintentan: van directo a pendientes. Si al reintentar no existe `rutaLocal`, descarta el item y loguea `Archivo local inexistente, se descarta: …`.

- [ ] **Step 1: Escribir los tests que fallan** (con `esperar: async () => {}`)

```js
test('crea NotArca/2026-10/Monotributo una sola vez y sube', async () => { /* dos subir() mismo período -> 3 carpetas creadas en total, 2 archivos */ });
test('archivo existente -> reemplazarPdf, no subirPdf', async () => { /* contar('drive.subirPdf') === 1 tras dos subir() iguales */ });
test('falla persistente -> pendiente en disco; reintento OK lo saca', async () => {
  g.fallar('drive.subirPdf', Object.assign(new Error('x'), { code: 500 }), 4);
  cola.encolar(item); await cola.terminar();
  assert.equal(leerJson(pend).length, 1);
  const r = await cola.reintentarPendientes();
  assert.deepEqual(r, { subidos: 1, pendientes: 0 });
});
test('permiso revocado -> pendiente sin reintentos', async () => {
  g.fallar('drive.subirPdf', Object.assign(new Error('invalid_grant'), { code: 400 }));
  cola.encolar(item); await cola.terminar();
  assert.equal(g.contar('drive.subirPdf'), 1); assert.equal(leerJson(pend).length, 1);
});
test('pendiente con archivo local borrado -> se descarta', async () => { /* rutaLocal inexistente -> pendientes 0, log /inexistente/ */ });
```

- [ ] **Step 2: Correr y ver que falla** — Run: `node --test test/drive.test.js`. Expected: FAIL.
- [ ] **Step 3: Implementar `src/google/drive.js`.**
- [ ] **Step 4: Correr y ver que pasa** — Run: `node --test test/drive.test.js`. Expected: PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(google): subida de VEPs a Drive con cola y pendientes"`

---

### Task 6: Fuente de clientes (Sheets → caché → Excel) y estado de clave

**Files:**
- Create: `src/clientes.js`, `test/clientes.test.js`

**Interfaces:**
- Consumes: el repo de planilla de la Task 4 (`leer`, `escribirEstados`); `huellaClave` (Task 1).
- Produces: `crearFuenteClientes({ dataDir, conectado: () => boolean, obtenerRepo: () => Promise<RepoPlanilla|null>, leerExcel: (tipo) => Promise<Cliente[]>, ahora = () => new Date(), log })`, que devuelve:
  - `leer(tipo) -> Promise<{ clientes, origen: 'sheets'|'cache'|'excel', aviso: string|null }>`.
    - Si no está conectado → `excel`.
    - Si está conectado y el repo responde → `sheets`, y actualiza `clientes_cache.json` (`{ leidoEn: ISO, monotributo?: [...], autonomos?: [...] }`, escritura atómica: `.tmp` + `rename`).
    - Si está conectado y falla → `cache` con el aviso de Global Constraints (fecha `leidoEn`). Si no hay caché o el JSON es inválido → tira `Error('No se pudo leer Google Sheets y no hay copia local')`.
  - `marcarResultado(tipo, cliente, resultado)`, con `resultado` ∈ `'ok'|'yaPago'|'metodoNoEncontrado'|'claveEquivocada'|'cambioClave'|'error'`. Acumula en memoria según la tabla de Global Constraints. Último chequeo = `ahora()` con formato `dd/mm/aaaa hh:mm`. No hace nada en modo `excel`.
  - `volcar() -> Promise<void>`. Manda lo acumulado con `escribirEstados` agrupado por tipo. Si falla, lo agrega a `sheets_pendientes.json`. Antes de volcar, reintenta lo que ya estaba pendiente.

- [ ] **Step 1: Escribir los tests que fallan**

```js
test('no conectado -> excel', async () => { /* origen 'excel', aviso null */ });
test('conectado ok -> sheets y escribe caché', async () => { /* origen 'sheets'; clientes_cache.json tiene leidoEn y monotributo */ });
test('Google caído -> caché con aviso de fecha', async () => {
  // caché con leidoEn 2026-11-10T14:32 local; repo.leer rechaza
  assert.equal(r.origen, 'cache');
  assert.equal(r.aviso, 'Usando copia del 10/11 14:32 – puede no tener los últimos cambios');
});
test('caché corrupta y Google caído -> error claro, sin crash de JSON', async () => {
  fs.writeFileSync(path.join(dir, 'clientes_cache.json'), '{"leidoEn": "2026');
  await assert.rejects(fuente.leer('monotributo'), /no hay copia local/);
});
test('claveEquivocada -> No funciona + huella; ok -> OK + huella vacía; cambioClave -> solo chequeo; error -> nada', async () => {
  // marcarResultado x4 y volcar(); escribirEstados recibe los 3 cambios esperados
});
test('volcar falla -> sheets_pendientes; siguiente volcar los reenvía', async () => { /* ... */ });
```

- [ ] **Step 2: Correr y ver que falla** — Run: `node --test test/clientes.test.js`. Expected: FAIL.
- [ ] **Step 3: Implementar `src/clientes.js`.**
- [ ] **Step 4: Correr y ver que pasa** — Run: `node --test test/clientes.test.js`. Expected: PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat: fuente de clientes con Google Sheets, copia local y Excel"`

---

### Task 7: Migración desde Excel

**Files:**
- Create: `src/google/migrar.js`, `test/migrar.test.js`

**Interfaces:**
- Consumes: `GoogleApi` (Task 3); `mapearEncabezados`, `huellaClave` (Task 1); `esRojo` (exportarlo desde `src/excel.js`).
- Produces: `migrarExcel({ api, rutaMonotributo: string|null, rutaAutonomos: string|null, log }) -> Promise<{ spreadsheetId, url, filas: { monotributo, autonomos } }>`.
  - Si `buscarPlanilla(api)` ya encuentra una, tira `Error('Ya existe una planilla de NotArca: <url>')`.
  - Lee cada Excel con `exceljs`. Cada hoja de destino lleva los encabezados de su Excel más las tres columnas de NotArca. Estado = `No funciona` con huella si la clave está en rojo, y `Sin verificar` en otro caso. Si una ruta es `null`, la hoja se crea solo con el encabezado estándar `Nombre, CUIT, Clave Fiscal, Teléfono, Método de Pago` + columnas de NotArca.
  - Con un solo `sheets.formatear`: CUIT y Teléfono como texto (`numberFormat TEXT`), validación de lista en Método de Pago y Estado clave, regla condicional con fondo rojo cuando Estado clave = `No funciona`, columna `_huella` oculta y fila 1 congelada.
  - Al terminar con éxito, renombra cada Excel a `<nombre>_migrado.xlsx`.

- [ ] **Step 1: Escribir los tests que fallan**. Generan un `.xlsx` en un directorio temporal con `exceljs`: dos clientes, uno con la fuente de la clave en `FFFF0000`.

```js
test('migra, marca rojos como No funciona y renombra', async () => {
  const r = await migrarExcel({ api: g, rutaMonotributo: xlsx, rutaAutonomos: null, log: () => {} });
  const filas = g.planillas[r.spreadsheetId].hojas.Monotributo;
  const iEstado = filas[0].indexOf('Estado clave');
  assert.deepEqual(filas.slice(1).map(f => f[iEstado]), ['Sin verificar', 'No funciona']);
  assert.match(filas[2][filas[0].indexOf('_huella')], /^[0-9a-f]{12}$/);
  assert.ok(fs.existsSync(xlsx.replace('.xlsx', '_migrado.xlsx')));
  assert.equal(g.contar('sheets.formatear'), 1);
});
test('ya existe planilla -> error y no renombra', async () => { /* ... */ });
```

- [ ] **Step 2: Correr y ver que falla** — Run: `node --test test/migrar.test.js`. Expected: FAIL.
- [ ] **Step 3: Implementar `src/google/migrar.js` y exportar `esRojo` desde `src/excel.js`.**
- [ ] **Step 4: Correr y ver que pasa** — Run: `npm test`. Expected: todo PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(google): migrar Excel existente a Google Sheets"`

---

### Task 8: Hooks en ARCA, ensamblado y rutas del servidor

**Files:**
- Create: `src/google/index.js`, `test/hooks.test.js`
- Modify: `src/arca.js` (`automatizarVeps`), `src/autonomos.js` (`automatizarAutonomos`), `src/server.js`

**Interfaces:**
- Consumes: Tasks 3 a 7.
- Produces:
  - `automatizarVeps(clientes, log, hooks = {})` y `automatizarAutonomos(clientes, log, hooks = {})`. Después de clasificar cada cliente en el loop existente, llaman a `await hooks.onResultado?.({ cliente, resultado, ruta })`, con `resultado` ∈ `'ok'|'yaPago'|'metodoNoEncontrado'|'claveEquivocada'|'cambioClave'|'error'` y `ruta` (PDF) solo en `'ok'`. Un error dentro del hook se loguea y no corta el loop. Para testear sin navegador, extraer la clasificación a `clasificarResultado(ruta): string`, exportada desde cada módulo.
  - `src/google/index.js`: singleton `{ auth, fuente, cola, estado(): Promise<EstadoGoogle>, conectar(), desconectar(), migrar(), reintentar() }`. `EstadoGoogle = { conectado, necesitaReconectar, planillaUrl|null, origenUltimaLectura, aviso|null, drive: { subidos, pendientes, errores } }` (`necesitaReconectar` = la última llamada a Google falló con 401/`invalid_grant`; `aviso` también incluye el de varias planillas). `obtenerRepo` usa `config.google.spreadsheetId` o `buscarPlanilla`, y guarda el ID en `data/config.json`. Al cargarse, si está conectado, dispara `cola.reintentarPendientes()` sin esperarla.
  - `server.js`:
    - Reemplazar cada `leerClientes()` por `(await google.fuente.leer('monotributo')).clientes` en las rutas de monotributo y por `leer('autonomos')` en `/api/autonomos`, `/api/whatsapp-autonomos`, `/api/full-autonomos` y `/api/autonomos-clientes`. Esto incluye la corrección del bug de la spec. Si hay `aviso`, se hace `emit` del aviso.
    - Las corridas pasan `hooks.onResultado` → `fuente.marcarResultado(tipo, cliente, resultado)` y, si es `'ok'`, `cola.encolar({ rutaLocal: ruta, cuit, nombre, tipo, periodo: periodoDeFecha(new Date()) })`. Al final de la corrida: `await fuente.volcar(); await cola.terminar(); emit('Drive: X/Y subidos, Z pendientes')`.
    - Rutas nuevas, todas con respuesta `{ ok, ... }` y error `{ ok:false, error }`: `GET /api/google/estado` → `EstadoGoogle`; `POST /api/google/conectar`; `POST /api/google/desconectar`; `POST /api/google/migrar` → `{ ok, url, filas }`; `POST /api/google/reintentar-subidas` → `{ ok, subidos, pendientes }`. Migrar y reintentar respetan el flag `busy` existente.
    - `cola.onCambio` → evento SSE `{ type: 'drive', estado }`.

- [ ] **Step 1: Escribir los tests que fallan**

```js
test('clasificarResultado mapea los símbolos y rutas existentes', () => {
  const { clasificarResultado } = require('../src/arca');
  assert.equal(clasificarResultado('/x/a.pdf'), 'ok');
  assert.equal(clasificarResultado({ tipo: 'error', mensaje: 'x' }), 'error');
  assert.equal(clasificarResultado(null), 'error');
});
test('autónomos: rutas usan la hoja Autónomos', async () => {
  // con supertest-free: levantar app en puerto 0 con google.fuente stub que registra el tipo pedido;
  // GET /api/autonomos-clientes -> stub recibió 'autonomos'
});
test('GET /api/google/estado devuelve la forma EstadoGoogle', async () => { /* claves: conectado, planillaUrl, aviso, drive */ });
```

Para poder inyectar el stub sin Google real, `server.js` exporta `crearApp({ google })`. `startServer` la usa con el singleton real. Para importar `server.js` en los tests sin crear `C:\NotArca`, usar `NOTARCA_DATA_DIR` apuntando a un directorio temporal.

- [ ] **Step 2: Correr y ver que falla** — Run: `node --test test/hooks.test.js`. Expected: FAIL.
- [ ] **Step 3: Implementar los cambios en `arca.js`, `autonomos.js`, `google/index.js` y `server.js`.**
- [ ] **Step 4: Correr y ver que pasa** — Run: `npm test && NOTARCA_DATA_DIR=$(mktemp -d) timeout 5 node src/server.js; echo $?`. Expected: tests en PASS; el servidor arranca sin Google (`Panel corriendo en…`) y sale con 124 por el timeout.
- [ ] **Step 5: Commit** — `git commit -m "feat: conectar corridas de ARCA con Google Sheets y Drive; autónomos lee su hoja"`

---

### Task 9: Tarjeta "Google" en el panel, guía de configuración y README

**Files:**
- Modify: `public/index.html` (nueva `<section class="card">` antes de "1) Clientes"), `README.md`
- Create: `docs/GOOGLE_SETUP.md`

**Interfaces:**
- Consumes: rutas `/api/google/*` y el evento SSE `drive` de la Task 8.

- [ ] **Step 1: Agregar la tarjeta al panel**, con el mismo estilo de las tarjetas existentes (`section-kicker`, `actions`, `btn-*`):
  - Estado: `🟢 Conectado – <link a la planilla>` / `⚪ No conectado (usando Excel local)` / `🟡 <aviso de copia>` / `🔴 Reconectar Google`.
  - Botones: `Conectar con Google` (si no está conectado), `Migrar mi Excel a Google Sheets` (si está conectado y `planillaUrl` es null, con `confirm()` y el texto de advertencia de la spec §4), `Reintentar subidas` (si hay pendientes) y `Desconectar`.
  - Contador: `Drive: X/Y subidos, Z pendientes`, actualizado por el SSE `drive`.
  - El título de la tarjeta "1) Clientes (clientes_actualizado.xlsx)" pasa a "1) Clientes". Al cargar la lista se muestra el origen (`Google Sheets` / `Copia local` / `Excel`).
  - En la tabla de clientes existente, una columna "Estado clave".
- [ ] **Step 2: Escribir `docs/GOOGLE_SETUP.md`**, para alguien no técnico y con capturas descritas en texto. Pasos: crear proyecto en console.cloud.google.com; habilitar Google Drive API y Google Sheets API; pantalla de consentimiento en modo **Testing** con tu mail como tester y scope `drive.file`; crear credencial OAuth de tipo **Desktop app**; descargar el JSON y guardarlo como `C:\NotArca\DatosEstudio\google_oauth_client.json`. Después, el checklist de aceptación de la spec §7 copiado tal cual (6 pasos).
- [ ] **Step 3: Actualizar `README.md`**: sección "Google Sheets y Drive" con un link a la guía, la regla de uso "correr desde un equipo a la vez" y la nota de que `clientes_cache.json` contiene claves.
- [ ] **Step 4: Verificar el panel en el navegador**. Run: `NOTARCA_DATA_DIR=$(mktemp -d) node src/server.js` y abrir `http://localhost:3737` con Playwright. Expected: la tarjeta "Google" muestra "No conectado (usando Excel local)" y el botón "Conectar con Google"; al apretarlo sin `google_oauth_client.json`, se ve el error que menciona `GOOGLE_SETUP.md`. Sacar captura.
- [ ] **Step 5: Correr todo** — Run: `npm test`. Expected: PASS.
- [ ] **Step 6: Commit** — `git commit -m "feat(ui): tarjeta de Google en el panel y guía de configuración"`

---

## Después del plan

El usuario corre el checklist de `docs/GOOGLE_SETUP.md` con su cuenta real (pasos 1 a 6). Recién con el paso 3 aprobado (cambiar una clave desde el celular y que la notebook la use) se da por terminado el subproyecto 1, y se pasa al brainstorming del subproyecto 2 (VEPs atrasados).
