const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { crearFuenteClientes } = require('../src/clientes');
const { huellaClave } = require('../src/formatoClientes');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'notarca-'));
const CL = [{ CUIT: '20123456789', 'Clave Fiscal': 'abc', Nombre: 'Fulano' }];
const AHORA = new Date(2026, 10, 10, 9, 5);

function armar(dir, { conectado = true, repo, obtenerRepo, leerExcel } = {}) {
  return crearFuenteClientes({
    dataDir: dir,
    conectado: () => conectado,
    obtenerRepo: obtenerRepo || (async () => repo),
    leerExcel: leerExcel || (async () => CL),
    ahora: () => AHORA,
  });
}
const repoOk = (extra = {}) => ({
  leer: async () => CL,
  escribirEstados: async () => ({ noEncontrados: [] }),
  ...extra,
});
const rj = (f) => JSON.parse(fs.readFileSync(path.join(dir0(f)), 'utf8'));
let dirActual;
const dir0 = (f) => path.join(dirActual, f);

test('no conectado -> excel', async () => {
  const f = armar(tmp(), { conectado: false });
  const r = await f.leer('monotributo');
  assert.equal(r.origen, 'excel');
  assert.equal(r.aviso, null);
  assert.deepEqual(r.clientes, CL);
});

test('conectado ok -> sheets y escribe caché preservando el otro tipo', async () => {
  const dir = tmp(); dirActual = dir;
  fs.writeFileSync(path.join(dir, 'clientes_cache.json'),
    JSON.stringify({ leidoEn: '2020-01-01T00:00:00.000Z', autonomos: [{ CUIT: '1' }] }));
  const r = await armar(dir, { repo: repoOk() }).leer('monotributo');
  assert.equal(r.origen, 'sheets');
  assert.equal(r.aviso, null);
  const c = rj('clientes_cache.json');
  assert.deepEqual(c.monotributo, CL);
  assert.deepEqual(c.autonomos, [{ CUIT: '1' }]);
  assert.ok(c.leidoEn > '2020');
  assert.ok(!fs.existsSync(path.join(dir, 'clientes_cache.json.tmp')));
});

test('Google caído -> caché con aviso de fecha', async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'clientes_cache.json'), JSON.stringify({
    leidoEn: new Date(2026, 10, 10, 14, 32).toISOString(), monotributo: CL }));
  const logs = [];
  const f = crearFuenteClientes({
    dataDir: dir, conectado: () => true, leerExcel: async () => [],
    obtenerRepo: async () => repoOk({ leer: async () => { throw new Error('boom'); } }),
    log: (m) => logs.push(String(m)),
  });
  const r = await f.leer('monotributo');
  assert.equal(r.origen, 'cache');
  assert.equal(r.aviso, 'Usando copia del 10/11 14:32 – puede no tener los últimos cambios (motivo: boom)');
  assert.deepEqual(r.clientes, CL);
  assert.ok(logs.some((l) => l.includes('boom')));
});

function conCache() {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'clientes_cache.json'), JSON.stringify({
    leidoEn: new Date(2026, 10, 10, 14, 32).toISOString(), monotributo: CL }));
  return dir;
}

test('error de red -> aviso de caché sin motivo', async () => {
  for (const err of [
    Object.assign(new Error('getaddrinfo ENOTFOUND sheets.googleapis.com'), { code: 'ENOTFOUND' }),
    Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }),
    Object.assign(new Error('x'), { code: 'ETIMEDOUT' }),
    Object.assign(new Error('x'), { code: 'EAI_AGAIN' }),
    new Error('timeout of 30000ms exceeded'),
  ]) {
    const r = await armar(conCache(), { repo: repoOk({ leer: async () => { throw err; } }) }).leer('monotributo');
    assert.equal(r.aviso, 'Usando copia del 10/11 14:32 – puede no tener los últimos cambios', err.message);
  }
});

test('lectura de Sheets colgada -> se corta por tiempo y usa la caché', async () => {
  const f = crearFuenteClientes({
    dataDir: conCache(), conectado: () => true, leerExcel: async () => [],
    obtenerRepo: async () => repoOk({ leer: () => new Promise(() => {}) }),
    limiteLecturaMs: 20,
  });
  const r = await f.leer('monotributo');
  assert.equal(r.origen, 'cache');
  assert.equal(r.aviso, 'Usando copia del 10/11 14:32 – puede no tener los últimos cambios');
});

