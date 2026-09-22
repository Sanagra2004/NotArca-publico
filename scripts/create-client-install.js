const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const OUT = path.join(ROOT, 'client-template');

function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
}

function copyDir(src, dest) {
  ensureDir(dest);
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDir(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function writeInstallerGuide() {
  const guide = `# Instalación para estudio contable

## 1) Requisitos
- Windows 10 o superior
- Conexión a Internet para activar el navegador/WhatsApp y descargar PDFs
- Permisos para guardar archivos en C:\\NotArca\\DatosEstudio

## 2) Instalar la aplicación
1. Ejecutar el archivo de instalación generado en la carpeta dist/.
2. Elegir la carpeta de instalación por defecto.
3. Aceptar el acceso directo en Escritorio y Menú de Inicio.

## 3) Primer uso
1. Abrir NotArca desde el acceso directo.
2. Confirmar que la carpeta de datos del estudio existe en:
   C:\\NotArca\\DatosEstudio
3. Revisar que config.json contenga el nombre del estudio y el contacto.
4. Colocar el archivo Excel del cliente en la carpeta de datos.

## 4) Datos del estudio
La app separa el código de la información privada. Los archivos importantes se guardan en:

- C:\\NotArca\\DatosEstudio\\config.json
- C:\\NotArca\\DatosEstudio\\clientes.xlsx
- C:\\NotArca\\DatosEstudio\\veps_descargados
- C:\\NotArca\\DatosEstudio\\logs
- C:\\NotArca\\DatosEstudio\\whatsapp_session

## 5) Actualizaciones
Al publicar una nueva versión, volver a ejecutar el instalador nuevo y mantener la carpeta de datos del estudio.
`;

  fs.writeFileSync(path.join(OUT, 'INSTALACION.md'), guide, 'utf8');
}

ensureDir(OUT);
if (fs.existsSync(DIST)) {
  copyDir(DIST, path.join(OUT, 'dist'));
}

writeInstallerGuide();
console.log(`Plantilla generada en: ${OUT}`);
