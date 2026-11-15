const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { crearFakeGoogle } = require('./helpers/fakeGoogle');
const { crearRepoDrive, crearColaSubidas } = require('../src/google/drive');

function entorno() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notarca-'));
  const g = crearFakeGoogle();
  const pend = path.join(dir, 'drive_pendientes.json');
  const logs = [];
  let rootGuardado = null;
  const repo = crearRepoDrive({ api: g, guardarRootId: (id) => { rootGuardado = id; } });
  const cola = crearColaSubidas({ repo, archivoPendientes: pend, log: (m) => logs.push(String(m)), esperar: async () => {} });
  const item = (extra = {}) => {
    const rutaLocal = path.join(dir, `vep-${Math.random().toString(36).slice(2)}.pdf`);
    fs.writeFileSync(rutaLocal, '%PDF-1.4 test');
    return { rutaLocal, cuit: '20111111112', nombre: 'Juan', tipo: 'monotributo', periodo: '10/2026', ...extra };
  };
  return { dir, g, pend, logs, repo, cola, item, root: () => rootGuardado };
}
const leerJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const carpetas = (g) => Object.values(g.archivos).filter((a) => a.mimeType === 'application/vnd.google-apps.folder');

test('crea NotArca/2026-10/Monotributo una sola vez y sube', async () => {
  const { g, repo, item, root } = entorno();
  await repo.subir(item());
  await repo.subir(item({ cuit: '20222222223', nombre: 'Ana' }));
  assert.equal(carpetas(g).length, 3);
  assert.equal(Object.values(g.archivos).filter((a) => a.mimeType === 'application/pdf').length, 2);
  assert.equal(root(), carpetas(g).find((c) => c.name === 'NotArca').id);
});

test('subir concurrente del mismo mes -> carpetas creadas una vez', async () => {
  const { g, repo, item } = entorno();
  await Promise.all([repo.subir(item()), repo.subir(item({ cuit: '20222222223' }))]);
  assert.equal(carpetas(g).length, 3);
  assert.equal(g.contar('drive.crearCarpeta'), 3);
});

test('usa rootFolderId dado sin guardarlo', async () => {
  const g = crearFakeGoogle();
  const rootId = await g.drive.crearCarpeta('X', null);
  let guardado = false;
  const repo = crearRepoDrive({ api: g, rootFolderId: rootId, guardarRootId: () => { guardado = true; } });
  const { item } = entorno();
  await repo.subir(item());
  assert.equal(guardado, false);
  assert.equal(carpetas(g).length, 3);
});

test('archivo existente -> reemplazarPdf, no subirPdf', async () => {
  const { g, repo, item } = entorno();
  await repo.subir(item());
  await repo.subir(item());
  assert.equal(g.contar('drive.subirPdf'), 1);
  assert.equal(g.contar('drive.reemplazarPdf'), 1);
});

test('falla persistente -> pendiente en disco; reintento OK lo saca', async () => {
  const { g, pend, cola, item } = entorno();
  g.fallar('drive.subirPdf', Object.assign(new Error('x'), { code: 500 }), 4);
  cola.encolar(item());
  await cola.terminar();
  assert.equal(g.contar('drive.subirPdf'), 4);
  assert.equal(leerJson(pend).length, 1);
  assert.deepEqual({ ...cola.estado() }, { subidos: 0, pendientes: 1, errores: 1 });
  const r = await cola.reintentarPendientes();
  assert.deepEqual(r, { subidos: 1, pendientes: 0 });
  assert.equal(leerJson(pend).length, 0);
});

test('permiso revocado -> pendiente sin reintentos', async () => {
  const { g, pend, cola, item } = entorno();
  g.fallar('drive.subirPdf', Object.assign(new Error('invalid_grant'), { code: 400 }));
  cola.encolar(item());
  await cola.terminar();
  assert.equal(g.contar('drive.subirPdf'), 1);
  assert.equal(leerJson(pend).length, 1);
});

