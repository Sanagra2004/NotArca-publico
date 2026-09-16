const fs = require('fs');
const path = require('path');
const { CARPETA_LOGS } = require('./config');

function fechaArchivo() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function agregarSeccion(lineas, titulo, cuits, detalle = {}) {
  lineas.push(`${titulo} (${cuits.length})`);
  if (cuits.length === 0) {
    lineas.push('  Ninguno.');
  } else {
    cuits.forEach((cuit) => {
      const d = detalle[cuit] || {};
      lineas.push(`  - ${d.nombre || 'Sin nombre'} | CUIT: ${cuit}${d.motivo ? ` | ${d.motivo}` : ''}`);
    });
  }
  lineas.push('');
}

function guardarResumen(titulo, resultado, extra = []) {
  fs.mkdirSync(CARPETA_LOGS, { recursive: true });
  const lineas = [
    'RESUMEN DE EJECUCIÓN',
    `Tipo de corrida: ${titulo}`,
    `Fecha: ${new Date().toLocaleString('es-AR')}`,
    '',
  ];

  agregarSeccion(lineas, 'VEPs descargados correctamente', resultado.ok || [], resultado.detalle);
  agregarSeccion(lineas, 'Clientes ya al día', resultado.yaPago || [], resultado.detalle);
  agregarSeccion(lineas, 'Cambio de clave requerido', resultado.cambioClave || [], resultado.detalle);
  agregarSeccion(lineas, 'Contraseña equivocada', resultado.claveEquivocada || [], resultado.detalle);
  agregarSeccion(lineas, 'Método de pago no encontrado', resultado.metodoNoEncontrado || [], resultado.detalle);
  agregarSeccion(lineas, 'Clientes saltados', resultado.saltados || [], resultado.detalle);
  agregarSeccion(lineas, 'Clientes con error', resultado.error || [], resultado.detalle);

  for (const item of extra) {
    lineas.push(`${item.titulo} (${item.valores.length})`);
    if (item.valores.length === 0) lineas.push('  Ninguno.');
    else item.valores.forEach((cuit) => lineas.push(`  - CUIT: ${cuit}`));
    lineas.push('');
  }

  const archivo = path.join(CARPETA_LOGS, `resumen_${fechaArchivo()}.txt`);
  fs.writeFileSync(archivo, `${lineas.join('\n')}\n`, 'utf8');
  return archivo;
}

module.exports = { guardarResumen };
