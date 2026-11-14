// src/google/deudas.js
// Hoja "Deudas" de la planilla de clientes: una fila por cada mes adeudado de cada
// cliente de Monotributo, con una casilla "Generar VEP" que el usuario tilda.
//
// - La primera pasada (VEPs del mes) informa qué meses debe cada cliente ('detectar').
// - La segunda pasada (VEPs atrasados) informa cómo le fue con cada mes tildado ('resultado').
// Las operaciones se acumulan y se aplican juntas (leer hoja -> fusionar -> reescribir),
// y si Google no responde quedan en un archivo local para el próximo intento.
// No debe requerir ../config.

const fs = require('fs');
const path = require('path');
const { soloDigitos } = require('../formatoClientes');
const { conReintentos, dormir } = require('./reintentos');

const HOJA_DEUDAS = 'Deudas';
const ENCABEZADO = ['Cliente', 'CUIT', 'Mes adeudado', 'Generar VEP', 'Estado'];
const COLS = ENCABEZADO.length; // A..E
const COL_GENERAR = 3;          // D (0-based)
const FILAS_VALIDACION = 1000;  // hasta dónde se limpia la casilla en filas vacías

const citar = (titulo) => `'${titulo.replace(/'/g, "''")}'`;
const dos = (n) => String(n).padStart(2, '0');

// 'M/AAAA' | 'MM/AAAA' -> 'MM/AAAA'; cualquier otra cosa -> null.
function normalizarPeriodo(texto) {
  const m = String(texto ?? '').trim().match(/^(0?[1-9]|1[0-2])\s*[/-]\s*(20\d{2})$/);
  return m ? `${m[1].padStart(2, '0')}/${m[2]}` : null;
}

// 'MM/AAAA' -> número comparable (AAAA*12 + MM).
function valorPeriodo(periodo) {
  const [mes, anio] = periodo.split('/').map(Number);
  return anio * 12 + mes;
}

function ordenarPeriodos(periodos) {
  return [...new Set(periodos.map(normalizarPeriodo).filter(Boolean))]
    .sort((a, b) => valorPeriodo(a) - valorPeriodo(b));
}

function esVerdadero(v) {
  if (v === true) return true;
  return /^(true|verdadero|si|sí|x)$/i.test(String(v ?? '').trim());
}

function formatoFecha(d) {
  return `${dos(d.getDate())}/${dos(d.getMonth() + 1)} ${dos(d.getHours())}:${dos(d.getMinutes())}`;
}

const MOTIVOS = {
  cambioClave: 'ARCA pide cambiar la clave fiscal',
  claveEquivocada: 'Clave fiscal equivocada',
  metodoNoEncontrado: 'No se encontró el método de pago',
  sinCliente: 'El CUIT no está en la hoja Monotributo',
  saltado: 'Cliente saltado (revisar la clave)',
};

/**
 * Aplica operaciones sobre las filas de la hoja. Lógica pura.
 * filas: [{ cliente, cuit, periodo, generar, estado }]
 * ops:
 *   { op: 'detectar', cuit, nombre, periodos: ['MM/AAAA'] }
 *      Reemplaza los meses de ese cliente: conserva casilla y estado de los que siguen,
 *      agrega los nuevos sin tildar y saca los que ya no debe.
 *   { op: 'resultado', cuit, periodo, resultado, mensaje?, fecha? }
 *      'ok'     -> destilda y pone "VEP generado dd/mm hh:mm".
 *      'yaPago' -> saca la fila (ese mes ya no figura como adeudado).
 *      otro     -> deja la casilla tildada y anota el motivo.
 */
