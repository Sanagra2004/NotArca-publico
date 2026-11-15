// Subida de VEPs a Google Drive: carpetas NotArca/AAAA-MM/<Tipo>, reemplazo de
// archivos existentes y una cola en segundo plano que guarda en disco lo que
// no pudo subir. No lee config: recibe todo por parámetro.
const fs = require('fs');
const path = require('path');
const { carpetaPeriodo, carpetaTipo, nombreArchivo } = require('./rutasDrive');
const { conReintentos, dormir, esNoEncontrado } = require('./reintentos');

function crearRepoDrive({ api, rootFolderId: rootGuardado, guardarRootId }) {
  const { drive } = api;
  let rootFolderId = rootGuardado || null;
  let rootVerificado = !rootFolderId; // un ID guardado puede haber dejado de existir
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

  // Si el rootFolderId guardado da 404, se busca/crea la raíz una sola vez.
  async function carpetaMes(periodo) {
    const root = await memo('', obtenerRoot);
    try {
      return await buscarOCrear(periodo, root);
    } catch (err) {
      if (rootVerificado || !esNoEncontrado(err) || root !== rootFolderId) throw err;
      rootVerificado = true;
      rootFolderId = null;
      cache.delete('');
      const nuevo = await memo('', obtenerRoot);
      return buscarOCrear(periodo, nuevo);
    }
  }

  async function carpetaDestino(item) {
    const periodo = carpetaPeriodo(item.periodo);
    const tipo = carpetaTipo(item.tipo);
    const mes = await memo(periodo, () => carpetaMes(periodo));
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

function claveItem(item) {
  return `${item.tipo}|${item.periodo}|${item.generadoEn || ''}|${item.rutaLocal}`;
}

// Nombre estable de la copia en staging: <tipo>-<AAAA-MM>-<cuit>[-gen-<AAAA-MM>].pdf
function nombreStaging(item) {
  const cuit = String(item.cuit ?? '').replace(/\D/g, '');
  const gen = item.generadoEn ? `-gen-${carpetaPeriodo(item.generadoEn)}` : '';
  return `${item.tipo}-${carpetaPeriodo(item.periodo)}-${cuit}${gen}.pdf`;
}

/**
 * Cola de subidas. Si se da `carpetaStaging`, al encolar se copia el PDF a un
 * archivo estable de esa carpeta: la corrida siguiente regenera el VEP en la
 * misma ruta y un pendiente no debe subir el PDF de otro mes.
 */
function crearColaSubidas({ repo, archivoPendientes, carpetaStaging = null, log = () => {}, esperar = dormir }) {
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
    try {
      await conReintentos(() => repo.subir(item), { esperar });
      return null;
    } catch (err) {
      return err;
    }
  }

  function esDeStaging(ruta) {
    return !!carpetaStaging && path.dirname(path.resolve(ruta)) === path.resolve(carpetaStaging);
  }

  function borrarStaging(item) {
    if (!esDeStaging(item.rutaLocal)) return;
    try { fs.unlinkSync(item.rutaLocal); } catch (err) {
      if (err.code !== 'ENOENT') log(`No se pudo borrar la copia temporal ${item.rutaLocal}: ${err.message}`);
    }
  }

  // Copia el PDF a staging; si falla, se sigue con la ruta original.
  function aStaging(item) {
    if (!carpetaStaging) return item;
    try {
      fs.mkdirSync(carpetaStaging, { recursive: true });
      const destino = path.join(carpetaStaging, nombreStaging(item));
      fs.copyFileSync(item.rutaLocal, destino);
      return { ...item, rutaLocal: destino };
    } catch (err) {
      if (err.code !== 'ENOENT' || fs.existsSync(item.rutaLocal)) {
        log(`No se pudo hacer la copia temporal de ${item.rutaLocal} (${err.message}); se usa el original.`);
      }
      return item;
    }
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
      borrarStaging(item);
      subidos++;
    }
    avisar();
  }

  function encolar(itemOriginal) {
    const item = aStaging(itemOriginal);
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
          borrarStaging(item);
          continue;
        }
        const err = await subirConReintentos(item);
        if (err) {
          log(`Pendiente sigue sin subirse: ${item.rutaLocal} - ${err.message}`);
        } else {
          sacar();
          borrarStaging(item);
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

module.exports = { crearRepoDrive, crearColaSubidas, nombreStaging };
