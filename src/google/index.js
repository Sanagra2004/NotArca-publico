// Ensamblado de la integración con Google: auth + planilla de clientes + cola de Drive.
// Este módulo NO toca la red ni crea archivos al cargarse: el singleton se arma
// la primera vez que se llama a obtenerGoogle().
const fs = require('fs');
const path = require('path');
const { crearAuth } = require('./auth');
const { crearApi } = require('./api');
const { crearRepoPlanilla, buscarPlanilla } = require('./sheets');
const { crearRepoDrive, crearColaSubidas } = require('./drive');
const { migrarExcel } = require('./migrar');
const { crearFuenteClientes } = require('../clientes');
const { crearRegistroDeudas } = require('./deudas');

const AVISO_VARIAS = 'Hay más de una planilla de NotArca; se usa la más reciente.';

/**
 * @typedef {Object} EstadoGoogle
 * @property {boolean} conectado
 * @property {boolean} necesitaReconectar  la última llamada a Google falló con 401/403/invalid_grant
 * @property {string|null} planillaUrl
 * @property {string|null} origenUltimaLectura  'sheets' | 'cache' | 'excel' | null
 * @property {string|null} aviso
 * @property {{subidos:number, pendientes:number, errores:number}} drive
 *
 * @typedef {Object} GoogleNotArca
 * @property {{ leer(tipo:'monotributo'|'autonomos'): Promise<{clientes:Object[], origen:string, aviso:string|null}>,
 *              marcarResultado(tipo:string, cliente:Object, resultado:string): void,
 *              volcar(): Promise<void> }} fuente
 * @property {{ encolar(item:Object): void, terminar(): Promise<void>,
 *              estado(): {subidos:number, pendientes:number, errores:number},
 *              onCambio(fn:Function): void,
 *              reintentarPendientes(): Promise<{subidos:number, pendientes:number}> }} cola
 * @property {() => Promise<EstadoGoogle>} estado
 * @property {() => Promise<void>} conectar
 * @property {() => void} desconectar
 * @property {() => Promise<{url:string, filas:{monotributo:number, autonomos:number}}>} migrar
 * @property {() => Promise<{subidos:number, pendientes:number}>} reintentar
 * @property {() => boolean} estaConectado
 */

const { esErrorDeAutenticacion, esNoEncontrado } = require('./reintentos');

// ── Persistencia de IDs en config.json (leer-modificar-escribir, atómico) ──
function leerConfig(configPath) {
  try {
    const c = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    return c && typeof c === 'object' && !Array.isArray(c) ? c : {};
  } catch { return {}; }
}

function leerIdGoogle(configPath, clave) {
  const g = leerConfig(configPath).google;
  return (g && typeof g === 'object' && g[clave]) || null;
}

