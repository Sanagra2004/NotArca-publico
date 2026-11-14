const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.NOTARCA_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'notarca-wa-'));

const { atrasadosPendientes, marcarAtrasadoEnviado, armarMensaje } = require('../src/whatsapp');
const { nombrePdfVep } = require('../src/arca');

test('nombrePdfVep: mes actual y mes atrasado', () => {
  assert.equal(nombrePdfVep('20111111112'), 'VEP_20111111112.pdf');
  assert.equal(nombrePdfVep('20111111112', '09/2026'), 'VEP_20111111112_09-2026.pdf');
});

test('atrasadosPendientes lista los del CUIT en orden y saltea los ya enviados', () => {
  const carpeta = fs.mkdtempSync(path.join(os.tmpdir(), 'notarca-veps-'));
  const registro = path.join(carpeta, 'enviados.json');
  for (const n of ['VEP_20111111112.pdf', 'VEP_20111111112_10-2026.pdf', 'VEP_20111111112_09-2026.pdf',
    'VEP_201111111120_09-2026.pdf', 'VEP_27222222223_09-2026.pdf']) {
    fs.writeFileSync(path.join(carpeta, n), '%PDF');
  }
  const lista = atrasadosPendientes('20111111112', carpeta, registro);
  assert.deepEqual(lista.map((x) => x.periodo), ['09/2026', '10/2026']);

  marcarAtrasadoEnviado(lista[0].rutaPdf, registro);
  assert.deepEqual(atrasadosPendientes('20111111112', carpeta, registro).map((x) => x.periodo), ['10/2026']);

  // Si se vuelve a generar (fecha nueva), se manda otra vez.
  const futuro = new Date(Date.now() + 60000);
  fs.utimesSync(lista[0].rutaPdf, futuro, futuro);
  assert.deepEqual(atrasadosPendientes('20111111112', carpeta, registro).map((x) => x.periodo), ['09/2026', '10/2026']);
});

test('armarMensaje con período usa el mes del VEP atrasado', () => {
  assert.equal(armarMensaje('Hola {nombre}, VEP de {mes} {anio}', 'Ana', '09/2026'), 'Hola Ana, VEP de septiembre 2026');
});
