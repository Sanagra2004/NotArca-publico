// Subida de VEPs a Google Drive: carpetas NotArca/AAAA-MM/<Tipo>, reemplazo de
// archivos existentes y una cola en segundo plano que guarda en disco lo que
// no pudo subir. No lee config: recibe todo por parámetro.
const fs = require('fs');
const { carpetaPeriodo, carpetaTipo, nombreArchivo } = require('./rutasDrive');

const ESPERAS_MS = [1000, 2000, 4000];

function dormir(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function crearRepoDrive({ api, rootFolderId, guardarRootId }) {
  const { drive } = api;
  const cache = new Map(); // ruta -> Promise<id>

  function memo(clave, crear) {
    if (!cache.has(clave)) {
      const p = crear().catch((err) => { cache.delete(clave); throw err; });
      cache.set(clave, p);
    }
    return cache.get(clave);
  }

  async function obtenerRoot() {
    if (rootFolderId) return rootFolderId;
    const halladas = await drive.buscar({ appProperties: { notarca: 'root' }, carpeta: true });
    let id;
    if (halladas.length > 0) {
      id = [...halladas].sort((a, b) => (a.createdTime < b.createdTime ? 1 : -1))[0].id;
    } else {
      id = await drive.crearCarpeta('NotArca', null, { notarca: 'root' });
    }
    if (guardarRootId) guardarRootId(id);
    return id;
  }

  async function buscarOCrear(nombre, padreId) {
    const halladas = await drive.buscar({ nombre, padreId, carpeta: true });
    if (halladas.length > 0) return halladas[0].id;
    return drive.crearCarpeta(nombre, padreId);
  }

  async function carpetaDestino(item) {
    const periodo = carpetaPeriodo(item.periodo);
    const tipo = carpetaTipo(item.tipo);
    const root = await memo('', obtenerRoot);
    const mes = await memo(periodo, () => buscarOCrear(periodo, root));
    return memo(`${periodo}/${tipo}`, () => buscarOCrear(tipo, mes));
  }

  async function subir(item) {
    const padreId = await carpetaDestino(item);
    const nombre = nombreArchivo(item);
    const existentes = await drive.buscar({ nombre, padreId });
    if (existentes.length > 0) {
      await drive.reemplazarPdf(existentes[0].id, item.rutaLocal);
      return existentes[0].id;
    }
    return drive.subirPdf({ nombre, padreId, rutaLocal: item.rutaLocal });
  }

  return { subir };
}

function esErrorDeAutenticacion(err) {
  const estado = err?.code ?? err?.status ?? err?.response?.status;
  return estado === 401 || estado === 403 || estado === '401' || estado === '403'
    || /invalid_grant/i.test(String(err?.message ?? ''));
}

function claveItem(item) {
  return `${item.tipo}|${item.periodo}|${item.generadoEn || ''}|${item.rutaLocal}`;
}

function crearColaSubidas({ repo, archivoPendientes, log = () => {}, esperar = dormir }) {
  const oyentes = [];
  let subidos = 0;
  let errores = 0;
  let cadena = Promise.resolve();
  let enCurso = 0;

  function leerPendientes() {
    let texto;
    try {
      texto = fs.readFileSync(archivoPendientes, 'utf8');
    } catch (err) {
      if (err.code !== 'ENOENT') log(`No se pudo leer ${archivoPendientes}: ${err.message}`);
      return [];
    }
    try {
      const datos = JSON.parse(texto);
      if (Array.isArray(datos)) return datos;
      log(`Archivo de pendientes inválido, se ignora: ${archivoPendientes}`);
    } catch {
      log(`Archivo de pendientes con JSON inválido, se ignora: ${archivoPendientes}`);
    }
    return [];
  }

  function escribirPendientes(items) {
    const tmp = `${archivoPendientes}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(items, null, 2));
    fs.renameSync(tmp, archivoPendientes);
  }

  function agregarPendiente(item) {
    const clave = claveItem(item);
    const resto = leerPendientes().filter((p) => claveItem(p) !== clave);
    resto.push(item);
    escribirPendientes(resto);
  }

  function estado() {
    return { subidos, pendientes: leerPendientes().length, errores };
  }

  function avisar() {
    const e = estado();
    for (const fn of oyentes) {
      try { fn(e); } catch (err) { log(`Error en oyente de cola: ${err.message}`); }
    }
  }

  // Hasta 4 intentos; los errores de autenticación no se reintentan.
  async function subirConReintentos(item) {
    let ultimo;
    for (let intento = 0; intento <= ESPERAS_MS.length; intento++) {
      try {
        await repo.subir(item);
        return null;
      } catch (err) {
        ultimo = err;
        if (esErrorDeAutenticacion(err) || intento === ESPERAS_MS.length) break;
        await esperar(ESPERAS_MS[intento]);
      }
    }
    return ultimo;
  }

  async function procesar(item) {
    if (!fs.existsSync(item.rutaLocal)) {
      log(`Archivo local inexistente, se descarta: ${item.rutaLocal}`);
      return;
    }
    const err = await subirConReintentos(item);
    if (err) {
      log(`No se pudo subir a Drive (queda pendiente): ${item.rutaLocal} - ${err.message}`);
      agregarPendiente(item);
      errores++;
    } else {
      subidos++;
    }
    avisar();
  }

  function encolar(item) {
    enCurso++;
    cadena = cadena
      .then(() => procesar(item))
      .catch((err) => log(`Error inesperado en la cola de subidas: ${err.message}`))
      .then(() => { enCurso--; });
  }

  async function terminar() {
    while (enCurso > 0) await cadena;
  }

  async function reintentarPendientes() {
    await terminar();
    let subidosAhora = 0;
    enCurso++;
    const trabajo = cadena.then(async () => {
      for (const item of leerPendientes()) {
        const clave = claveItem(item);
        const sacar = () => escribirPendientes(leerPendientes().filter((p) => claveItem(p) !== clave));
        if (!fs.existsSync(item.rutaLocal)) {
          log(`Archivo local inexistente, se descarta: ${item.rutaLocal}`);
          sacar();
          continue;
        }
        const err = await subirConReintentos(item);
        if (err) {
          log(`Pendiente sigue sin subirse: ${item.rutaLocal} - ${err.message}`);
        } else {
          sacar();
          subidos++;
          subidosAhora++;
        }
      }
      avisar();
    }).catch((err) => log(`Error al reintentar pendientes: ${err.message}`))
      .then(() => { enCurso--; });
    cadena = trabajo;
    await trabajo;
    return { subidos: subidosAhora, pendientes: leerPendientes().length };
  }

  function onCambio(fn) {
    oyentes.push(fn);
  }

  return { encolar, terminar, reintentarPendientes, estado, onCambio };
}

module.exports = { crearRepoDrive, crearColaSubidas };