function guardarIdGoogle(configPath, clave, valor) {
  const config = leerConfig(configPath);
  const g = config.google && typeof config.google === 'object' && !Array.isArray(config.google) ? config.google : {};
  config.google = { ...g, [clave]: valor };
  const tmp = `${configPath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2));
  fs.renameSync(tmp, configPath);
}

/**
 * Arma la integración. Todo se inyecta para poder testearla sin config ni red.
 * @returns {GoogleNotArca}
 */
function crearGoogle({
  dataDir, configPath, abrirNavegador = () => {}, auth: authInyectada, crearApiFn = crearApi,
  elegirExcel, leerExcel, log = () => {},
}) {
  const auth = authInyectada || crearAuth({ dataDir, abrirNavegador });
  let necesitaReconectar = false;
  let avisoVarias = false;
  let origenUltimaLectura = null;
  let avisoUltimaLectura = null;
  let repoPlanilla = null;     // { id, repo }
  let repoDrive = null;

  function marcarSiAuth(err) {
    if (esErrorDeAutenticacion(err)) necesitaReconectar = true;
  }

  // GoogleApi que se arma en cada llamada con el cliente OAuth actual
  // (una reconexión toma efecto sin reiniciar) y detecta errores de autenticación.
  function envolverGrupo(grupo) {
    return new Proxy({}, {
      get(_, nombre) {
        return async (...args) => {
          const api = crearApiFn(auth.obtenerCliente());
          try {
            return await api[grupo][nombre](...args);
          } catch (e) {
            marcarSiAuth(e);
            throw e;
          }
        };
      },
    });
  }
  const apiViva = { drive: envolverGrupo('drive'), sheets: envolverGrupo('sheets') };
  // `url` es síncrona: no pasa por el proxy.
  apiViva.sheets = new Proxy(apiViva.sheets, {
    get(t, nombre) {
      if (nombre === 'url') return (id) => `https://docs.google.com/spreadsheets/d/${id}/edit`;
      return t[nombre];
    },
  });

  function repoDePlanilla(id) {
    if (!repoPlanilla || repoPlanilla.id !== id) {
      repoPlanilla = { id, repo: crearRepoPlanilla({ api: apiViva, spreadsheetId: id, log }) };
    }
    return repoPlanilla.repo;
  }

  async function descubrirPlanilla() {
    const hallada = await buscarPlanilla(apiViva);
    if (!hallada) return null;
    avisoVarias = !!hallada.avisoVarias;
    guardarIdGoogle(configPath, 'spreadsheetId', hallada.id);
    return hallada.id;
  }

  // Repo con respaldo: si el ID guardado dejó de existir (404), busca la planilla una vez.
  async function obtenerRepo() {
    if (!auth.estaConectado()) return null;
    let id = leerIdGoogle(configPath, 'spreadsheetId');
    let recienBuscado = false;
    if (!id) {
      id = await descubrirPlanilla();
      if (!id) return null;
      recienBuscado = true;
    }
    const base = () => repoDePlanilla(id);
    let reintentado = recienBuscado;
    const conRespaldo = (metodo) => async (...args) => {
      try {
        return await base()[metodo](...args);
      } catch (e) {
        if (!esNoEncontrado(e) || reintentado) throw e;
        reintentado = true;
        const nuevo = await descubrirPlanilla();
        if (!nuevo || nuevo === id) throw e;
        id = nuevo;
        return base()[metodo](...args);
      }
    };
    return {
      leer: conRespaldo('leer'),
      escribirEstados: conRespaldo('escribirEstados'),
      leerDeudas: conRespaldo('leerDeudas'),
      aplicarDeudas: conRespaldo('aplicarDeudas'),
      url: () => base().url(),
    };
  }

  function obtenerRepoDrive() {
    if (!repoDrive) {
      repoDrive = crearRepoDrive({
        api: apiViva,
        rootFolderId: leerIdGoogle(configPath, 'rootFolderId'),
        guardarRootId: (id) => guardarIdGoogle(configPath, 'rootFolderId', id),
      });
    }
    return repoDrive;
  }

  const fuenteBase = crearFuenteClientes({
    dataDir, conectado: () => auth.estaConectado(), obtenerRepo, leerExcel, log,
  });
  const fuente = {
    async leer(tipo) {
      const r = await fuenteBase.leer(tipo);
      origenUltimaLectura = r.origen;
      const aviso = r.aviso || (r.origen === 'sheets' && avisoVarias ? AVISO_VARIAS : null);
      avisoUltimaLectura = aviso;
      return { ...r, aviso };
    },
    marcarResultado: (...a) => fuenteBase.marcarResultado(...a),
    volcar: () => fuenteBase.volcar(),
  };

  // Hoja "Deudas": meses adeudados de Monotributo y casillas para generar sus VEPs.
  const deudas = crearRegistroDeudas({
    dataDir, conectado: () => auth.estaConectado(), obtenerRepo, log,
  });

  const cola = crearColaSubidas({
    repo: { subir: (item) => obtenerRepoDrive().subir(item) },
    archivoPendientes: path.join(dataDir, 'drive_pendientes.json'),
    carpetaStaging: path.join(dataDir, 'drive_staging'),
    log,
  });

  async function conectar() {
    await auth.conectar();
    necesitaReconectar = false;
    await fuente.volcar(); // escrituras de Estado clave que quedaron pendientes (nunca lanza)
    await deudas.volcar(); // meses adeudados que quedaron pendientes (nunca lanza)
  }

  function desconectar() {
    auth.desconectar();
    repoPlanilla = null;
    repoDrive = null;
    necesitaReconectar = false;
  }

  async function migrar() {
    const existe = (r) => (r && fs.existsSync(r) ? r : null);
    const r = await migrarExcel({
      api: apiViva,
      rutaMonotributo: existe(elegirExcel('monotributista')),
      rutaAutonomos: existe(elegirExcel('autonomo')),
      log,
    });
    guardarIdGoogle(configPath, 'spreadsheetId', r.spreadsheetId);
    repoPlanilla = null;
    avisoVarias = false;
    return { url: r.url, filas: r.filas };
  }

  async function reintentar() {
    await fuente.volcar();
    await deudas.volcar();
    return cola.reintentarPendientes();
  }

  async function estado() {
    const conectado = auth.estaConectado();
    const id = conectado ? leerIdGoogle(configPath, 'spreadsheetId') : null;
    return {
      conectado,
      necesitaReconectar,
      planillaUrl: id ? apiViva.sheets.url(id) : null,
      origenUltimaLectura,
      aviso: avisoUltimaLectura || (avisoVarias ? AVISO_VARIAS : null),
      drive: cola.estado(),
    };
  }

  return {
    auth, fuente, cola, deudas, estado, conectar, desconectar, migrar, reintentar,
    estaConectado: () => auth.estaConectado(),
  };
}

/** Al iniciar con Google conectado: vuelca Estado clave pendiente y reintenta las subidas. */
async function alIniciar(google, log = (m) => console.log(m)) {
  if (!google.estaConectado()) return;
  try { await google.fuente.volcar(); } catch (e) { log(`No se pudo volcar Estado clave pendiente: ${e.message}`); }
  if (google.deudas) {
    try { await google.deudas.volcar(); } catch (e) { log(`No se pudo volcar la hoja Deudas pendiente: ${e.message}`); }
  }
  try { await google.cola.reintentarPendientes(); } catch (e) { log(`No se pudieron reintentar las subidas pendientes: ${e.message}`); }
}

let singleton = null;

/** Crea el singleton la primera vez y lo reutiliza. */
function obtenerGoogle() {
  if (singleton) return singleton;
  const open = require('open');
  const { DATA_DIR, CONFIG_PATH, elegirExcel } = require('../config');
  const { leerClientes, leerAutonomos } = require('../excel');
  const google = crearGoogle({
    dataDir: DATA_DIR,
    configPath: CONFIG_PATH,
    abrirNavegador: (url) => { Promise.resolve(open(url)).catch(() => {}); },
    elegirExcel,
    leerExcel: (tipo) => (tipo === 'autonomos' ? leerAutonomos() : leerClientes()),
    log: (m) => console.log(m),
  });
  singleton = google;
  alIniciar(google).catch(() => {});
  return singleton;
}

module.exports = { obtenerGoogle, crearGoogle, alIniciar, leerIdGoogle, guardarIdGoogle, AVISO_VARIAS };