test('401 y 403 no se reintentan', async () => {
  const { g, pend, cola, item } = entorno();
  g.fallar('drive.subirPdf', Object.assign(new Error('no'), { response: { status: 403 } }));
  cola.encolar(item());
  await cola.terminar();
  assert.equal(g.contar('drive.subirPdf'), 1);
  assert.equal(leerJson(pend).length, 1);
});

test('pendiente con archivo local borrado -> se descarta', async () => {
  const { g, pend, cola, item, logs } = entorno();
  g.fallar('drive.subirPdf', Object.assign(new Error('x'), { code: 500 }), 4);
  const it = item();
  cola.encolar(it);
  await cola.terminar();
  fs.unlinkSync(it.rutaLocal);
  const r = await cola.reintentarPendientes();
  assert.deepEqual(r, { subidos: 0, pendientes: 0 });
  assert.equal(leerJson(pend).length, 0);
  assert.ok(logs.some((l) => /inexistente/.test(l)));
});

test('item nuevo con archivo local inexistente -> no va a pendientes', async () => {
  const { pend, cola, item, logs } = entorno();
  const it = item();
  fs.unlinkSync(it.rutaLocal);
  cola.encolar(it);
  await cola.terminar();
  assert.equal(fs.existsSync(pend), false);
  assert.ok(logs.some((l) => l === `Archivo local inexistente, se descarta: ${it.rutaLocal}`));
});

test('pendientes corrupto -> se trata como vacío', async () => {
  const { g, pend, cola, item, logs } = entorno();
  fs.writeFileSync(pend, '{no es json');
  assert.equal(cola.estado().pendientes, 0);
  const r = await cola.reintentarPendientes();
  assert.deepEqual(r, { subidos: 0, pendientes: 0 });
  assert.ok(logs.length >= 1);
  g.fallar('drive.subirPdf', new Error('x'), 4);
  cola.encolar(item());
  await cola.terminar();
  assert.equal(leerJson(pend).length, 1);
});

test('el mismo item fallando dos veces deja un solo pendiente', async () => {
  const { g, pend, cola, item } = entorno();
  g.fallar('drive.subirPdf', new Error('x'), 8);
  const it = item();
  cola.encolar(it);
  await cola.terminar();
  cola.encolar({ ...it });
  await cola.terminar();
  assert.equal(leerJson(pend).length, 1);
});

test('onCambio se llama tras cada item', async () => {
  const { cola, item } = entorno();
  const estados = [];
  cola.onCambio((e) => estados.push(e));
  cola.encolar(item());
  cola.encolar(item({ cuit: '20222222223' }));
  await cola.terminar();
  assert.equal(estados.length, 2);
  assert.equal(estados[1].subidos, 2);
});

test('terminar resuelve de inmediato si está ocioso', async () => {
  const { cola } = entorno();
  await cola.terminar();
});

test('pendiente usa una copia estable: reintento sube el PDF original aunque se regenere', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notarca-staging-'));
  const staging = path.join(dir, 'drive_staging');
  const pend = path.join(dir, 'drive_pendientes.json');
  const subidos = [];
  let fallar = true;
  const repo = {
    async subir(item) {
      if (fallar) throw Object.assign(new Error('caído'), { code: 503 });
      subidos.push({ ruta: item.rutaLocal, contenido: fs.readFileSync(item.rutaLocal, 'utf8') });
    },
  };
  const cola = crearColaSubidas({ repo, archivoPendientes: pend, carpetaStaging: staging, esperar: async () => {} });
  const original = path.join(dir, 'VEP_20111111112.pdf');
  fs.writeFileSync(original, 'VEP OCTUBRE');
  cola.encolar({ rutaLocal: original, cuit: '20-11111111-2', nombre: 'Juan', tipo: 'monotributo', periodo: '10/2026' });
  await cola.terminar();
  const p = leerJson(pend);
  assert.equal(p.length, 1);
  const esperado = path.join(staging, 'monotributo-2026-10-20111111112.pdf');
  assert.equal(p[0].rutaLocal, esperado);
  // La corrida siguiente archiva y regenera el PDF en la misma ruta.
  fs.writeFileSync(original, 'VEP NOVIEMBRE');
  fallar = false;
  const r = await cola.reintentarPendientes();
  assert.deepEqual(r, { subidos: 1, pendientes: 0 });
  assert.deepEqual(subidos, [{ ruta: esperado, contenido: 'VEP OCTUBRE' }]);
  assert.equal(fs.existsSync(esperado), false);
});