function aplicarOperaciones(filas, ops) {
  let out = filas.map((f) => ({ ...f }));
  const clave = (cuit, periodo) => `${soloDigitos(cuit)}|${periodo}`;

  for (const o of ops || []) {
    if (!o || !o.cuit) continue;
    const cuit = soloDigitos(o.cuit);
    if (o.op === 'detectar') {
      const periodos = ordenarPeriodos(o.periodos || []);
      const previas = new Map(out.filter((f) => soloDigitos(f.cuit) === cuit).map((f) => [clave(f.cuit, f.periodo), f]));
      const resto = out.filter((f) => soloDigitos(f.cuit) !== cuit);
      const nuevas = periodos.map((p) => {
        const previa = previas.get(clave(cuit, p));
        return {
          cliente: o.nombre || (previa && previa.cliente) || '',
          cuit: (previa && previa.cuit) || o.cuitMostrar || o.cuit,
          periodo: p,
          generar: previa ? !!previa.generar : false,
          estado: previa ? previa.estado || '' : '',
        };
      });
      out = [...resto, ...nuevas];
    } else if (o.op === 'resultado') {
      const periodo = normalizarPeriodo(o.periodo);
      if (!periodo) continue;
      const k = clave(cuit, periodo);
      if (o.resultado === 'yaPago') {
        out = out.filter((f) => clave(f.cuit, f.periodo) !== k);
        continue;
      }
      const fila = out.find((f) => clave(f.cuit, f.periodo) === k);
      if (!fila) continue;
      const fecha = o.fecha ? formatoFecha(new Date(o.fecha)) : '';
      if (o.resultado === 'ok') {
        fila.generar = false;
        fila.estado = `VEP generado ${fecha}`.trim();
      } else {
        const motivo = MOTIVOS[o.resultado] || o.mensaje || 'Error al generar';
        fila.estado = `Error ${fecha}: ${String(motivo).slice(0, 150)}`.replace(/\s+:/, ':');
      }
    }
  }

  return out.sort((a, b) =>
    String(a.cliente).localeCompare(String(b.cliente), 'es', { sensitivity: 'base' })
    || soloDigitos(a.cuit).localeCompare(soloDigitos(b.cuit))
    || valorPeriodo(a.periodo) - valorPeriodo(b.periodo));
}

// Filas tildadas para generar: [{ cuit, cliente, periodo }].
function seleccionadas(filas) {
  return filas.filter((f) => f.generar).map((f) => ({ cuit: f.cuit, cliente: f.cliente, periodo: f.periodo }));
}

/**
 * Lectura y escritura de la hoja Deudas. Crea la hoja si no existe.
 * api.sheets necesita: leer(id, rango, {sinFormato}), escribir, limpiar, hojas, agregarHoja, formatear.
 */
function crearRepoDeudas({ api, spreadsheetId, esperar = dormir }) {
  const reintentar = (fn) => conReintentos(fn, { esperar });

  async function asegurarHoja() {
    const hojas = await reintentar(() => api.sheets.hojas(spreadsheetId));
    if (HOJA_DEUDAS in hojas) return hojas[HOJA_DEUDAS];
    const sheetId = await reintentar(() => api.sheets.agregarHoja(spreadsheetId, HOJA_DEUDAS));
    await reintentar(() => api.sheets.escribir(spreadsheetId, [{
      rango: `${citar(HOJA_DEUDAS)}!A1:E1`, valores: [ENCABEZADO],
    }]));
    await reintentar(() => api.sheets.formatear(spreadsheetId, [
      { repeatCell: {
        range: { sheetId, startRowIndex: 0, endRowIndex: 1 },
        cell: { userEnteredFormat: { textFormat: { bold: true } } },
        fields: 'userEnteredFormat.textFormat.bold',
      } },
      { updateSheetProperties: {
        properties: { sheetId, gridProperties: { frozenRowCount: 1 } },
        fields: 'gridProperties.frozenRowCount',
      } },
    ]));
    return sheetId;
  }

  async function leerFilas() {
    const sheetId = await asegurarHoja();
    const valores = await reintentar(() => api.sheets.leer(spreadsheetId, `${citar(HOJA_DEUDAS)}!A2:E`, { sinFormato: true }));
    const filas = [];
    for (const v of valores || []) {
      const periodo = normalizarPeriodo(v[2]);
      const cuit = String(v[1] ?? '').trim();
      if (!periodo || soloDigitos(cuit).length < 8) continue;
      filas.push({
        cliente: String(v[0] ?? '').trim(),
        cuit,
        periodo,
        generar: esVerdadero(v[COL_GENERAR]),
        estado: String(v[4] ?? '').trim(),
      });
    }
    return { sheetId, filas };
  }

  async function escribirFilas(sheetId, filas) {
    const n = filas.length;
    if (n) {
      await reintentar(() => api.sheets.escribir(spreadsheetId, [{
        rango: `${citar(HOJA_DEUDAS)}!A2:E${n + 1}`,
        valores: filas.map((f) => [f.cliente, f.cuit, f.periodo, !!f.generar, f.estado || '']),
      }]));
    }
    await reintentar(() => api.sheets.limpiar(spreadsheetId, `${citar(HOJA_DEUDAS)}!A${n + 2}:E`));
    // Casillas solo en las filas con datos; las vacías quedan sin casilla.
    const pedidos = [];
    if (n) {
      pedidos.push({ setDataValidation: {
        range: { sheetId, startRowIndex: 1, endRowIndex: n + 1, startColumnIndex: COL_GENERAR, endColumnIndex: COL_GENERAR + 1 },
        rule: { condition: { type: 'BOOLEAN' }, strict: true },
      } });
    }
    pedidos.push({ setDataValidation: {
      range: { sheetId, startRowIndex: n + 1, endRowIndex: Math.max(n + 2, FILAS_VALIDACION), startColumnIndex: COL_GENERAR, endColumnIndex: COL_GENERAR + 1 },
    } });
    pedidos.push({ autoResizeDimensions: { dimensions: { sheetId, dimension: 'COLUMNS', startIndex: 0, endIndex: COLS } } });
    await reintentar(() => api.sheets.formatear(spreadsheetId, pedidos));
  }

  async function leer() {
    return (await leerFilas()).filas;
  }

  // Lee, aplica y reescribe en un solo paso (la ventana con el usuario editando es mínima).
  async function aplicar(ops) {
    const { sheetId, filas } = await leerFilas();
    const nuevas = aplicarOperaciones(filas, ops);
    await escribirFilas(sheetId, nuevas);
    return nuevas;
  }

  return { leer, aplicar };
}

