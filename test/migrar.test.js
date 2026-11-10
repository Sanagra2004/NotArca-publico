const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'notarca-migrar-data-'));
process.env.NOTARCA_DATA_DIR = tmp;
const ExcelJS = require('exceljs');
const { crearFakeGoogle } = require('./helpers/fakeGoogle');
const { migrarExcel } = require('../src/google/migrar');

async function crearXlsx(encabezados, filas, rojos = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notarca-xlsx-'));
  const ruta = path.join(dir, 'clientes.xlsx');
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Hoja1');
  ws.addRow(encabezados);
  filas.forEach((f, i) => {
    const row = ws.addRow(f);
    if (rojos.includes(i)) row.getCell(encabezados.indexOf('Clave Fiscal') + 1).font = { color: { argb: 'FFFF0000' } };
  });
  await wb.xlsx.writeFile(ruta);
  return ruta;
}
const ENC = ['Nombre', 'CUIT', 'Clave Fiscal', 'Teléfono', 'Método de Pago'];
const FILAS = [['Ana', '20111111112', 'abc', '1155', 'QR'], ['Beto', '20222222223', 'rojo1', '1166', 'Pagar']];
const reqs = (g, id) => g.planillas[id].formatos;

test('migra, marca rojos como No funciona y renombra', async () => {
  const g = crearFakeGoogle();
  const xlsx = await crearXlsx(ENC, FILAS, [1]);
  const r = await migrarExcel({ api: g, rutaMonotributo: xlsx, rutaAutonomos: null, log: () => {} });
  const filas = g.planillas[r.spreadsheetId].hojas.Monotributo;
  const iEstado = filas[0].indexOf('Estado clave');
  assert.deepEqual(filas[0], [...ENC, 'Estado clave', 'Último chequeo', '_huella']);
  assert.deepEqual(filas.slice(1).map(f => f[iEstado]), ['Sin verificar', 'No funciona']);
  assert.match(filas[2][filas[0].indexOf('_huella')], /^[0-9a-f]{12}$/);
  assert.equal(filas[1][filas[0].indexOf('_huella')], '');
  assert.ok(fs.existsSync(xlsx.replace('.xlsx', '_migrado.xlsx')));
  assert.ok(!fs.existsSync(xlsx));
  assert.equal(g.contar('sheets.formatear'), 1);
  assert.deepEqual(r.filas, { monotributo: 2, autonomos: 0 });
  assert.equal(g.planillas[r.spreadsheetId].titulo, 'NotArca – Clientes');
  assert.deepEqual(g.planillas[r.spreadsheetId].hojas['Autónomos'], [[...ENC, 'Estado clave', 'Último chequeo', '_huella']]);
});

test('ya existe planilla -> error y no renombra', async () => {
  const g = crearFakeGoogle();
  const xlsx = await crearXlsx(ENC, FILAS);
  await migrarExcel({ api: g, rutaMonotributo: xlsx, rutaAutonomos: null });
  const xlsx2 = await crearXlsx(ENC, FILAS);
  await assert.rejects(migrarExcel({ api: g, rutaMonotributo: xlsx2, rutaAutonomos: null }), /Ya existe/);
  assert.ok(fs.existsSync(xlsx2));
  assert.ok(!fs.existsSync(xlsx2.replace('.xlsx', '_migrado.xlsx')));
});

test('falla formatear -> no renombra y avisa', async () => {
  const g = crearFakeGoogle();
  const xlsx = await crearXlsx(ENC, FILAS);
  g.fallar('sheets.formatear', new Error('boom'));
  await assert.rejects(migrarExcel({ api: g, rutaMonotributo: xlsx, rutaAutonomos: null }), /formato.*https:\/\/docs\.google/s);
  assert.ok(fs.existsSync(xlsx));
  assert.ok(!fs.existsSync(xlsx.replace('.xlsx', '_migrado.xlsx')));
});

test('_migrado existente -> _migrado_2, sin sobrescribir', async () => {
  const g = crearFakeGoogle();
  const xlsx = await crearXlsx(ENC, FILAS);
  const m1 = xlsx.replace('.xlsx', '_migrado.xlsx');
  fs.writeFileSync(m1, 'previo');
  await migrarExcel({ api: g, rutaMonotributo: xlsx, rutaAutonomos: null });
  assert.equal(fs.readFileSync(m1, 'utf8'), 'previo');
  assert.ok(fs.existsSync(xlsx.replace('.xlsx', '_migrado_2.xlsx')));
});

test('columna extra se conserva y formatos apuntan a columnas correctas', async () => {
  const g = crearFakeGoogle();
  const enc = ['Nombre', 'CUIT', 'Clave Fiscal', 'Observaciones', 'Teléfono', 'Método de Pago'];
  const xlsx = await crearXlsx(enc, [['Ana', '20111111112', 'abc', 'nota', '1155', 'QR']]);
  const auto = await crearXlsx(ENC, FILAS);
  const r = await migrarExcel({ api: g, rutaMonotributo: xlsx, rutaAutonomos: auto });
  const cab = g.planillas[r.spreadsheetId].hojas.Monotributo[0];
  assert.deepEqual(cab, [...enc, 'Estado clave', 'Último chequeo', '_huella']);
  assert.equal(r.filas.autonomos, 2);
  const rs = reqs(g, r.spreadsheetId);
  const texto = rs.find(q => q.repeatCell && q.repeatCell.range.sheetId === 0 && q.repeatCell.range.startColumnIndex === 1);
  assert.equal(texto.repeatCell.cell.userEnteredFormat.numberFormat.type, 'TEXT');
  assert.equal(texto.repeatCell.range.startRowIndex, 1);
  assert.ok(rs.some(q => q.repeatCell && q.repeatCell.range.sheetId === 0 && q.repeatCell.range.startColumnIndex === 4));
  const clave = rs.find(q => q.repeatCell && q.repeatCell.range.sheetId === 0 && q.repeatCell.range.startColumnIndex === 2);
  assert.ok(clave, 'la columna Clave Fiscal se formatea como texto');
  assert.equal(clave.repeatCell.cell.userEnteredFormat.numberFormat.type, 'TEXT');
  assert.equal(clave.repeatCell.range.startRowIndex, 1);
  const oculta = rs.find(q => q.updateDimensionProperties && q.updateDimensionProperties.range.sheetId === 0);
  assert.equal(oculta.updateDimensionProperties.range.startIndex, cab.indexOf('_huella'));
  assert.equal(oculta.updateDimensionProperties.properties.hiddenByUser, true);
  const val = rs.filter(q => q.setDataValidation && q.setDataValidation.range.sheetId === 1);
  assert.equal(val.length, 2);
  assert.ok(rs.some(q => q.addConditionalFormatRule && q.addConditionalFormatRule.rule.ranges[0].sheetId === 1));
  assert.equal(rs.filter(q => q.updateSheetProperties).length, 2);
  assert.equal(g.contar('sheets.formatear'), 1);
});

test('sin columnas CUIT/Clave propaga el error y no crea ni renombra', async () => {
  const g = crearFakeGoogle();
  const xlsx = await crearXlsx(['Nombre', 'Otro'], [['a', 'b']]);
  await assert.rejects(migrarExcel({ api: g, rutaMonotributo: xlsx, rutaAutonomos: null }), /CUIT/);
  assert.equal(g.contar('sheets.crearPlanilla'), 0);
  assert.ok(fs.existsSync(xlsx));
});
