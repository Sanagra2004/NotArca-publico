// src/clientes.js
// Fuente unica de clientes: Google Sheets -> copia local -> Excel.
// Tambien convierte resultados de ARCA en escrituras de "Estado clave".
// No requiere ./config.

const fs = require('fs');
const path = require('path');
const { huellaClave, soloDigitos } = require('./formatoClientes');

const ERR_SIN_COPIA = 'No se pudo leer Google Sheets y no hay copia local';
const LIMITE_LECTURA_MS = 90000; // ninguna lectura de Sheets puede frenar una corrida para siempre
const CODIGOS_RED = new Set(['ENOTFOUND', 'ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'ECONNABORTED']);

// Errores de red/tiempo: el aviso de caché ya lo explica, no hace falta el motivo.
function esErrorDeRed(e) {
  if (CODIGOS_RED.has(e && e.code)) return true;
  return /timeout|timed out|ENOTFOUND|ECONNRESET|ETIMEDOUT|EAI_AGAIN/i.test(String(e && e.message));
}

function conLimite(promesa, ms) {
  let timer;
  const limite = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timeout: Google Sheets no respondió en ${Math.round(ms / 1000)} s`)), ms);
  });
  return Promise.race([promesa, limite]).finally(() => clearTimeout(timer));
}

const dos = (n) => String(n).padStart(2, '0');
function formatoChequeo(d) {
  return `${dos(d.getDate())}/${dos(d.getMonth() + 1)}/${d.getFullYear()} ${dos(d.getHours())}:${dos(d.getMinutes())}`;
}

function leerJson(ruta) {
  try { return JSON.parse(fs.readFileSync(ruta, 'utf8')); } catch { return null; }
}
function escribirAtomico(ruta, data) {
  const tmp = ruta + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, ruta);
}

function crearFuenteClientes({
  dataDir, conectado, obtenerRepo, leerExcel, ahora = () => new Date(), log = () => {},
  limiteLecturaMs = LIMITE_LECTURA_MS,
}) {
  const rutaCache = path.join(dataDir, 'clientes_cache.json');
  const rutaPend = path.join(dataDir, 'sheets_pendientes.json');
  const origenes = {};
  let buffer = []; // [{ tipo, cambio }]

  function leerCache(tipo) {
    const c = leerJson(rutaCache);
    if (!c || typeof c !== 'object' || !Array.isArray(c[tipo])) return null;
    return c;
  }

  function guardarCache(tipo, clientes) {
    try {
      const previo = leerJson(rutaCache);
      const base = previo && typeof previo === 'object' && !Array.isArray(previo) ? previo : {};
      base[tipo] = clientes;
      base.leidoEn = ahora().toISOString();
      fs.mkdirSync(dataDir, { recursive: true });
      escribirAtomico(rutaCache, base);
    } catch (e) {
      log(`No se pudo guardar la copia local de clientes: ${e.message}`);
    }
  }

  async function leer(tipo) {
    if (!conectado()) {
      origenes[tipo] = 'excel';
      return { clientes: await leerExcel(tipo), origen: 'excel', aviso: null };
    }
    try {
      const clientes = await conLimite((async () => {
        const repo = await obtenerRepo();
        if (!repo) throw new Error('No se encontró la planilla de clientes en Google');
        return repo.leer(tipo);
      })(), limiteLecturaMs);
      origenes[tipo] = 'sheets';
      guardarCache(tipo, clientes);
      return { clientes, origen: 'sheets', aviso: null };
    } catch (e) {
      log(`No se pudo leer Google Sheets: ${e.message}`);
      origenes[tipo] = 'cache'; // nunca dejar un 'excel' viejo: las marcas no deben perderse
      const c = leerCache(tipo);
      const d = c && new Date(c.leidoEn);
      if (!c || isNaN(d)) throw new Error(ERR_SIN_COPIA);
      origenes[tipo] = 'cache';
      return {
        clientes: c[tipo],
        origen: 'cache',
        aviso: `Usando copia del ${dos(d.getDate())}/${dos(d.getMonth() + 1)} ${dos(d.getHours())}:${dos(d.getMinutes())} – puede no tener los últimos cambios`
          + (esErrorDeRed(e) ? '' : ` (motivo: ${e.message})`),
      };
    }
  }

  function marcarResultado(tipo, cliente, resultado) {
    if (!conectado() || origenes[tipo] === 'excel') return;
    const cuit = soloDigitos(cliente['CUIT']);
    const chequeo = formatoChequeo(ahora());
    let cambio;
    if (resultado === 'claveEquivocada') {
      cambio = { cuit, estado: 'No funciona', chequeo, huella: huellaClave(cuit, cliente['Clave Fiscal']) };
    } else if (resultado === 'ok' || resultado === 'yaPago' || resultado === 'metodoNoEncontrado') {
      cambio = { cuit, estado: 'OK', chequeo, huella: '' };
    } else if (resultado === 'cambioClave') {
      cambio = { cuit, estado: undefined, chequeo, huella: undefined };
    } else {
      return;
    }
    buffer = buffer.filter((x) => !(x.tipo === tipo && x.cambio.cuit === cuit));
    buffer.push({ tipo, cambio });
  }

  function leerPendientes() {
    const p = leerJson(rutaPend);
    return Array.isArray(p) ? p.filter((x) => x && x.tipo && x.cambio) : [];
  }

  async function volcarInterno() {
    let quedan = [];
    try {
      const mapa = new Map(); // tipo|cuit -> item (en memoria gana)
      for (const it of [...leerPendientes(), ...buffer]) {
        const k = `${it.tipo}|${it.cambio.cuit}`;
        mapa.delete(k);
        mapa.set(k, it);
      }
      buffer = [];
      const items = [...mapa.values()];
      const porTipo = {};
      for (const it of items) (porTipo[it.tipo] ||= []).push(it);

      let repo = null;
      let errRepo = null;
      if (items.length) {
        try { repo = await obtenerRepo(); } catch (e) { errRepo = e; }
      }

      for (const [tipo, lista] of Object.entries(porTipo)) {
        try {
          if (!repo) throw errRepo || new Error('No se encontró la planilla de clientes en Google');
          const r = await repo.escribirEstados(tipo, lista.map((x) => x.cambio));
          const nf = (r && r.noEncontrados) || [];
          if (nf.length) log(`CUIT no encontrados en la planilla (${tipo}), se descartan: ${nf.join(', ')}`);
        } catch (e) {
          log(`No se pudo escribir Estado clave (${tipo}): ${e.message}. Queda pendiente.`);
          quedan.push(...lista);
        }
      }
      if (quedan.length || fs.existsSync(rutaPend)) {
        fs.mkdirSync(dataDir, { recursive: true });
        escribirAtomico(rutaPend, quedan);
      }
    } catch (e) {
      log(`Error al volcar Estado clave: ${e.message}`);
      // No se pudo persistir: lo no enviado vuelve al buffer para el proximo volcar.
      const nuevos = new Set(buffer.map((x) => `${x.tipo}|${x.cambio.cuit}`));
      buffer = [...quedan.filter((x) => !nuevos.has(`${x.tipo}|${x.cambio.cuit}`)), ...buffer];
    }
  }

  // Serializa las llamadas: nunca hay dos volcados en simultaneo.
  let volcando = Promise.resolve();
  function volcar() {
    const p = volcando.then(volcarInterno);
    volcando = p.catch(() => {});
    return p;
  }

  return { leer, marcarResultado, volcar };
}

module.exports = { crearFuenteClientes };
