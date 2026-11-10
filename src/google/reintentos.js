// Política de reintentos compartida por Drive y Sheets: hasta 4 intentos con
// esperas de 1s, 2s y 4s; los errores de autenticación no se reintentan.

const ESPERAS_MS = [1000, 2000, 4000];

function dormir(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function esErrorDeAutenticacion(err) {
  const estado = err?.code ?? err?.status ?? err?.response?.status;
  return estado === 401 || estado === 403 || estado === '401' || estado === '403'
    || /invalid_grant/i.test(String(err?.message ?? ''));
}

function esNoEncontrado(err) {
  const estado = err?.code ?? err?.status ?? err?.response?.status;
  return estado === 404 || estado === '404' || err?.reason === 'notFound'
    || /Requested entity was not found|File not found/i.test(String(err?.message ?? ''));
}

/** Ejecuta fn con reintentos; si todos fallan, lanza el último error. */
async function conReintentos(fn, { esperar = dormir } = {}) {
  for (let intento = 0; ; intento++) {
    try {
      return await fn();
    } catch (err) {
      if (esErrorDeAutenticacion(err) || intento >= ESPERAS_MS.length) throw err;
      await esperar(ESPERAS_MS[intento]);
    }
  }
}

module.exports = { conReintentos, esErrorDeAutenticacion, esNoEncontrado, dormir, ESPERAS_MS };
