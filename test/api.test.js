const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { crearApi, TIMEOUT_MS, TIMEOUT_PDF_MS } = require('../src/google/api');

// googleapis falso que registra las opciones (2º argumento) de cada llamada.
function libFalsa() {
  const llamadas = [];
  const metodo = (nombre, data) => async (params, opciones) => {
    llamadas.push({ nombre, opciones });
    if (params && params.media && params.media.body && params.media.body.destroy) params.media.body.destroy();
    return { data };
  };
  const lib = {
    drive: () => ({ files: {
      list: metodo('files.list', { files: [] }),
      create: metodo('files.create', { id: 'x' }),
      update: metodo('files.update', {}),
    } }),
    sheets: () => ({ spreadsheets: {
      create: metodo('spreadsheets.create', { spreadsheetId: 's', sheets: [] }),
      batchUpdate: metodo('spreadsheets.batchUpdate', { replies: [{ addSheet: { properties: { sheetId: 7 } } }] }),
      get: metodo('spreadsheets.get', { sheets: [{ properties: { title: 'Deudas', sheetId: 7 } }] }),
      values: {
        get: metodo('values.get', { values: [] }),
        batchUpdate: metodo('values.batchUpdate', {}),
        clear: metodo('values.clear', {}),
      },
    } }),
  };
  return { lib, llamadas };
}

test('crearApi pone timeout en cada llamada: 30 s metadatos, 120 s PDFs', async () => {
  assert.equal(TIMEOUT_MS, 30000);
  assert.equal(TIMEOUT_PDF_MS, 120000);
  const { lib, llamadas } = libFalsa();
  const api = crearApi({}, { googleLib: lib });
  const pdf = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'notarca-api-')), 'a.pdf');
  fs.writeFileSync(pdf, '%PDF');

  await api.drive.buscar({ nombre: 'a' });
  await api.drive.crearCarpeta('a', null);
  await api.sheets.crearPlanilla('t', [], { notarca: 'clientes' });
  await api.sheets.leer('s', 'A1');
  await api.sheets.escribir('s', []);
  await api.sheets.formatear('s', []);
  await api.sheets.leer('s', 'A1', { sinFormato: true });
  await api.sheets.limpiar('s', 'A2:E');
  assert.deepEqual(await api.sheets.hojas('s'), { Deudas: 7 });
  assert.equal(await api.sheets.agregarHoja('s', 'Deudas'), 7);
  const meta = llamadas.length;
  await api.drive.subirPdf({ nombre: 'a.pdf', padreId: 'p', rutaLocal: pdf });
  await api.drive.reemplazarPdf('f', pdf);

  assert.equal(llamadas.length, meta + 2);
  for (const l of llamadas.slice(0, meta)) assert.equal(l.opciones?.timeout, 30000, l.nombre);
  for (const l of llamadas.slice(meta)) assert.equal(l.opciones?.timeout, 120000, l.nombre);
});
