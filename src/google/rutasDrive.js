// Rutas y nombres de los VEPs en Google Drive. Lógica pura: no lee config.

const CARPETAS_TIPO = {
  monotributo: 'Monotributo',
  autonomos: 'Autónomos',
};

const CARACTERES_INVALIDOS = /[\/\\:*?"<>|]/g;

// Fecha -> 'MM/AAAA' (mes y año locales).
function periodoDeFecha(fecha) {
  const mes = String(fecha.getMonth() + 1).padStart(2, '0');
  return `${mes}/${fecha.getFullYear()}`;
}

// 'MM/AAAA' -> 'AAAA-MM'.
function carpetaPeriodo(periodo) {
  const [mes, anio] = periodo.split('/');
  return `${anio}-${mes}`;
}

// 'monotributo' | 'autonomos' -> 'Monotributo' | 'Autónomos'.
function carpetaTipo(tipo) {
  const carpeta = CARPETAS_TIPO[tipo];
  if (!carpeta) throw new Error(`Tipo de contribuyente desconocido: ${tipo}`);
  return carpeta;
}

// Reemplaza cada carácter no permitido en nombres de Drive por '-' y recorta espacios.
function sanear(texto) {
  return String(texto ?? '').replace(CARACTERES_INVALIDOS, '-').trim();
}

// Nombre del PDF: 'Nombre - CUIT - MM-AAAA.pdf'; si es atrasado, agrega
// '(atrasado, gen MM-AAAA)'. Sin nombre, empieza directamente con el CUIT.
function nombreArchivo({ nombre, cuit, periodo, generadoEn }) {
  const periodoArchivo = periodo.replace('/', '-');
  const sufijo = generadoEn
    ? `${periodoArchivo} (atrasado, gen ${generadoEn.replace('/', '-')})`
    : periodoArchivo;
  const partes = [sanear(nombre), cuit, sufijo].filter(p => p !== '');
  return `${partes.join(' - ')}.pdf`;
}

module.exports = { periodoDeFecha, carpetaPeriodo, carpetaTipo, nombreArchivo };
