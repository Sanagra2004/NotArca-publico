const test = require('node:test');
const assert = require('node:assert/strict');
const { esClaveEquivocada } = require('../src/arcaLogin');

test('esClaveEquivocada: mensajes de clave incorrecta', () => {
  for (const m of ['Clave incorrecta', 'La contraseña ingresada no es válida', 'Password incorrect', 'CLAVE O USUARIO INCORRECTOS']) {
    assert.equal(esClaveEquivocada(m), true, m);
  }
});

test('esClaveEquivocada: bloqueos y servicio caído no son clave equivocada', () => {
  for (const m of [
    'Su clave fiscal se encuentra bloqueada',
    'Usuario bloqueado por intentos fallidos de clave',
    'Servicio no disponible, intente más tarde',
    'Clave: intente nuevamente mas tarde',
    'El sistema está temporalmente fuera de servicio (clave)',
    'Error: contraseña – servicio no disponible',
  ]) {
    assert.equal(esClaveEquivocada(m), false, m);
  }
});

test('esClaveEquivocada: sin texto de error -> false', () => {
  assert.equal(esClaveEquivocada(''), false);
  assert.equal(esClaveEquivocada(undefined), false);
  assert.equal(esClaveEquivocada('Error inesperado'), false);
});
