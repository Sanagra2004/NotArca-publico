// src/formatoClientes.js
// Logica pura de formato de clientes, compartida por el lector de Excel y el de Google Sheets.
// No debe requerir ./config (tiene efectos secundarios al cargarse).

const crypto = require('crypto');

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
  'estado clave':    'Estado clave',
  'ultimo chequeo':  'Último chequeo',
  '_huella':         '_huella',
};

const COLUMNAS_NOTARCA = ['Estado clave', 'Último chequeo', '_huella'];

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

function soloDigitos(cuit) {
  return String(cuit ?? '').replace(/\D/g, '');
}

function huellaClave(cuit, clave) {
  return crypto.createHash('sha256')
    .update(`${soloDigitos(cuit)}:${clave}`)
    .digest('hex')
    .slice(0, 12);
}

/**
 * fila: encabezados (array de strings). Devuelve indices 0-based por campo.
 */
function mapearEncabezados(fila) {
  const idx = {};
  (fila || []).forEach((valor, i) => {
    const key = ALIAS[norm(valor)];
    if (key && !(key in idx)) idx[key] = i;
  });

  for (const req of ['CUIT', 'Clave Fiscal']) {
    if (!(req in idx)) {
      const vistos = (fila || []).filter(Boolean).join(', ');
      throw new Error(`No se encontro la columna "${req}". Encabezados: ${vistos}`);
    }
  }

  const faltantesNotarca = COLUMNAS_NOTARCA.filter(c => !(c in idx));
  return { idx, faltantesNotarca };
}

/**
 * valores: { Nombre, CUIT, 'Clave Fiscal', 'Teléfono', 'Método de Pago',
 *            'Estado clave', _huella, _claveRoja (opcional: fuente roja en Excel) }
 * Devuelve null si la fila esta vacia o el CUIT no tiene 8+ digitos.
 */
function armarCliente(valores, fila) {
  const v = valores || {};
  const t = (k) => String(v[k] ?? '').trim();
  const nombre = t('Nombre');
  const cuit = t('CUIT');
  const clave = t('Clave Fiscal');
  const telefono = t('Teléfono');
  const metodo = normalizarMetodoPago(t('Método de Pago'));
  if (!nombre && !cuit && !clave && !telefono) return null;

  // Un CUIT real tiene 8+ digitos numericos.
  if (soloDigitos(cuit).length < 8) return null;

  const estadoClave = t('Estado clave');
  const huellaGuardada = t('_huella');
  const rojaExcel = v._claveRoja === true;
  const noFunciona = estadoClave === 'No funciona' && !!clave &&
    huellaGuardada === huellaClave(cuit, clave);

  const razonesSaltar = [];
  if (rojaExcel) razonesSaltar.push('clave roja (pendiente de validar)');
  if (noFunciona) razonesSaltar.push('clave marcada como No funciona (sin cambios)');
  if (!clave) razonesSaltar.push('clave vacia');
  if (!cuit) razonesSaltar.push('CUIT vacio');

  return {
    Nombre: nombre, CUIT: cuit, 'Clave Fiscal': clave,
    'Teléfono': telefono, 'Método de Pago': metodo,
    _fila: fila,
    _claveRoja: rojaExcel || noFunciona,
    _saltar: razonesSaltar.length > 0,
    _razonesSaltar: razonesSaltar,
    _sinTelefono: !telefono,
    _estadoClave: estadoClave,
    _huella: huellaGuardada,
  };
}

module.exports = {
  ALIAS, norm, normalizarMetodoPago, mapearEncabezados,
  huellaClave, soloDigitos, armarCliente,
};
