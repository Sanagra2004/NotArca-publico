// src/google/migrar.js
// Migracion unica: crea la planilla "NotArca – Clientes" desde los Excel existentes.

const fs = require('fs');
const path = require('path');
const ExcelJS = require('exceljs');
const { esRojo, valorCelda } = require('../excel');
const { mapearEncabezados, huellaClave } = require('../formatoClientes');
const { buscarPlanilla } = require('./sheets');

const TITULO = 'NotArca – Clientes';
const HOJAS = { monotributo: 'Monotributo', autonomos: 'Autónomos' };
const ENCABEZADO_STANDARD = ['Nombre', 'CUIT', 'Clave Fiscal', 'Teléfono', 'Método de Pago'];
const METODOS = ['QR', 'Pagar', 'PagoMisCuentas', 'Interbanking', 'XN Group'];
const ESTADOS = ['OK', 'No funciona', 'Sin verificar'];

async function leerExcel(ruta) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(ruta);
  const ws = wb.worksheets[0];
  if (!ws) throw new Error(`El Excel no tiene hojas: ${ruta}`);

  const cab = [];
  ws.getRow(1).eachCell({ includeEmpty: true }, (cell, n) => { cab[n - 1] = valorCelda(cell); });
  for (let i = 0; i < cab.length; i++) if (cab[i] === undefined) cab[i] = '';
  while (cab.length && cab[cab.length - 1] === '') cab.pop();

  const { idx, faltantesNotarca } = mapearEncabezados(cab);
  const encabezado = [...cab, ...faltantesNotarca];
  const col = mapearEncabezados(encabezado).idx;

  const filas = [];
  ws.eachRow({ includeEmpty: false }, (row, n) => {
    if (n === 1) return;
    const fila = encabezado.map((_, i) => (i < cab.length ? valorCelda(row.getCell(i + 1)) : ''));
    if (fila.every((v) => v === '')) return;
    const cellClave = row.getCell(idx['Clave Fiscal'] + 1);
    const clave = fila[col['Clave Fiscal']];
    if (clave && esRojo(cellClave.font && cellClave.font.color)) {
      fila[col['Estado clave']] = 'No funciona';
      fila[col['_huella']] = huellaClave(fila[col.CUIT], clave);
    } else if (!fila[col['Estado clave']]) {
      fila[col['Estado clave']] = 'Sin verificar';
    }
    filas.push(fila);
  });
  return { encabezado, filas };
}

function hojaVacia() {
  const { faltantesNotarca } = mapearEncabezados(ENCABEZADO_STANDARD);
  return { encabezado: [...ENCABEZADO_STANDARD, ...faltantesNotarca], filas: [] };
}

function requestsDeFormato(sheetId, encabezado) {
  const col = mapearEncabezados(encabezado).idx;
  const rango = (c, extra = {}) => ({ sheetId, startColumnIndex: c, endColumnIndex: c + 1, ...extra });
  const out = [];
  for (const campo of ['CUIT', 'Clave Fiscal', 'Teléfono']) {
    if (!(campo in col)) continue;
    out.push({ repeatCell: {
      range: rango(col[campo], { startRowIndex: 1 }),
      cell: { userEnteredFormat: { numberFormat: { type: 'TEXT' } } },
      fields: 'userEnteredFormat.numberFormat',
    } });
  }
  const lista = (campo, valores) => {
    if (!(campo in col)) return;
    out.push({ setDataValidation: {
      range: rango(col[campo], { startRowIndex: 1 }),
      rule: {
        condition: { type: 'ONE_OF_LIST', values: valores.map((v) => ({ userEnteredValue: v })) },
        strict: false, showCustomUi: true,
      },
    } });
  };
  lista('Método de Pago', METODOS);
  lista('Estado clave', ESTADOS);
  out.push({ addConditionalFormatRule: {
    index: 0,
    rule: {
      ranges: [rango(col['Estado clave'], { startRowIndex: 1 })],
      booleanRule: {
        condition: { type: 'TEXT_EQ', values: [{ userEnteredValue: 'No funciona' }] },
        format: { backgroundColor: { red: 0.96, green: 0.8, blue: 0.8 } },
      },
    },
  } });
  out.push({ updateDimensionProperties: {
    range: { sheetId, dimension: 'COLUMNS', startIndex: col['_huella'], endIndex: col['_huella'] + 1 },
    properties: { hiddenByUser: true },
    fields: 'hiddenByUser',
  } });
  out.push({ updateSheetProperties: {
    properties: { sheetId, gridProperties: { frozenRowCount: 1 } },
    fields: 'gridProperties.frozenRowCount',
  } });
  return out;
}

function destinoRenombrado(ruta) {
  const dir = path.dirname(ruta);
  const base = path.basename(ruta, path.extname(ruta));
  let destino = path.join(dir, `${base}_migrado.xlsx`);
  for (let n = 2; fs.existsSync(destino); n++) destino = path.join(dir, `${base}_migrado_${n}.xlsx`);
  return destino;
}

async function migrarExcel({ api, rutaMonotributo, rutaAutonomos, log = () => {} }) {
  const existente = await buscarPlanilla(api);
  if (existente) throw new Error(`Ya existe una planilla de NotArca: ${api.sheets.url(existente.id)}`);

  const datos = {
    monotributo: rutaMonotributo ? await leerExcel(rutaMonotributo) : hojaVacia(),
    autonomos: rutaAutonomos ? await leerExcel(rutaAutonomos) : hojaVacia(),
  };

  const hojas = Object.keys(HOJAS).map((t) => ({
    titulo: HOJAS[t], filas: [datos[t].encabezado, ...datos[t].filas],
  }));
  const { id, url, hojaIds } = await api.sheets.crearPlanilla(TITULO, hojas, { notarca: 'clientes' });

  const requests = Object.keys(HOJAS).flatMap((t) => requestsDeFormato(hojaIds[HOJAS[t]], datos[t].encabezado));
  try {
    await api.sheets.formatear(id, requests);
  } catch (e) {
    throw new Error(`La planilla se creó pero falló el formato (${e.message}). Revisala en ${url}; los Excel no se renombraron.`);
  }

  for (const ruta of [rutaMonotributo, rutaAutonomos]) {
    if (ruta) fs.renameSync(ruta, destinoRenombrado(ruta));
  }

  const filas = { monotributo: datos.monotributo.filas.length, autonomos: datos.autonomos.filas.length };
  log(`Migración lista: ${filas.monotributo} de Monotributo y ${filas.autonomos} de Autónomos en ${url}`);
  return { spreadsheetId: id, url, filas };
}

module.exports = { migrarExcel };