test('staging: nombre con generadoEn y borrado tras subida directa', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notarca-staging-'));
  const staging = path.join(dir, 'drive_staging');
  const vistos = [];
  const repo = { async subir(item) { vistos.push(item.rutaLocal); assert.ok(fs.existsSync(item.rutaLocal)); } };
  const cola = crearColaSubidas({ repo, archivoPendientes: path.join(dir, 'p.json'), carpetaStaging: staging, esperar: async () => {} });
  const original = path.join(dir, 'AUTONOMO_20111111112.pdf');
  fs.writeFileSync(original, 'x');
  cola.encolar({ rutaLocal: original, cuit: '20111111112', nombre: 'J', tipo: 'autonomos', periodo: '09/2026', generadoEn: '11/2026' });
  await cola.terminar();
  assert.deepEqual(vistos, [path.join(staging, 'autonomos-2026-09-20111111112-gen-2026-11.pdf')]);
  assert.deepEqual(fs.readdirSync(staging), []);
  assert.ok(fs.existsSync(original));
});

test('staging: si la copia falla usa la ruta original', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notarca-staging-'));
  const bloqueo = path.join(dir, 'archivo-no-carpeta');
  fs.writeFileSync(bloqueo, '');
  const vistos = [];
  const logs = [];
  const repo = { async subir(item) { vistos.push(item.rutaLocal); } };
  const cola = crearColaSubidas({ repo, archivoPendientes: path.join(dir, 'p.json'), carpetaStaging: path.join(bloqueo, 'sub'), log: (m) => logs.push(m), esperar: async () => {} });
  const original = path.join(dir, 'VEP_1.pdf');
  fs.writeFileSync(original, 'x');
  cola.encolar({ rutaLocal: original, cuit: '1', nombre: 'J', tipo: 'monotributo', periodo: '10/2026' });
  await cola.terminar();
  assert.deepEqual(vistos, [original]);
  assert.ok(fs.existsSync(original));
  assert.ok(logs.some((l) => /copia/i.test(l)));
});

test('rootFolderId guardado que ya no existe (404) -> busca/crea la raíz una vez y la guarda', async () => {
  const g = crearFakeGoogle();
  const guardados = [];
  const repo = crearRepoDrive({ api: g, rootFolderId: 'borrada', guardarRootId: (id) => guardados.push(id) });
  const { item } = entorno();
  await repo.subir(item());
  const raiz = carpetas(g).find((c) => c.name === 'NotArca');
  assert.ok(raiz);
  assert.deepEqual(guardados, [raiz.id]);
  assert.equal(Object.values(g.archivos).filter((a) => a.mimeType === 'application/pdf').length, 1);
  await repo.subir(item({ cuit: '20222222223' }));
  assert.deepEqual(guardados, [raiz.id]);
});

test('rootFolderId guardado inexistente: usa la raíz existente con appProperties', async () => {
  const g = crearFakeGoogle();
  const existente = await g.drive.crearCarpeta('NotArca', null, { notarca: 'root' });
  const guardados = [];
  const repo = crearRepoDrive({ api: g, rootFolderId: 'borrada', guardarRootId: (id) => guardados.push(id) });
  const { item } = entorno();
  await repo.subir(item());
  assert.deepEqual(guardados, [existente]);
  assert.equal(carpetas(g).filter((c) => c.name === 'NotArca').length, 1);
});
