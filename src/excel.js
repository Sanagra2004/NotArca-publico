// src/excel.js
// Lectura del Excel de clientes con detección de claves "rojas" (no funcionan).
// Usa exceljs para poder leer el color de fuente de cada celda.

const fs = require('fs');
const ExcelJS = require('exceljs');
const { EXCEL_PATH, elegirExcel } = require('./config');

function norm(s) {
  return String(s || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().trim();
}

const ALIAS = {
  'contribuyente':   'Nombre',
  'nombre':          'Nombre',
  'cuit':            'CUIT',
  'clave afip':      'Clave Fiscal',
  'clave fiscal':    'Clave Fiscal',
  'clave':           'Clave Fiscal',
  'telefono':        'Teléfono',
  'tel':             'Teléfono',
  'metodo de pago':  'Método de Pago',
  'metodo':          'Método de Pago',
};

function normalizarMetodoPago(valor = '') {
  const texto = String(valor ?? '').trim();
  if (!texto) return 'PagoMisCuentas';

  const clave = texto
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, ' ')
    .toLowerCase();

  const mapa = {
    'qr': 'QR',
    'pagar': 'Pagar',
    'pagomiscuentas': 'PagoMisCuentas',
    'pago mis cuentas': 'PagoMisCuentas',
    'mis cuentas': 'PagoMisCuentas',
    'banelco': 'PagoMisCuentas',
    'interbanking': 'Interbanking',
    'inter banking': 'Interbanking',
    'n group': 'XN Group',
    'xn group': 'XN Group',
    'xngroup': 'XN Group',
  };

  return mapa[clave] || texto;
}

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

async function leerClientes(rutaExcel = EXCEL_PATH) {
  if (!fs.existsSync(rutaExcel)) {
    throw new Error(`No se encontro el archivo Excel en: ${rutaExcel}`);
  }
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(rutaExcel);
  const ws = wb.worksheets[0];
  if (!ws) throw new Error('El Excel no tiene hojas.');

  const idx = {};
  ws.getRow(1).eachCell((cell, colNumber) => {
    const key = ALIAS[norm(cell.value)];
    if (key && !(key in idx)) idx[key] = colNumber;
  });

  for (const req of ['CUIT', 'Clave Fiscal']) {
    if (!idx[req]) {
      throw new Error(`No se encontro la columna "${req}". Encabezados: ${ws.getRow(1).values.filter(Boolean).join(', ')}`);
    }
  }

  const clientes = [];
  ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber === 1) return;
    const get = (campo) => {
      if (!idx[campo]) return '';
      const cell = row.getCell(idx[campo]);
      const v = cell.value;
      if (v && typeof v === 'object') {
        if ('text' in v) return String(v.text || '').trim();
        if ('richText' in v) return v.richText.map(t => t.text).join('').trim();
        if ('result' in v) return String(v.result ?? '').trim();
      }
      return String(v ?? '').trim();
    };
    const nombre = get('Nombre');
    const cuit = get('CUIT');
    const clave = get('Clave Fiscal');
    const telefono = get('Teléfono');
    const metodo = normalizarMetodoPago(get('Método de Pago'));
    if (!nombre && !cuit && !clave && !telefono) return;

    // Saltar filas que son otra cabecera o descriptivas:
    // un CUIT real tiene 8+ digitos numericos.
    const cuitDigitos = cuit.replace(/\D/g, '');
    if (cuitDigitos.length < 8) return;

    let claveRoja = false;
    if (idx['Clave Fiscal']) {
      const cellClave = row.getCell(idx['Clave Fiscal']);
      claveRoja = esRojo(cellClave.font && cellClave.font.color);
    }

    const razonesSaltar = [];
    if (claveRoja) razonesSaltar.push('clave roja (pendiente de validar)');
    if (!clave) razonesSaltar.push('clave vacia');
    if (!cuit) razonesSaltar.push('CUIT vacio');

    clientes.push({
      Nombre: nombre, CUIT: cuit, 'Clave Fiscal': clave,
      'Teléfono': telefono, 'Método de Pago': metodo,
      _fila: rowNumber,
      _claveRoja: claveRoja,
      _saltar: razonesSaltar.length > 0,
      _razonesSaltar: razonesSaltar,
      _sinTelefono: !telefono,
    });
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

module.exports = { leerClientes, leerAutonomos, verificarDatos, normalizarMetodoPago };