test('obtenerRepo null estando conectado -> caché', async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'clientes_cache.json'), JSON.stringify({
    leidoEn: new Date(2026, 10, 10, 14, 32).toISOString(), monotributo: CL }));
  const r = await armar(dir, { obtenerRepo: async () => null }).leer('monotributo');
  assert.equal(r.origen, 'cache');
});

test('caché corrupta o sin clave del tipo y Google caído -> error claro', async () => {
  const dir = tmp();
  const f = armar(dir, { obtenerRepo: async () => { throw new Error('x'); } });
  await assert.rejects(f.leer('monotributo'), /no hay copia local/);
  fs.writeFileSync(path.join(dir, 'clientes_cache.json'), '{"leidoEn": "2026');
  await assert.rejects(f.leer('monotributo'), /no hay copia local/);
  fs.writeFileSync(path.join(dir, 'clientes_cache.json'),
    JSON.stringify({ leidoEn: new Date().toISOString(), autonomos: CL }));
  await assert.rejects(f.leer('monotributo'), /No se pudo leer Google Sheets y no hay copia local/);
});

test('mapeo de resultados a cambios', async () => {
  const llamadas = [];
  const repo = repoOk({ escribirEstados: async (t, c) => { llamadas.push([t, c]); return { noEncontrados: [] }; } });
  const f = armar(tmp(), { repo });
  await f.leer('monotributo');
  const cl = (n, c) => ({ CUIT: n, 'Clave Fiscal': c });
  f.marcarResultado('monotributo', cl('20111111111', 'k1'), 'claveEquivocada');
  f.marcarResultado('monotributo', cl('20222222222', 'k2'), 'ok');
  f.marcarResultado('monotributo', cl('20333333333', 'k3'), 'cambioClave');
  f.marcarResultado('monotributo', cl('20444444444', 'k4'), 'error');
  f.marcarResultado('monotributo', cl('20555555555', 'k5'), 'saltado');
  await f.volcar();
  assert.equal(llamadas.length, 1);
  const chequeo = '10/11/2026 09:05';
  assert.deepEqual(llamadas[0][1], [
    { cuit: '20111111111', estado: 'No funciona', chequeo, huella: huellaClave('20111111111', 'k1') },
    { cuit: '20222222222', estado: 'OK', chequeo, huella: '' },
    { cuit: '20333333333', estado: undefined, chequeo, huella: undefined },
  ]);
});

test('modo excel: marcarResultado no hace nada', async () => {
  const dir = tmp(); dirActual = dir;
  let n = 0;
  const f = armar(dir, { conectado: false, repo: repoOk({ escribirEstados: async () => { n++; return {}; } }) });
  await f.leer('monotributo');
  f.marcarResultado('monotributo', CL[0], 'ok');
  await f.volcar();
  assert.equal(n, 0);
  assert.ok(!fs.existsSync(path.join(dir, 'sheets_pendientes.json')));
});

test('mismo CUIT dos veces -> gana el último', async () => {
  const llamadas = [];
  const f = armar(tmp(), { repo: repoOk({ escribirEstados: async (t, c) => { llamadas.push(c); return { noEncontrados: [] }; } }) });
  await f.leer('monotributo');
  f.marcarResultado('monotributo', CL[0], 'claveEquivocada');
  f.marcarResultado('monotributo', CL[0], 'ok');
  await f.volcar();
  assert.equal(llamadas[0].length, 1);
  assert.equal(llamadas[0][0].estado, 'OK');
});

test('volcar falla -> pendientes; siguiente volcar los reenvía junto con los nuevos', async () => {
  const dir = tmp(); dirActual = dir;
  let falla = true;
  const llamadas = [];
  const repo = repoOk({ escribirEstados: async (t, c) => {
    if (falla) throw new Error('down');
    llamadas.push([t, c]); return { noEncontrados: [] };
  } });
  const f = armar(dir, { repo });
  await f.leer('monotributo');
  f.marcarResultado('monotributo', { CUIT: '20111111111', 'Clave Fiscal': 'k' }, 'ok');
  await f.volcar();
  const pend = rj('sheets_pendientes.json');
  assert.equal(pend.length, 1);
  assert.equal(pend[0].tipo, 'monotributo');
  assert.equal(pend[0].cambio.cuit, '20111111111');

  falla = false;
  f.marcarResultado('monotributo', { CUIT: '20222222222', 'Clave Fiscal': 'k' }, 'ok');
  await f.volcar();
  assert.equal(llamadas.length, 1);
  assert.deepEqual(llamadas[0][1].map((c) => c.cuit), ['20111111111', '20222222222']);
  assert.deepEqual(rj('sheets_pendientes.json'), []);
});

