const fs = require('fs');
const os = require('os');
const path = require('path');

function getDefaultDataDir() {
  if (process.platform === 'win32') {
    return path.join('C:\\', 'NotArca', 'DatosEstudio');
  }

  return path.join(os.homedir(), '.notarca');
}

function ensureDirectoryTree(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function ensureDefaultConfig(dataDir) {
  const configPath = path.join(dataDir, 'config.json');
  if (fs.existsSync(configPath)) return configPath;

  ensureDirectoryTree(dataDir);
  const defaultConfig = {
    estudioNombre: 'Estudio Contable',
    contacto: '+54 223 0000000',
    notas: 'Archivo generado automáticamente por NotArca. Personalizar con los datos del estudio.',
  };

  fs.writeFileSync(configPath, `${JSON.stringify(defaultConfig, null, 2)}\n`, 'utf8');
  return configPath;
}

function ensurePrivateDataStructure(dataDir) {
  ensureDirectoryTree(dataDir);
  const subdirs = [
    'logs',
    'veps_descargados',
    'autonomos_descargados',
    'whatsapp_session',
  ];

  for (const dir of subdirs) {
    ensureDirectoryTree(path.join(dataDir, dir));
  }
}

module.exports = {
  getDefaultDataDir,
  ensureDirectoryTree,
  ensureDefaultConfig,
  ensurePrivateDataStructure,
};
