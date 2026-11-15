const test = require('node:test');
const assert = require('node:assert/strict');
const { crearFakeGoogle } = require('./helpers/fakeGoogle');
const { crearRepoPlanilla, buscarPlanilla } = require('../src/google/sheets');
const { huellaClave } = require('../src/formatoClientes');

const COLS = ['Nombre', 'CUIT', 'Clave Fiscal', 'Estado clave', 'Último chequeo', '_huella'];

async function armar(filasMono, filasAuto, log = () => {}) {
  const g = crearFakeGoogle();
  const hojas = [{ titulo: 'Monotributo', filas: filasMono }];
  if (filasAuto) hojas.push({ titulo: 'Autónomos', filas: filasAuto });
  const { id } = await g.sheets.crearPlanilla('NotArca – Clientes', hojas, { notarca: 'clientes' });
  return { g, id, repo: crearRepoPlanilla({ api: g, spreadsheetId: id, log }) };
}

test('leer arma clientes y agrega columnas faltantes', async () => {
  const { g, id, repo } = await armar(
    [['Nombre', 'CUIT', 'Clave Fiscal'], ['Fulano', '20123456789', 'x']],
    [['CUIT', 'Clave']]);
  const cs = await repo.leer('monotributo');
  assert.equal(cs.length, 1);
  assert.equal(cs[0].CUIT, '20123456789');
  assert.deepEqual(g.planillas[id].hojas.Monotributo[0].slice(3), ['Estado clave', 'Último chequeo', '_huella']);
});

test('leer agrega columnas despues de la ultima cabecera y soporta mas alla de Z', async () => {
  const cab = Array.from({ length: 26 }, (_, i) => `C${i}`);
  cab[0] = 'CUIT'; cab[1] = 'Clave Fiscal';
  const { g, id, repo } = await armar([cab, ['20123456789', 'x']]);
  await repo.leer('monotributo');
  const fila = g.planillas[id].hojas.Monotributo[0];
  assert.deepEqual(fila.slice(26), ['Estado clave', 'Último chequeo', '_huella']);
});

test('leer tolera filas cortas (celdas finales omitidas)', async () => {
  const { repo } = await armar([COLS, ['Fulano', '20123456789', 'x']]);
  const cs = await repo.leer('monotributo');
  assert.equal(cs.length, 1);
  assert.equal(cs[0]._estadoClave, '');
  assert.equal(cs[0]._huella, '');
  assert.equal(cs[0]._fila, 2);
  assert.equal(cs[0]._saltar, false);
});

test('leer canonicaliza Estado clave: "no funciona" con huella igual -> saltado', async () => {
  const h = huellaClave('20123456789', 'x');
  const { repo } = await armar([COLS, ['Fulano', '20123456789', 'x', ' no  FUNCIONA ', '', h]]);
  const [c] = await repo.leer('monotributo');
  assert.equal(c._estadoClave, 'No funciona');
  assert.equal(c._saltar, true);
});

test('escribirEstados: busca por digitos, tolera filas reordenadas, una sola llamada', async () => {
  const { g, id, repo } = await armar([
    COLS,
    ['Otro', '27999999990', 'y', '', '', ''],
    ['Fulano', '20-12345678-9', 'x', 'No funciona', '', 'abc'],
  ]);
  const r = await repo.escribirEstados('monotributo', [
    { cuit: '20123456789', estado: 'OK', chequeo: '10/11/2026 14:32', huella: '' },
  ]);
  assert.deepEqual(r, { noEncontrados: [] });
  const hoja = g.planillas[id].hojas.Monotributo;
  assert.deepEqual(hoja[2].slice(3), ['OK', '10/11/2026 14:32', '']);
  assert.deepEqual(hoja[1].slice(3), ['', '', '']);
  assert.equal(g.contar('sheets.escribir'), 1);
});

test('escribirEstados: estado/huella undefined no se tocan', async () => {
  const { g, id, repo } = await armar([COLS, ['F', '20123456789', 'x', 'No funciona', 'viejo', 'abc']]);
  await repo.escribirEstados('monotributo', [{ cuit: '20123456789', chequeo: 'nuevo' }]);
  assert.deepEqual(g.planillas[id].hojas.Monotributo[1].slice(3), ['No funciona', 'nuevo', 'abc']);
});

test('escribirEstados con cambios vacios no llama a la API', async () => {
  const { g, repo } = await armar([COLS]);
  const r = await repo.escribirEstados('monotributo', []);
  assert.deepEqual(r, { noEncontrados: [] });
  assert.equal(g.contar('sheets.escribir'), 0);
  assert.equal(g.contar('sheets.leer'), 0);
});

