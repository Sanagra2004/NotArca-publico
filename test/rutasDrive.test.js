const test = require('node:test');
const assert = require('node:assert/strict');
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
