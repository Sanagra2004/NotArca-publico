const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { crearFakeGoogle } = require('./helpers/fakeGoogle');
const { crearRepoPlanilla } = require('../src/google/sheets');
const {
  aplicarOperaciones, seleccionadas, normalizarPeriodo, crearRegistroDeudas, ENCABEZADO,
} = require('../src/google/deudas');
const { periodosAdeudados } = require('../src/deuda');

const sinEspera = async () => {};
const fila = (cliente, cuit, periodo, generar = false, estado = '') => ({ cliente, cuit, periodo, generar, estado });

test('periodosAdeudados: solo meses anteriores al actual, sin repetir y ordenados', () => {
  const lineas = [
    'Monotributo 10/2026 $ 100', 'Monotributo 9/2026 $ 100', 'Obra social 10/2026 $ 50',
    'Monotributo 12/2026', 'sin periodo',
  ];
  assert.deepEqual(periodosAdeudados(lineas, '11/2026'), ['09/2026', '10/2026']);
  assert.deepEqual(periodosAdeudados(['01/2027'], '11/2026'), []);
  assert.deepEqual(periodosAdeudados(['12/2025'], '01/2026'), ['12/2025']);
});

test('normalizarPeriodo acepta M/AAAA y MM-AAAA', () => {
  assert.equal(normalizarPeriodo('9/2026'), '09/2026');
  assert.equal(normalizarPeriodo(' 10-2026 '), '10/2026');
  assert.equal(normalizarPeriodo('13/2026'), null);
  assert.equal(normalizarPeriodo(''), null);
});

test('detectar: agrega meses nuevos sin tildar, conserva tildes y saca los pagados', () => {
  const previas = [
    fila('Ana', '27-11111111-1', '08/2026', true, ''),
    fila('Ana', '27-11111111-1', '09/2026', true, 'VEP generado 01/10 10:00'),
    fila('Beto', '20-22222222-2', '07/2026', true, ''),
  ];
  const out = aplicarOperaciones(previas, [
    { op: 'detectar', cuit: '27111111111', nombre: 'Ana', periodos: ['10/2026', '09/2026'] },
  ]);
  assert.deepEqual(out, [
    fila('Ana', '27-11111111-1', '09/2026', true, 'VEP generado 01/10 10:00'),
    fila('Ana', '27111111111', '10/2026', false, ''),
    fila('Beto', '20-22222222-2', '07/2026', true, ''), // otro cliente: intacto
  ]);
});

test('detectar con lista vacía borra los meses de ese cliente', () => {
  const out = aplicarOperaciones([fila('Ana', '27111111111', '08/2026', true)], [
    { op: 'detectar', cuit: '27-11111111-1', nombre: 'Ana', periodos: [] },
  ]);
  assert.deepEqual(out, []);
});

test('resultado: ok destilda, yaPago saca la fila, error anota el motivo y deja la tilde', () => {
  const previas = [
    fila('Ana', '27111111111', '08/2026', true),
    fila('Ana', '27111111111', '09/2026', true),
    fila('Ana', '27111111111', '10/2026', true),
  ];
  const fecha = new Date(2026, 10, 14, 9, 5).toISOString();
  const out = aplicarOperaciones(previas, [
    { op: 'resultado', cuit: '27111111111', periodo: '08/2026', resultado: 'ok', fecha },
    { op: 'resultado', cuit: '27111111111', periodo: '9/2026', resultado: 'yaPago', fecha },
    { op: 'resultado', cuit: '27111111111', periodo: '10/2026', resultado: 'error', mensaje: 'Timeout', fecha },
    { op: 'resultado', cuit: '27111111111', periodo: '05/2026', resultado: 'ok', fecha }, // no existe: se ignora
  ]);
  assert.deepEqual(out, [
    fila('Ana', '27111111111', '08/2026', false, 'VEP generado 14/11 09:05'),
    fila('Ana', '27111111111', '10/2026', true, 'Error 14/11 09:05: Timeout'),
  ]);
  assert.deepEqual(seleccionadas(out), [{ cuit: '27111111111', cliente: 'Ana', periodo: '10/2026' }]);
});