test('CUIT duplicado -> primera fila + aviso', async () => {
  const logs = [];
  const { g, id, repo } = await armar([
    COLS,
    ['A', '20123456789', 'x', '', '', ''],
    ['B', '20-12345678-9', 'x', '', '', ''],
  ], null, (m) => logs.push(m));
  await repo.escribirEstados('monotributo', [{ cuit: '20123456789', estado: 'OK', chequeo: 'c' }]);
  const hoja = g.planillas[id].hojas.Monotributo;
  assert.equal(hoja[1][3], 'OK');
  assert.equal(hoja[2][3], '');
  assert.ok(logs.some((l) => /duplicado/.test(l) && /fila 2/.test(l)));
});

test('CUIT inexistente -> noEncontrados', async () => {
  const { repo } = await armar([COLS, ['A', '20123456789', 'x', '', '', '']]);
  const r = await repo.escribirEstados('monotributo', [{ cuit: '27999999990', estado: 'OK', chequeo: 'c' }]);
  assert.deepEqual(r, { noEncontrados: ['27999999990'] });
});

test('hoja faltante -> error claro', async () => {
  const { repo } = await armar([COLS]);
  await assert.rejects(() => repo.leer('autonomos'), /hoja "Autónomos"/);
});

test('tipo desconocido tira error', async () => {
  const { repo } = await armar([COLS]);
  await assert.rejects(() => repo.leer('otro'));
});

test('escribirEstados en Autónomos usa rango con comillas', async () => {
  const { g, id, repo } = await armar([COLS], [COLS, ['A', '20123456789', 'x', '', '', '']]);
  await repo.escribirEstados('autonomos', [{ cuit: '20123456789', estado: 'OK', chequeo: 'c', huella: '' }]);
  assert.equal(g.planillas[id].hojas['Autónomos'][1][3], 'OK');
});

test('url() devuelve la url de la planilla', async () => {
  const { g, id, repo } = await armar([COLS]);
  assert.equal(repo.url(), g.sheets.url(id));
});

test('buscarPlanilla: la mas reciente con avisoVarias', async () => {
  const g = crearFakeGoogle();
  assert.equal(await buscarPlanilla(g), null);
  const a = await g.sheets.crearPlanilla('A', [], { notarca: 'clientes' });
  assert.deepEqual(await buscarPlanilla(g), { id: a.id, avisoVarias: false });
  const b = await g.sheets.crearPlanilla('B', [], { notarca: 'clientes' });
  assert.deepEqual(await buscarPlanilla(g), { id: b.id, avisoVarias: true });
});

test('escribirEstados reintenta 429/5xx con esperas 1s/2s/4s', async () => {
  const g = crearFakeGoogle();
  const { id } = await g.sheets.crearPlanilla('NotArca – Clientes', [{ titulo: 'Monotributo', filas: [COLS, ['F', '20123456789', 'x']] }], {});
  const esperas = [];
  const repo = crearRepoPlanilla({ api: g, spreadsheetId: id, esperar: async (ms) => { esperas.push(ms); } });
  g.fallar('sheets.escribir', Object.assign(new Error('Rate limit'), { code: 429 }), 3);
  await repo.escribirEstados('monotributo', [{ cuit: '20123456789', estado: 'OK' }]);
  assert.deepEqual(esperas, [1000, 2000, 4000]);
  assert.equal(g.contar('sheets.escribir'), 4);
  assert.equal(g.planillas[id].hojas.Monotributo[1][3], 'OK');
});

test('escribirEstados: tras 4 fallos lanza; 401 no se reintenta', async () => {
  const g = crearFakeGoogle();
  const { id } = await g.sheets.crearPlanilla('NotArca – Clientes', [{ titulo: 'Monotributo', filas: [COLS, ['F', '20123456789', 'x']] }], {});
  const esperas = [];
  const repo = crearRepoPlanilla({ api: g, spreadsheetId: id, esperar: async (ms) => { esperas.push(ms); } });
  g.fallar('sheets.escribir', Object.assign(new Error('caído'), { code: 503 }), 4);
  await assert.rejects(repo.escribirEstados('monotributo', [{ cuit: '20123456789', estado: 'OK' }]), /caído/);
  assert.equal(g.contar('sheets.escribir'), 4);
  g.fallar('sheets.escribir', Object.assign(new Error('Unauthorized'), { code: 401 }), 1);
  esperas.length = 0;
  await assert.rejects(repo.escribirEstados('monotributo', [{ cuit: '20123456789', estado: 'OK' }]), /Unauthorized/);
  assert.equal(g.contar('sheets.escribir'), 5);
  assert.deepEqual(esperas, []);
});
