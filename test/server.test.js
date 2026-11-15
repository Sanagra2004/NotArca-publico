const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'notarca-server-'));
process.env.NOTARCA_DATA_DIR = DATA_DIR;

const { crearApp } = require('../src/server');
const { crearGoogle, obtenerGoogle, leerIdGoogle, guardarIdGoogle } = require('../src/google');
const { crearFakeGoogle } = require('./helpers/fakeGoogle');

const pedidos = [];
const stub = {
  fuente: {
    leer: async (tipo) => { pedidos.push(tipo); return { clientes: [{ Nombre: 'A', CUIT: '1', _estadoClave: 'OK' }, { Nombre: 'B', CUIT: '2' }], origen: 'sheets', aviso: 'cuidado' }; },
    marcarResultado() {}, volcar: async () => {},
  },
  cola: {
    encolar() {}, terminar: async () => {}, estado: () => ({ subidos: 0, pendientes: 0, errores: 0 }),
    onCambio() {}, reintentarPendientes: async () => ({ subidos: 0, pendientes: 0 }),
  },
  estado: async () => ({ conectado: false, necesitaReconectar: false, planillaUrl: null, origenUltimaLectura: null, aviso: null, drive: { subidos: 0, pendientes: 0, errores: 0 } }),
  conectar: async () => {}, desconectar() {},
  migrar: async () => ({ url: 'u', filas: { monotributo: 0, autonomos: 0 } }),
  reintentar: async () => ({ subidos: 0, pendientes: 0 }),
  estaConectado: () => false,
};

let server; let base;
before(async () => {
  server = crearApp({ google: stub }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }));

test('/api/autonomos-clientes lee la hoja de autónomos y devuelve estadoClave/origen/aviso', async () => {
  pedidos.length = 0;
  const j = await (await fetch(`${base}/api/autonomos-clientes`)).json();
  assert.deepEqual(pedidos, ['autonomos']);
  assert.equal(j.ok, true);
  assert.equal(j.origen, 'sheets');
  assert.equal(j.aviso, 'cuidado');
  assert.equal(j.clientes[0].estadoClave, 'OK');
  assert.equal(j.clientes[1].estadoClave, '');
});

test('/api/clientes lee la hoja de monotributo', async () => {
  pedidos.length = 0;
  const j = await (await fetch(`${base}/api/clientes`)).json();
  assert.deepEqual(pedidos, ['monotributo']);
  assert.equal(j.clientes.length, 2);
  assert.ok('origen' in j && 'aviso' in j);
});

test('GET /api/google/estado devuelve la forma EstadoGoogle', async () => {
  const j = await (await fetch(`${base}/api/google/estado`)).json();
  assert.equal(j.ok, true);
  for (const k of ['conectado', 'necesitaReconectar', 'planillaUrl', 'origenUltimaLectura', 'aviso', 'drive']) assert.ok(k in j, k);
  assert.deepEqual(Object.keys(j.drive).sort(), ['errores', 'pendientes', 'subidos']);
});

test('rutas google: conectar, desconectar, migrar, reintentar-subidas', async () => {
  const post = async (r) => (await fetch(`${base}/api/google/${r}`, { method: 'POST' })).json();
  assert.deepEqual(await post('conectar'), { ok: true });
  assert.deepEqual(await post('desconectar'), { ok: true });
  assert.deepEqual(await post('migrar'), { ok: true, url: 'u', filas: { monotributo: 0, autonomos: 0 } });
  assert.deepEqual(await post('reintentar-subidas'), { ok: true, subidos: 0, pendientes: 0 });
});

test('conectar devuelve ok:false con el error', async () => {
  const s2 = crearApp({ google: { ...stub, conectar: async () => { throw new Error('rechazado'); } } }).listen(0);
  await new Promise((r) => s2.once('listening', r));
  try {
    const j = await (await fetch(`http://127.0.0.1:${s2.address().port}/api/google/conectar`, { method: 'POST' })).json();
    assert.deepEqual(j, { ok: false, error: 'rechazado' });
  } finally { s2.closeAllConnections?.(); s2.close(); }
});

test('guardarIdGoogle conserva el resto de la configuración', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notarca-cfg-'));
  const cfg = path.join(dir, 'config.json');
  fs.writeFileSync(cfg, JSON.stringify({ estudioNombre: 'X', google: { rootFolderId: 'R' } }));
  guardarIdGoogle(cfg, 'spreadsheetId', 'S');
  assert.deepEqual(JSON.parse(fs.readFileSync(cfg, 'utf8')), { estudioNombre: 'X', google: { rootFolderId: 'R', spreadsheetId: 'S' } });
  assert.equal(leerIdGoogle(cfg, 'spreadsheetId'), 'S');
  assert.equal(leerIdGoogle(cfg, 'nada'), null);
  assert.equal(fs.existsSync(cfg + '.tmp'), false);
});

test('obtenerGoogle es perezoso y sin token reporta conectado:false', async () => {
  const antes = fs.readdirSync(DATA_DIR).sort();
  delete require.cache[require.resolve('../src/google')];
  const mod = require('../src/google'); // volver a cargar no crea nada
  assert.deepEqual(fs.readdirSync(DATA_DIR).sort(), antes);
  const g = mod.obtenerGoogle();
  assert.equal(g, mod.obtenerGoogle());
  const e = await g.estado();
  assert.equal(e.conectado, false);
  assert.equal(e.planillaUrl, null);
});

