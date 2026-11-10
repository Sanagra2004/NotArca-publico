// src/excel.js
// Lectura del Excel de clientes con detección de claves "rojas" (no funcionan).
// Usa exceljs para poder leer el color de fuente de cada celda.

const fs = require('fs');
const ExcelJS = require('exceljs');
const { EXCEL_PATH, elegirExcel } = require('./config');
const { mapearEncabezados, armarCliente, normalizarMetodoPago } = require('./formatoClientes');

function esRojo(color) {
  if (!color) return false;
  const argb = (color.argb || color.rgb || '').toString().toUpperCase();
  if (!argb) return false;
  let r, g, b;
  if (argb.length === 8) {
    r = parseInt(argb.slice(2, 4), 16);
    g = parseInt(argb.slice(4, 6), 16);
    b = parseInt(argb.slice(6, 8), 16);
  } else if (argb.length === 6) {
    r = parseInt(argb.slice(0, 2), 16);
    g = parseInt(argb.slice(2, 4), 16);
    b = parseInt(argb.slice(4, 6), 16);
  } else {
    return false;
  }
  return r >= 180 && g <= 80 && b <= 80;
}

// Convierte el valor de una celda de exceljs a texto recortado.
function valorCelda(cell) {
  const v = cell.value;
  if (v && typeof v === 'object') {
    if ('text' in v) return String(v.text || '').trim();
    if ('richText' in v) return v.richText.map(t => t.text).join('').trim();
    if ('result' in v) return String(v.result ?? '').trim();
  }
  return String(v ?? '').trim();
}

async function leerClientes(rutaExcel = EXCEL_PATH) {
  if (!fs.existsSync(rutaExcel)) {
    throw new Error(`No se encontro el archivo Excel en: ${rutaExcel}`);
  }
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(rutaExcel);
  const ws = wb.worksheets[0];
  if (!ws) throw new Error('El Excel no tiene hojas.');

  const encabezados = [];
  ws.getRow(1).eachCell({ includeEmpty: true }, (cell, colNumber) => {
    encabezados[colNumber - 1] = cell.value;
  });
  const { idx } = mapearEncabezados(Array.from(encabezados, v => (v == null ? '' : v)));

  const clientes = [];
  ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber === 1) return;
    const get = (campo) => {
      if (!(campo in idx)) return '';
      const cell = row.getCell(idx[campo] + 1);
      return valorCelda(cell);
    };
    const valores = {};
    for (const campo of Object.keys(idx)) valores[campo] = get(campo);

    if ('Clave Fiscal' in idx) {
      const cellClave = row.getCell(idx['Clave Fiscal'] + 1);
      valores._claveRoja = esRojo(cellClave.font && cellClave.font.color);
    }

    const cliente = armarCliente(valores, rowNumber);
    if (cliente) clientes.push(cliente);
  });
  return clientes;
}

function verificarDatos(clientes) {
  const sep = '='.repeat(60);
  console.log(`\n${sep}\n  Clientes encontrados: ${clientes.length}\n${sep}`);
  const procesables = clientes.filter(c => !c._saltar);
  const saltados = clientes.filter(c => c._saltar);
  const sinTel = clientes.filter(c => !c._saltar && c._sinTelefono);
  console.log(`  Procesables (VEPs): ${procesables.length}`);
  console.log(`  Sin telefono (no recibiran WhatsApp): ${sinTel.length}`);
  console.log(`  Saltados (clave roja/vacia): ${saltados.length}\n`);
  clientes.forEach((c, i) => {
    const tag = c._saltar ? 'SALTAR' : (c._sinTelefono ? 'sin tel' : 'OK');
    console.log(`  [${tag.padEnd(7)}] #${i + 1}  ${c.Nombre}`);
    console.log(`              CUIT: ${c.CUIT}  Tel: ${c['Teléfono'] || '(vacio)'}`);
    if (c._saltar) console.log(`              Razon: ${c._razonesSaltar.join(', ')}`);
  });
  console.log('');
}

/**
 * Lee clientes autónomos desde archivo autonomos.xlsx o autonomos_actualizado.xlsx
 */
async function leerAutonomos() {
  const rutaAutonomos = elegirExcel('autonomo');
  return leerClientes(rutaAutonomos);
}

module.exports = { esRojo, valorCelda, leerClientes, leerAutonomos, verificarDatos, normalizarMetodoPago };