test('obtenerRepo null al volcar -> pendientes; noEncontrados se descartan', async () => {
  const dir = tmp(); dirActual = dir;
  let repo = null;
  const f = armar(dir, { obtenerRepo: async () => repo });
  await f.leer('monotributo').catch(() => {});
  f.marcarResultado('monotributo', { CUIT: '20111111111', 'Clave Fiscal': 'k' }, 'ok');
  // sin leer exitoso con origen cache/sheets, el modo sigue siendo conectado: se acumula
  await f.volcar();
  assert.equal(rj('sheets_pendientes.json').length, 1);
  repo = repoOk({ escribirEstados: async () => ({ noEncontrados: ['20111111111'] }) });
  await f.volcar();
  assert.deepEqual(rj('sheets_pendientes.json'), []);
});

test('volcar concurrentes: sin pérdida ni envíos duplicados', async () => {
  const dir = tmp(); dirActual = dir;
  let n = 0;
  const exitosos = [];
  const repo = repoOk({ escribirEstados: async (t, c) => {
    n++;
    await new Promise((r) => setTimeout(r, 20));
    if (n === 1) throw new Error('down');
    exitosos.push(c.map((x) => x.cuit));
    return { noEncontrados: [] };
  } });
  const f = armar(dir, { repo });
  await f.leer('monotributo');
  f.marcarResultado('monotributo', { CUIT: '20111111111', 'Clave Fiscal': 'k' }, 'ok');
  const p1 = f.volcar();
  f.marcarResultado('monotributo', { CUIT: '20222222222', 'Clave Fiscal': 'k' }, 'ok');
  const p2 = f.volcar();
  await Promise.all([p1, p2]);
  assert.deepEqual(exitosos, [['20111111111', '20222222222']]);
  assert.deepEqual(rj('sheets_pendientes.json'), []);
});

test('tipos mixtos: monotributo ok, autonomos falla -> pendientes solo autonomos', async () => {
  const dir = tmp(); dirActual = dir;
  const repo = repoOk({ escribirEstados: async (t) => {
    if (t === 'autonomos') throw new Error('down');
    return { noEncontrados: [] };
  } });
  const f = armar(dir, { repo });
  await f.leer('monotributo'); await f.leer('autonomos');
  f.marcarResultado('monotributo', { CUIT: '20111111111', 'Clave Fiscal': 'k' }, 'ok');
  f.marcarResultado('autonomos', { CUIT: '20222222222', 'Clave Fiscal': 'k' }, 'ok');
  await f.volcar();
  const p = rj('sheets_pendientes.json');
  assert.equal(p.length, 1);
  assert.equal(p[0].tipo, 'autonomos');
  assert.equal(p[0].cambio.cuit, '20222222222');
});

test('falla al escribir pendientes -> vuelve al buffer y se reintenta', async () => {
  const dir = tmp(); dirActual = dir;
  let falla = true;
  const enviados = [];
  const repo = repoOk({ escribirEstados: async (t, c) => {
    if (falla) throw new Error('down');
    enviados.push(c.map((x) => x.cuit)); return { noEncontrados: [] };
  } });
  const f = armar(dir, { repo });
  await f.leer('monotributo');
  f.marcarResultado('monotributo', { CUIT: '20111111111', 'Clave Fiscal': 'k' }, 'ok');
  fs.mkdirSync(path.join(dir, 'sheets_pendientes.json.tmp')); // fuerza el fallo de escritura
  await f.volcar();
  fs.rmdirSync(path.join(dir, 'sheets_pendientes.json.tmp'));
  falla = false;
  await f.volcar();
  assert.deepEqual(enviados, [['20111111111']]);
});

test('leer que falla no deja origen excel viejo', async () => {
  const dir = tmp(); dirActual = dir;
  let conectado = false;
  const f = crearFuenteClientes({
    dataDir: dir, conectado: () => conectado, leerExcel: async () => CL,
    obtenerRepo: async () => { throw new Error('x'); },
  });
  await f.leer('monotributo'); // origen excel
  conectado = true;
  await assert.rejects(f.leer('monotributo'), /no hay copia local/);
  f.marcarResultado('monotributo', CL[0], 'ok');
  await f.volcar();
  assert.equal(rj('sheets_pendientes.json').length, 1);
});
