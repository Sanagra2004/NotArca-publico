const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const packageJsonPath = path.join(root, 'package.json');
const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));

const version = packageJson.version || '0.0.0';
const releaseInfo = {
  version,
  releaseDate: new Date().toISOString(),
  product: packageJson.name || 'NotArca',
  notes: [
    'Instalación para estudios contables.',
    'Los datos del estudio quedan en C:\\NotArca\\DatosEstudio.',
    'Compatibilidad con WhatsApp Web y ARCA/AFIP.',
  ],
};

const outPath = path.join(root, 'release.json');
fs.writeFileSync(outPath, `${JSON.stringify(releaseInfo, null, 2)}\n`, 'utf8');
console.log(`release.json generado: ${outPath}`);
console.log(`Versión actual: ${version}`);
