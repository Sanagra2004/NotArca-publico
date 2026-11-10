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
