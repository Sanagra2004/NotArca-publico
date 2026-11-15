// Fake en memoria de GoogleApi (ver src/google/api.js) para tests.
const MIME_CARPETA = 'application/vnd.google-apps.folder';
const MIME_PLANILLA = 'application/vnd.google-apps.spreadsheet';

function colANum(letras) {
  let n = 0;
  for (const ch of letras.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n; // 1-based
}

// "'Hoja'!B2:C3" | "Hoja" | "'Hoja'!B:B" | "Hoja!F7" -> { hoja, c1, r1, c2, r2 } (0-based, null = sin límite)
function parseRango(rango) {
  let hoja = rango;
  let resto = null;
  const i = rango.lastIndexOf('!');
  if (i >= 0) { hoja = rango.slice(0, i); resto = rango.slice(i + 1); }
  if (hoja.startsWith("'") && hoja.endsWith("'")) hoja = hoja.slice(1, -1).replace(/''/g, "'");
  const out = { hoja, c1: null, r1: null, c2: null, r2: null };
  if (resto === null) return out;
  const m = resto.match(/^([A-Za-z]+)?(\d+)?(?::([A-Za-z]+)?(\d+)?)?$/);
  if (!m) throw new Error(`Unable to parse range: ${rango}`);
  const [, ca, ra, cb, rb] = m;
  out.c1 = ca ? colANum(ca) - 1 : null;
  out.r1 = ra ? Number(ra) - 1 : null;
  if (cb !== undefined || rb !== undefined) {
    out.c2 = cb ? colANum(cb) - 1 : null;
    out.r2 = rb ? Number(rb) - 1 : null;
  } else { out.c2 = out.c1; out.r2 = out.r1; }
  return out;
}

function crearFakeGoogle() {
  const archivos = {};
  const planillas = {};
  const fallos = {};
  const llamadas = {};
  let seqId = 0;
  let seqTiempo = 0;

  const nuevoId = (pref) => `${pref}${++seqId}`;
  const nuevoTiempo = () => new Date(Date.UTC(2026, 0, 1) + (++seqTiempo) * 1000).toISOString();

  // Cuenta la llamada y aplica fallos programados; devuelve una función async envuelta.
  function envolver(clave, fn) {
    return async (...args) => {
      llamadas[clave] = (llamadas[clave] || 0) + 1;
      const f = fallos[clave];
      if (f && f.veces > 0) {
        f.veces -= 1;
        throw f.error;
      }
      return fn(...args);
    };
  }

  function exigirPadre(padreId) {
    if (padreId && (!archivos[padreId] || archivos[padreId].trashed)) {
      throw Object.assign(new Error(`File not found: ${padreId}.`), { code: 404 });
    }
  }

  function crearArchivo(props) {
    const id = nuevoId('f');
    archivos[id] = { id, name: '', parents: [], appProperties: {}, mimeType: 'application/octet-stream',
      trashed: false, ...props, createdTime: nuevoTiempo() };
    return archivos[id];
  }

  function hojaDe(planilla, titulo) {
    if (!planilla.hojas[titulo]) throw new Error(`Unable to parse range: ${titulo}`);
    return planilla.hojas[titulo];
  }

  const api = {
    archivos,
    planillas,
    fallar(clave, error, veces = Infinity) { fallos[clave] = { error, veces }; },
    contar(clave) { return llamadas[clave] || 0; },
    drive: {
      buscar: envolver('drive.buscar', async ({ appProperties, nombre, padreId, carpeta } = {}) => {
        return Object.values(archivos)
          .filter((a) => !a.trashed)
          .filter((a) => Object.entries(appProperties || {}).every(([k, v]) => a.appProperties[k] === v))
          .filter((a) => nombre === undefined || a.name === nombre)
          .filter((a) => !padreId || a.parents.includes(padreId))
          .filter((a) => !carpeta || a.mimeType === MIME_CARPETA)
          .sort((a, b) => (a.createdTime < b.createdTime ? -1 : 1))
          .map((a) => ({ id: a.id, name: a.name, createdTime: a.createdTime }));
      }),
      crearCarpeta: envolver('drive.crearCarpeta', async (nombre, padreId, appProperties) =>
        exigirPadre(padreId) || crearArchivo({ name: nombre, mimeType: MIME_CARPETA, parents: padreId ? [padreId] : [],
          appProperties: { ...(appProperties || {}) } }).id),
      subirPdf: envolver('drive.subirPdf', async ({ nombre, padreId, rutaLocal }) =>
        exigirPadre(padreId) || crearArchivo({ name: nombre, mimeType: 'application/pdf', parents: padreId ? [padreId] : [], rutaLocal }).id),
      reemplazarPdf: envolver('drive.reemplazarPdf', async (fileId, rutaLocal) => {
        if (!archivos[fileId]) throw new Error(`File not found: ${fileId}`);
        archivos[fileId].rutaLocal = rutaLocal;
      }),
    },
    sheets: {
      crearPlanilla: envolver('sheets.crearPlanilla', async (titulo, hojas, appProperties) => {
        const archivo = crearArchivo({ name: titulo, mimeType: MIME_PLANILLA, appProperties: { ...(appProperties || {}) } });
        const id = archivo.id;
        const hojaIds = {};
        const dic = {};
        hojas.forEach((h, i) => {
          dic[h.titulo] = (h.filas || []).map((f) => f.map((v) => String(v ?? '')));
          hojaIds[h.titulo] = i;
        });
        planillas[id] = { titulo, appProperties: { ...(appProperties || {}) }, hojas: dic, formatos: [], hojaIds: { ...hojaIds } };
        return { id, url: api.sheets.url(id), hojaIds };
      }),
      leer: envolver('sheets.leer', async (id, rango) => {
        const p = planillas[id];
        if (!p) throw new Error(`Requested entity was not found: ${id}`);
        const r = parseRango(rango);
        const filas = hojaDe(p, r.hoja);
        const r1 = r.r1 ?? 0;
        const r2 = r.r2 ?? filas.length - 1;
        const c1 = r.c1 ?? 0;
        const out = [];
        for (let i = r1; i <= r2 && i < filas.length; i++) {
          const fila = filas[i];
          const c2 = r.c2 ?? fila.length - 1;
          out.push(fila.slice(c1, c2 + 1));
        }
        return out.map((f) => f.slice());
      }),
      escribir: envolver('sheets.escribir', async (id, datos) => {
        const p = planillas[id];
        if (!p) throw new Error(`Requested entity was not found: ${id}`);
        for (const { rango, valores } of datos) {
          const r = parseRango(rango);
          const filas = hojaDe(p, r.hoja);
          valores.forEach((fila, dy) => {
            const y = (r.r1 ?? 0) + dy;
            while (filas.length <= y) filas.push([]);
            fila.forEach((v, dx) => {
              const x = (r.c1 ?? 0) + dx;
              while (filas[y].length <= x) filas[y].push('');
              filas[y][x] = String(v ?? '');
            });
          });
        }
      }),
      limpiar: envolver('sheets.limpiar', async (id, rango) => {
        const p = planillas[id];
        if (!p) throw new Error(`Requested entity was not found: ${id}`);
        const r = parseRango(rango);
        const filas = hojaDe(p, r.hoja);
        const r1 = r.r1 ?? 0;
        const r2 = r.r2 ?? filas.length - 1;
        for (let y = r1; y <= r2 && y < filas.length; y++) {
          const c2 = r.c2 ?? filas[y].length - 1;
          for (let x = r.c1 ?? 0; x <= c2 && x < filas[y].length; x++) filas[y][x] = '';
        }
        // Recorta filas y celdas vacías del final, como hace Sheets al leer.
        for (const f of filas) while (f.length && f[f.length - 1] === '') f.pop();
        while (filas.length && filas[filas.length - 1].length === 0) filas.pop();
      }),
      hojas: envolver('sheets.hojas', async (id) => {
        const p = planillas[id];
        if (!p) throw new Error(`Requested entity was not found: ${id}`);
        const out = {};
        Object.keys(p.hojas).forEach((t, i) => { out[t] = p.hojaIds && t in p.hojaIds ? p.hojaIds[t] : i; });
        return out;
      }),
      agregarHoja: envolver('sheets.agregarHoja', async (id, titulo) => {
        const p = planillas[id];
        if (!p) throw new Error(`Requested entity was not found: ${id}`);
        if (p.hojas[titulo]) throw new Error(`A sheet with the name "${titulo}" already exists.`);
        p.hojas[titulo] = [];
        p.hojaIds = p.hojaIds || {};
        p.hojaIds[titulo] = 100 + Object.keys(p.hojaIds).length;
        return p.hojaIds[titulo];
      }),
      formatear: envolver('sheets.formatear', async (id, requests) => {
        const p = planillas[id];
        if (!p) throw new Error(`Requested entity was not found: ${id}`);
        p.formatos.push(...requests);
      }),
      url(id) { return `https://docs.google.com/spreadsheets/d/${id}/edit`; },
    },
  };
  return api;
}

module.exports = { crearFakeGoogle };
