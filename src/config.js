// src/config.js
// Configuracion central de rutas y parametros del proyecto.

const path = require('path');
const fs = require('fs');
const { getDefaultDataDir, ensureDefaultConfig, ensurePrivateDataStructure } = require('./bootstrap');

const BASE_DIR = path.resolve(__dirname, '..');
const DEFAULT_DATA_DIR = getDefaultDataDir();
// En una instalación comercial cada estudio puede guardar sus datos fuera del
// directorio de la aplicación usando NOTARCA_DATA_DIR.
const DATA_DIR = path.resolve(process.env.NOTARCA_DATA_DIR || DEFAULT_DATA_DIR);
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');

function cargarConfiguracionLocal() {
  ensurePrivateDataStructure(DATA_DIR);
  ensureDefaultConfig(DATA_DIR);

  try {
    const contenido = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    if (!contenido || typeof contenido !== 'object' || Array.isArray(contenido)) {
      throw new Error('debe contener un objeto JSON');
    }
    return contenido;
  } catch (e) {
    throw new Error(`No se pudo leer la configuración del estudio (${CONFIG_PATH}): ${e.message}`);
  }
}

const configuracionLocal = cargarConfiguracionLocal();

function elegirExcel(tipo = 'monotributista') {
  const candidatos = tipo === 'autonomo'
    ? ['autonomos_actualizado.xlsx', 'autonomos.xlsx']
    : ['clientes_actualizado.xlsx', 'clientes.xlsx'];
  for (const nombre of candidatos) {
    for (const carpeta of [DATA_DIR, BASE_DIR]) {
      const ruta = path.join(carpeta, nombre);
      if (fs.existsSync(ruta)) return ruta;
    }
  }
  const defaultNombre = tipo === 'autonomo' ? 'autonomos.xlsx' : 'clientes.xlsx';
  return path.join(DATA_DIR, defaultNombre);
}

const config = {
  BASE_DIR,
  DATA_DIR,
  CONFIG_PATH,
  ESTUDIO_NOMBRE: String(configuracionLocal.estudioNombre || 'NotArca'),
  ESTUDIO_CONTACTO: String(configuracionLocal.contacto || '+54 223 0000000'),
  EXCEL_PATH:        elegirExcel('monotributista'),
  CARPETA_VEPS:      path.join(DATA_DIR, 'veps_descargados'),
  CARPETA_AUTONOMOS: path.join(DATA_DIR, 'autonomos_descargados'),
  CARPETA_LOGS:      path.join(DATA_DIR, 'logs'),
  ARCHIVO_ERRORES:   path.join(DATA_DIR, 'logs', 'errores.txt'),
  WHATSAPP_SESSION:  path.join(DATA_DIR, 'whatsapp_session'),

  URL_ARCA: 'https://auth.afip.gob.ar/contribuyente_/login.xhtml',

  WHATSAPP_URL: 'https://web.whatsapp.com',
  // Variables disponibles: {nombre}, {mes}, {anio}
  // Ejemplo: 'Hola Analia, te envio el monotributo de mayo a pagar...'
  WHATSAPP_MENSAJE:
    'Hola {nombre}, te envio el monotributo a pagar correspondiente al mes de {mes}. ' +
    'Cualquier consulta me avisas. Saludos.',

  PORT: Number(process.env.PORT || 3737),
};

for (const dir of [config.DATA_DIR, config.CARPETA_VEPS, config.CARPETA_AUTONOMOS, config.CARPETA_LOGS, config.WHATSAPP_SESSION]) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

module.exports = { ...config, elegirExcel };
