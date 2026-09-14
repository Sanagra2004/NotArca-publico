// src/config.js
// Configuracion central de rutas y parametros del proyecto.

const path = require('path');
const fs = require('fs');

const BASE_DIR = path.resolve(__dirname, '..');

function elegirExcel(tipo = 'monotributista') {
  const candidatos = tipo === 'autonomo'
    ? ['autonomos_actualizado.xlsx', 'autonomos.xlsx']
    : ['clientes_actualizado.xlsx', 'clientes.xlsx'];
  for (const nombre of candidatos) {
    const ruta = path.join(BASE_DIR, nombre);
    if (fs.existsSync(ruta)) return ruta;
  }
  const defaultNombre = tipo === 'autonomo' ? 'autonomos.xlsx' : 'clientes.xlsx';
  return path.join(BASE_DIR, defaultNombre);
}

const config = {
  BASE_DIR,
  EXCEL_PATH:        elegirExcel('monotributista'),
  CARPETA_VEPS:      path.join(BASE_DIR, 'veps_descargados'),
  CARPETA_AUTONOMOS: path.join(BASE_DIR, 'autonomos_descargados'),
  CARPETA_LOGS:      path.join(BASE_DIR, 'logs'),
  ARCHIVO_ERRORES:   path.join(BASE_DIR, 'logs', 'errores.txt'),
  WHATSAPP_SESSION:  path.join(BASE_DIR, 'whatsapp_session'),

  URL_ARCA: 'https://auth.afip.gob.ar/contribuyente_/login.xhtml',

  WHATSAPP_URL: 'https://web.whatsapp.com',
  // Variables disponibles: {nombre}, {mes}, {anio}
  // Ejemplo: 'Hola Analia, te envio el monotributo de mayo a pagar...'
  WHATSAPP_MENSAJE:
    'Hola {nombre}, te envio el monotributo a pagar correspondiente al mes de {mes}. ' +
    'Cualquier consulta me avisas. Saludos.',

  PORT: 3737,
};

for (const dir of [config.CARPETA_VEPS, config.CARPETA_AUTONOMOS, config.CARPETA_LOGS, config.WHATSAPP_SESSION]) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

module.exports = { ...config, elegirExcel };