function leerJson(ruta) {
  try { return JSON.parse(fs.readFileSync(ruta, 'utf8')); } catch { return null; }
}

/**
 * Acumula operaciones durante la corrida y las vuelca a la hoja al final.
 * Si falla, quedan en deudas_pendientes.json y se reintentan en el próximo volcado.
 */
function crearRegistroDeudas({ dataDir, conectado, obtenerRepo, log = () => {}, ahora = () => new Date() }) {
  const rutaPend = path.join(dataDir, 'deudas_pendientes.json');
  let buffer = [];

  function leerPendientes() {
    const p = leerJson(rutaPend);
    return Array.isArray(p) ? p.filter((x) => x && x.op && x.cuit) : [];
  }

  function guardarPendientes(ops) {
    if (!ops.length && !fs.existsSync(rutaPend)) return;
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = `${rutaPend}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(ops, null, 2));
    fs.renameSync(tmp, rutaPend);
  }

  function registrar(op) {
    if (!conectado()) return;
    buffer.push({ ...op, cuit: soloDigitos(op.cuit), cuitMostrar: op.cuitMostrar || String(op.cuit), fecha: op.fecha || ahora().toISOString() });
  }

  async function volcarInterno() {
    const ops = [...leerPendientes(), ...buffer];
    buffer = [];
    if (!ops.length) return { ok: true, filas: null };
    try {
      const repo = await obtenerRepo();
      if (!repo) throw new Error('No se encontró la planilla de clientes en Google');
      const filas = await repo.aplicarDeudas(ops);
      guardarPendientes([]);
      return { ok: true, filas };
    } catch (e) {
      log(`No se pudo actualizar la hoja Deudas: ${e.message}. Queda pendiente.`);
      try { guardarPendientes(ops); } catch (e2) {
        log(`No se pudo guardar deudas pendientes: ${e2.message}`);
        buffer = [...ops, ...buffer];
      }
      return { ok: false, error: e.message };
    }
  }

  let volcando = Promise.resolve();
  function volcar() {
    const p = volcando.then(volcarInterno);
    volcando = p.catch(() => {});
    return p;
  }

  // Vuelca lo pendiente y devuelve los meses tildados para generar.
  async function leerSeleccion() {
    await volcar();
    const repo = await obtenerRepo();
    if (!repo) throw new Error('No se encontró la planilla de clientes en Google');
    return seleccionadas(await repo.leerDeudas());
  }

  return { registrar, volcar, leerSeleccion, pendientes: () => leerPendientes().length + buffer.length };
}

module.exports = {
  HOJA_DEUDAS, ENCABEZADO,
  normalizarPeriodo, ordenarPeriodos, valorPeriodo, aplicarOperaciones, seleccionadas,
  crearRepoDeudas, crearRegistroDeudas,
};
