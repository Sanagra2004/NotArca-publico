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
  assert.equal(c._claveRoja, true);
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