async function armarPlanilla() {
  const g = crearFakeGoogle();
  const { id } = await g.sheets.crearPlanilla('NotArca – Clientes', [
    { titulo: 'Monotributo', filas: [['Nombre', 'CUIT', 'Clave Fiscal']] },
  ], { notarca: 'clientes' });
  return { g, id, repo: crearRepoPlanilla({ api: g, spreadsheetId: id, esperar: sinEspera }) };
}

test('repo: crea la hoja Deudas, escribe filas con casillas y las relee', async () => {
  const { g, id, repo } = await armarPlanilla();
  await repo.aplicarDeudas([
    { op: 'detectar', cuit: '20222222222', cuitMostrar: '20-22222222-2', nombre: 'Beto', periodos: ['09/2026'] },
    { op: 'detectar', cuit: '27111111111', cuitMostrar: '27-11111111-1', nombre: 'Ana', periodos: ['10/2026', '08/2026'] },
  ]);
  const hoja = g.planillas[id].hojas.Deudas;
  assert.deepEqual(hoja[0], ENCABEZADO);
  assert.deepEqual(hoja.slice(1), [
    ['Ana', '27-11111111-1', '08/2026', 'false'],
    ['Ana', '27-11111111-1', '10/2026', 'false'],
    ['Beto', '20-22222222-2', '09/2026', 'false'],
  ]);
  const validacion = g.planillas[id].formatos.find((f) => f.setDataValidation && f.setDataValidation.rule);
  assert.equal(validacion.setDataValidation.rule.condition.type, 'BOOLEAN');
  assert.equal(validacion.setDataValidation.range.endRowIndex, 4);

  // El usuario tilda un mes en la planilla ("VERDADERO" en una planilla en español).
  hoja[2][3] = 'VERDADERO';
  const leidas = await repo.leerDeudas();
  assert.deepEqual(seleccionadas(leidas), [{ cuit: '27-11111111-1', cliente: 'Ana', periodo: '10/2026' }]);
});

test('repo: al achicarse la lista se limpian las filas que sobran', async () => {
  const { g, id, repo } = await armarPlanilla();
  await repo.aplicarDeudas([{ op: 'detectar', cuit: '27111111111', nombre: 'Ana', periodos: ['08/2026', '09/2026', '10/2026'] }]);
  await repo.aplicarDeudas([{ op: 'detectar', cuit: '27111111111', nombre: 'Ana', periodos: ['10/2026'] }]);
  const hoja = g.planillas[id].hojas.Deudas;
  assert.equal(hoja.length, 2);
  assert.equal(hoja[1][2], '10/2026');
  assert.equal(g.contar('sheets.agregarHoja'), 1); // la hoja se crea una sola vez
});

test('registro: si Google falla queda pendiente y se aplica en el próximo volcado', async () => {
  const { g, repo } = await armarPlanilla();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'notarca-deudas-'));
  let conRed = false;
  const registro = crearRegistroDeudas({
    dataDir, conectado: () => true,
    obtenerRepo: async () => { if (!conRed) throw new Error('sin internet'); return repo; },
  });
  registro.registrar({ op: 'detectar', cuit: '27-11111111-1', nombre: 'Ana', periodos: ['09/2026'] });
  const r1 = await registro.volcar();
  assert.equal(r1.ok, false);
  assert.equal(registro.pendientes(), 1);
  assert.ok(fs.existsSync(path.join(dataDir, 'deudas_pendientes.json')));

  conRed = true;
  const r2 = await registro.volcar();
  assert.equal(r2.ok, true);
  assert.equal(r2.filas.length, 1);
  assert.equal(r2.filas[0].cuit, '27-11111111-1');
  assert.equal(registro.pendientes(), 0);
  assert.equal(g.contar('sheets.agregarHoja'), 1);
});

test('registro: sin Google conectado no registra nada', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'notarca-deudas-'));
  const registro = crearRegistroDeudas({ dataDir, conectado: () => false, obtenerRepo: async () => null });
  registro.registrar({ op: 'detectar', cuit: '27111111111', nombre: 'Ana', periodos: ['09/2026'] });
  assert.equal(registro.pendientes(), 0);
});
