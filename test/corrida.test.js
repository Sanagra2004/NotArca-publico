const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.NOTARCA_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'notarca-corrida-'));

const { crearApp, crearSincronizador } = require('../src/server');

// Stub de GoogleNotArca que registra el orden de las llamadas.
function stubGoogle({ conectado = true } = {}) {
  const orden = [];
  const encolados = [];
  const google = {
    fuente: {
      leer: async () => ({ clientes: [], origen: 'sheets', aviso: null }),
      marcarResultado: (tipo, cliente, resultado) => orden.push(`marcar:${tipo}:${resultado}`),
      volcar: async () => { orden.push('volcar'); },
    },
    cola: {
      encolar: (item) => { orden.push('encolar'); encolados.push(item); },
      terminar: async () => { orden.push('terminar'); },
      reintentarPendientes: async () => { orden.push('reintentarPendientes'); return { subidos: 0, pendientes: 0 }; },
      estado: () => ({ subidos: 1, pendientes: 0, errores: 0 }),
      onCambio() {},
    },
    estado: async () => ({}), conectar: async () => {}, desconectar() {},
    migrar: async () => ({ url: 'u', filas: {} }), reintentar: async () => ({ subidos: 0, pendientes: 0 }),
    estaConectado: () => conectado,
  };
  return { google, orden, encolados };
}

const cliente = (nombre, cuit) => ({ Nombre: nombre, CUIT: cuit, 'Clave Fiscal': 'x' });

test('onResultado: marcarResultado y enseguida volcar (sin esperar)', async () => {
  const { google, orden } = stubGoogle();
  let resolver;
  google.fuente.volcar = () => { orden.push('volcar'); return new Promise((r) => { resolver = r; }); };
  const { hooksPara } = crearSincronizador({ google, emit: () => {} });
  await hooksPara('monotributo').onResultado({ cliente: cliente('A', '20-1'), resultado: 'yaPago' });
  assert.deepEqual(orden, ['marcar:monotributo:yaPago', 'volcar']);
  resolver();
});

test('onResultado: encola solo si está conectado y el resultado es ok con ruta', async () => {
  const con = stubGoogle();
  const h = crearSincronizador({ google: con.google, emit: () => {} }).hooksPara('autonomos');
  await h.onResultado({ cliente: cliente('A', '20-11111111-2'), resultado: 'ok', ruta: '/x/AUTONOMO_1.pdf' });
  await h.onResultado({ cliente: cliente('B', '2'), resultado: 'yaPago', ruta: '/x/b.pdf' });
  await h.onResultado({ cliente: cliente('C', '3'), resultado: 'ok' });
  assert.equal(con.encolados.length, 1);
  assert.equal(con.encolados[0].rutaLocal, '/x/AUTONOMO_1.pdf');
  assert.equal(con.encolados[0].cuit, '20111111112');
  assert.equal(con.encolados[0].tipo, 'autonomos');
  assert.match(con.encolados[0].periodo, /^\d{2}\/\d{4}$/);

  const sin = stubGoogle({ conectado: false });
  const h2 = crearSincronizador({ google: sin.google, emit: () => {} }).hooksPara('monotributo');
  await h2.onResultado({ cliente: cliente('A', '1'), resultado: 'ok', ruta: '/x/a.pdf' });
  assert.deepEqual(sin.encolados, []);
  assert.ok(!sin.orden.includes('volcar'));
});

test('cerrarCorrida: volcar, terminar, reintentarPendientes y lista de "No funciona"', async () => {
  const { google, orden } = stubGoogle();
  const lineas = [];
  const s = crearSincronizador({ google, emit: (m) => lineas.push(m) });
  const h = s.hooksPara('monotributo');
  await h.onResultado({ cliente: cliente('Ana', '1'), resultado: 'claveEquivocada' });
  await h.onResultado({ cliente: cliente('Beto', '2'), resultado: 'ok' });
  await h.onResultado({ cliente: cliente('Ceci', '3'), resultado: 'claveEquivocada' });
  orden.length = 0;
  await s.cerrarCorrida(h);
  assert.deepEqual(orden, ['volcar', 'terminar', 'reintentarPendientes']);
  assert.ok(lineas.includes('Marcados como "No funciona" en la planilla: Ana, Ceci'), lineas.join('\n'));
  assert.ok(lineas.some((l) => /^Drive: /.test(l)));
});

test('cerrarCorrida sin Google: no reintenta ni lista marcados', async () => {
  const { google, orden } = stubGoogle({ conectado: false });
  const lineas = [];
  const s = crearSincronizador({ google, emit: (m) => lineas.push(m) });
  const h = s.hooksPara('monotributo');
  await h.onResultado({ cliente: cliente('Ana', '1'), resultado: 'claveEquivocada' });
  orden.length = 0;
  await s.cerrarCorrida(h);
  assert.deepEqual(orden, ['volcar', 'terminar']);
  assert.deepEqual(lineas, []);
});

test('cerrarCorrida sin marcados no emite la línea de "No funciona"', async () => {
  const { google } = stubGoogle();
  const lineas = [];
  const s = crearSincronizador({ google, emit: (m) => lineas.push(m) });
  await s.cerrarCorrida(s.hooksPara('autonomos'));
  assert.ok(!lineas.some((l) => /No funciona/.test(l)));
});

// ── 409 cuando hay una tarea en curso ──
let server; let base; let liberar;
before(async () => {
  const { google } = stubGoogle();
  google.migrar = () => new Promise((r) => { liberar = () => r({ url: 'u', filas: { monotributo: 0, autonomos: 0 } }); });
  server = crearApp({ google }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }));

test('migrar y reintentar-subidas devuelven 409 si hay una tarea en curso', async () => {
  const post = (r) => fetch(`${base}/api/google/${r}`, { method: 'POST' });
  const primera = post('migrar');
  await new Promise((r) => setTimeout(r, 50));
  const m = await post('migrar');
  assert.equal(m.status, 409);
  assert.equal((await m.json()).ok, false);
  const s = await post('reintentar-subidas');
  assert.equal(s.status, 409);
  liberar();
  assert.equal((await (await primera).json()).ok, true);
  const despues = await post('reintentar-subidas');
  assert.equal(despues.status, 200);
});
