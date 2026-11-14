// src/google/sheets.js
// Lee clientes desde la planilla de Google y escribe el estado de clave por CUIT.
// No debe requerir ../config.

const { mapearEncabezados, armarCliente, soloDigitos } = require('../formatoClientes');
const { conReintentos, dormir } = require('./reintentos');
const { crearRepoDeudas } = require('./deudas');

const HOJAS = { monotributo: 'Monotributo', autonomos: 'Autónomos' };
const COLUMNAS_NOTARCA = ['Estado clave', 'Último chequeo', '_huella'];
const CAMPOS = ['Nombre', 'CUIT', 'Clave Fiscal', 'Teléfono', 'Método de Pago', 'Estado clave', '_huella'];
const ESTADOS = ['OK', 'No funciona', 'Sin verificar'];

const normEstado = (s) => String(s || '')
  .normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toLowerCase().replace(/\s+/g, ' ').trim();

function canonizarEstado(valor) {
  const n = normEstado(valor);
  return ESTADOS.find((e) => normEstado(e) === n) || valor;
}

function letraColumna(idx) {
  let n = idx + 1;
  let s = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

const citar = (titulo) => `'${titulo.replace(/'/g, "''")}'`;

function hojaDeTipo(tipo) {
  const h = HOJAS[tipo];
  if (!h) throw new Error(`Tipo de planilla desconocido: ${tipo}`);
  return h;
}

async function buscarPlanilla(api) {
  const res = await api.drive.buscar({ appProperties: { notarca: 'clientes' } });
  if (!res || !res.length) return null;
  const ord = [...res].sort((a, b) => (a.createdTime < b.createdTime ? 1 : a.createdTime > b.createdTime ? -1 : 0));
  return { id: ord[0].id, avisoVarias: res.length > 1 };
}

function crearRepoPlanilla({ api, spreadsheetId, log = () => {}, esperar = dormir }) {
  // Escrituras con la misma política de reintentos que Drive (429/5xx).
  const escribir = (datos) => conReintentos(() => api.sheets.escribir(spreadsheetId, datos), { esperar });

  async function leerRango(hoja, rango) {
    try {
      return await api.sheets.leer(spreadsheetId, rango);
    } catch (e) {
      if (/Unable to parse range/i.test(String(e && e.message))) {
        throw new Error(`La planilla no tiene la hoja "${hoja}"`);
      }
      throw e;
    }
  }

  // Devuelve idx (con las columnas de NotArca agregadas si faltaban).
  async function asegurarColumnas(hoja, encabezado) {
    let { idx, faltantesNotarca } = mapearEncabezados(encabezado);
    if (faltantesNotarca.length) {
      let ultimo = -1;
      encabezado.forEach((v, i) => { if (String(v ?? '').trim() !== '') ultimo = i; });
      const inicio = ultimo + 1;
      const fin = inicio + faltantesNotarca.length - 1;
      await escribir([{
        rango: `${citar(hoja)}!${letraColumna(inicio)}1:${letraColumna(fin)}1`,
        valores: [faltantesNotarca],
      }]);
      idx = { ...idx };
      faltantesNotarca.forEach((c, i) => { idx[c] = inicio + i; });
    }
    return idx;
  }

  async function leer(tipo) {
    const hoja = hojaDeTipo(tipo);
    const filas = await leerRango(hoja, citar(hoja));
    const idx = await asegurarColumnas(hoja, filas[0] || []);
    const clientes = [];
    for (let i = 1; i < filas.length; i++) {
      const fila = filas[i] || [];
      const valores = {};
      for (const campo of CAMPOS) {
        valores[campo] = campo in idx ? String(fila[idx[campo]] ?? '') : '';
      }
      valores['Estado clave'] = canonizarEstado(valores['Estado clave']);
      const c = armarCliente(valores, i + 1);
      if (c) clientes.push(c);
    }
    return clientes;
  }

  async function escribirEstados(tipo, cambios) {
    const hoja = hojaDeTipo(tipo);
    if (!cambios || !cambios.length) return { noEncontrados: [] };

    const cab = (await leerRango(hoja, `${citar(hoja)}!1:1`))[0] || [];
    const idx = await asegurarColumnas(hoja, cab);
    const colCuit = (await leerRango(hoja, `${citar(hoja)}!${letraColumna(idx.CUIT)}:${letraColumna(idx.CUIT)}`))
      .map((f) => soloDigitos((f || [])[0]));

    const datos = [];
    const noEncontrados = [];
    const celda = (campo, fila, valor) => datos.push({
      rango: `${citar(hoja)}!${letraColumna(idx[campo])}${fila}`,
      valores: [[valor]],
    });

    for (const c of cambios) {
      const buscado = soloDigitos(c.cuit);
      const filas = [];
      colCuit.forEach((d, i) => { if (i > 0 && d && d === buscado) filas.push(i + 1); });
      if (!filas.length) { noEncontrados.push(c.cuit); continue; }
      const fila = filas[0];
      if (filas.length > 1) log(`⚠ CUIT ${c.cuit} duplicado en la planilla; se actualizó la fila ${fila}`);
      if (c.estado !== undefined) celda('Estado clave', fila, c.estado);
      if (c.chequeo !== undefined) celda('Último chequeo', fila, c.chequeo);
      if (c.huella !== undefined) celda('_huella', fila, c.huella);
    }

    if (datos.length) await escribir(datos);
    return { noEncontrados };
  }

  const deudas = crearRepoDeudas({ api, spreadsheetId, esperar });

  return {
    leer, escribirEstados,
    leerDeudas: () => deudas.leer(),
    aplicarDeudas: (ops) => deudas.aplicar(ops),
    url: () => api.sheets.url(spreadsheetId),
  };
}

module.exports = { crearRepoPlanilla, buscarPlanilla, letraColumna };