// ── crearGoogle con un fake de la API ──
function armar() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notarca-g-'));
  const configPath = path.join(dir, 'config.json');
  fs.writeFileSync(configPath, JSON.stringify({ estudioNombre: 'X' }));
  const fake = crearFakeGoogle();
  let conectado = true;
  const auth = { estaConectado: () => conectado, conectar: async () => { conectado = true; }, desconectar() { conectado = false; }, obtenerCliente: () => ({}) };
  const g = crearGoogle({ dataDir: dir, configPath, auth, crearApiFn: () => fake, elegirExcel: () => path.join(dir, 'no.xlsx'), leerExcel: async () => [] });
  return { g, fake, dir, configPath };
}

test('un 401 de Google marca necesitaReconectar hasta reconectar', async () => {
  const { g, fake } = armar();
  fake.fallar('drive.buscar', Object.assign(new Error('Unauthorized'), { code: 401 }));
  await assert.rejects(g.migrar(), /Unauthorized/);
  assert.equal((await g.estado()).necesitaReconectar, true);
  await g.conectar();
  assert.equal((await g.estado()).necesitaReconectar, false);
});

test('migrar guarda el spreadsheetId sin perder otras claves y estado informa la URL', async () => {
  const { g, configPath } = armar();
  const r = await g.migrar();
  const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  assert.equal(cfg.estudioNombre, 'X');
  assert.ok(cfg.google.spreadsheetId);
  assert.equal((await g.estado()).planillaUrl, r.url);
  const lectura = await g.fuente.leer('monotributo');
  assert.equal(lectura.origen, 'sheets');
  assert.equal((await g.estado()).origenUltimaLectura, 'sheets');
});

test('si el spreadsheetId guardado da 404 busca la planilla una vez', async () => {
  const { g, configPath } = armar();
  await g.migrar();
  const bueno = leerIdGoogle(configPath, 'spreadsheetId');
  guardarIdGoogle(configPath, 'spreadsheetId', 'id-inexistente');
  const lectura = await g.fuente.leer('monotributo');
  assert.equal(lectura.origen, 'sheets');
  assert.equal(leerIdGoogle(configPath, 'spreadsheetId'), bueno);
});

test('desconectar limpia el estado pero conserva los IDs', async () => {
  const { g, configPath } = armar();
  await g.migrar();
  g.desconectar();
  const e = await g.estado();
  assert.equal(e.conectado, false);
  assert.equal(e.planillaUrl, null);
  assert.ok(leerIdGoogle(configPath, 'spreadsheetId'));
});

// ── sheets_pendientes.json se vuelca al conectar, al reintentar y al iniciar ──
async function conPendienteDeSheets() {
  const ctx = armar();
  await ctx.g.migrar();
  const id = leerIdGoogle(ctx.configPath, 'spreadsheetId');
  ctx.fake.planillas[id].hojas.Monotributo.push(['Fulano', '20123456789', 'x']);
  fs.writeFileSync(path.join(ctx.dir, 'sheets_pendientes.json'), JSON.stringify([
    { tipo: 'monotributo', cambio: { cuit: '20123456789', estado: 'OK', chequeo: '10/11/2026 09:00', huella: '' } },
  ]));
  const estadoEnPlanilla = () => {
    const filas = ctx.fake.planillas[id].hojas.Monotributo;
    return filas[1][filas[0].indexOf('Estado clave')];
  };
  const pendientes = () => JSON.parse(fs.readFileSync(path.join(ctx.dir, 'sheets_pendientes.json'), 'utf8'));
  return { ...ctx, estadoEnPlanilla, pendientes };
}

test('conectar vuelca sheets_pendientes.json', async () => {
  const { g, estadoEnPlanilla, pendientes } = await conPendienteDeSheets();
  await g.conectar();
  assert.equal(estadoEnPlanilla(), 'OK');
  assert.deepEqual(pendientes(), []);
});

test('reintentar vuelca sheets_pendientes.json y reintenta las subidas', async () => {
  const { g, estadoEnPlanilla, pendientes } = await conPendienteDeSheets();
  const r = await g.reintentar();
  assert.deepEqual(r, { subidos: 0, pendientes: 0 });
  assert.equal(estadoEnPlanilla(), 'OK');
  assert.deepEqual(pendientes(), []);
});

test('alIniciar con Google conectado vuelca Sheets y reintenta Drive', async () => {
  const { alIniciar } = require('../src/google');
  const { g, estadoEnPlanilla, pendientes } = await conPendienteDeSheets();
  await alIniciar(g, () => {});
  assert.equal(estadoEnPlanilla(), 'OK');
  assert.deepEqual(pendientes(), []);
  const llamadas = [];
  await alIniciar({ estaConectado: () => false, fuente: { volcar: async () => llamadas.push('v') }, cola: { reintentarPendientes: async () => llamadas.push('r') } }, () => {});
  assert.deepEqual(llamadas, []);
});

test('crearGoogle copia los VEPs a data/drive_staging al encolar', async () => {
  const { g, dir, fake } = armar();
  const pdf = path.join(dir, 'VEP_20123456789.pdf');
  fs.writeFileSync(pdf, '%PDF');
  g.cola.encolar({ rutaLocal: pdf, cuit: '20123456789', nombre: 'F', tipo: 'monotributo', periodo: '10/2026' });
  await g.cola.terminar();
  assert.equal(g.cola.estado().subidos, 1);
  const subido = Object.values(fake.archivos).find((a) => a.mimeType === 'application/pdf');
  assert.equal(subido.rutaLocal, path.join(dir, 'drive_staging', 'monotributo-2026-10-20123456789.pdf'));
  assert.ok(fs.existsSync(path.join(dir, 'drive_staging')));
  assert.deepEqual(fs.readdirSync(path.join(dir, 'drive_staging')), []);
});
