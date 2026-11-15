const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.NOTARCA_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'notarca-hooks-'));

test('clasificarResultado (arca) mapea símbolos y rutas', () => {
  const arca = require('../src/arca');
  assert.equal(arca.clasificarResultado('/x/a.pdf'), 'ok');
  assert.equal(arca.clasificarResultado({ tipo: 'error', mensaje: 'x' }), 'error');
  assert.equal(arca.clasificarResultado(null), 'error');
  assert.equal(arca.clasificarResultado(undefined), 'error');
  assert.equal(arca.clasificarResultado(''), 'error');
  for (const [nombre, esperado] of [
    ['YA_PAGO', 'yaPago'], ['CAMBIO_CLAVE', 'cambioClave'],
    ['CLAVE_EQUIVOCADA', 'claveEquivocada'], ['METODO_NO_ENCONTRADO', 'metodoNoEncontrado'],
  ]) {
    assert.equal(arca.clasificarResultado(arca._simbolos[nombre]), esperado);
  }
});

test('clasificarResultado (autónomos) mapea símbolos y rutas', () => {
  const aut = require('../src/autonomos');
  assert.equal(aut.clasificarResultado('/x/a.pdf'), 'ok');
  assert.equal(aut.clasificarResultado({ tipo: 'error' }), 'error');
  assert.equal(aut.clasificarResultado(null), 'error');
  assert.equal(aut.clasificarResultado(aut._simbolos.YA_PAGO), 'yaPago');
  assert.equal(aut.clasificarResultado(aut._simbolos.CAMBIO_CLAVE), 'cambioClave');
  assert.equal(aut.clasificarResultado(aut._simbolos.CLAVE_EQUIVOCADA), 'claveEquivocada');
});

test('notificarResultado llama al hook y traga sus errores', async () => {
  const { notificarResultado } = require('../src/arca');
  const recibidos = [];
  await notificarResultado({ onResultado: async (d) => { recibidos.push(d); } }, { cliente: { CUIT: '1' }, resultado: 'ok', ruta: '/a.pdf' }, () => {});
  assert.equal(recibidos.length, 1);
  assert.equal(recibidos[0].resultado, 'ok');

  const logs = [];
  await notificarResultado({ onResultado: async () => { throw new Error('boom'); } }, { cliente: {}, resultado: 'ok' }, (m) => logs.push(m));
  assert.deepEqual(logs, ['  ⚠ Error en hook: boom']);

  await notificarResultado({}, { resultado: 'ok' }, () => {}); // sin hook: no hace nada
  await notificarResultado(undefined, { resultado: 'ok' }, () => {});
});
