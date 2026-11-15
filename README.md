# Proyecto VEPs (versión JavaScript)

Versión en Node.js del proyecto original en Python. Automatiza:

1. **Descarga de VEPs** desde el portal ARCA/AFIP (con clave fiscal, monotributo).
2. **Envío de los PDFs por WhatsApp Web** a los teléfonos de los clientes.

Todo se controla desde una página local con botones que se abre automáticamente en el navegador.

---

## Requisitos

- **Node.js 18 o superior** → https://nodejs.org/
- **Google Chrome / Chromium** (Playwright instala su propio Chromium en el `postinstall`)

## Instalación (una sola vez)

Abrí una terminal en la carpeta `proyecto_veps_js` y corré:

```bash
npm install
```

Eso instala las dependencias y descarga el navegador que usa Playwright.

> Si por algún motivo el `postinstall` falla, podés correrlo a mano:
> ```bash
> npx playwright install chromium
> ```

## Cómo usarlo

### Ejecutable desktop para Windows

Para distribuir la aplicación a estudios contables, se puede levantar como una app desktop con Electron:

```bash
npm install
npm run desktop
```

Esto levanta la UI dentro de una ventana nativa y usa el mismo servidor local de la app en segundo plano. La carpeta de datos del estudio se crea por defecto en:

```text
C:\NotArca\DatosEstudio
```

Se puede sobreescribir con la variable de entorno `NOTARCA_DATA_DIR` si se quiere otra ubicación.

Para generar un instalador de Windows:

```bash
npm run dist:win
```

El instalador queda en la carpeta `dist/` y se puede entregar a cada cliente sin que tenga que instalar Node.js ni correr comandos manuales.

### Modo panel (recomendado — el de los botones)

```bash
npm start
```

Esto:
1. Levanta un servidor local en `http://localhost:3737`.
2. Abre Chrome en esa página automáticamente.
3. Tenés tres botones:
   - **▶ Iniciar descarga de VEPs (ARCA)** → abre un Chromium controlado, hace login en AFIP con cada cliente del Excel, genera el VEP, lo guarda como PDF en `veps_descargados/`.
   - **✉ Enviar VEPs por WhatsApp** → abre WhatsApp Web (la primera vez tenés que escanear el QR; después la sesión queda guardada en `whatsapp_session/`) y manda cada PDF al teléfono del cliente correspondiente.
   - **⚡ Flujo completo** → hace los dos pasos seguidos.

Los logs aparecen en vivo en la consola de la página.

### Datos por instalación

Los datos de cada estudio se guardan en la carpeta `data/`, separada del código
de la aplicación. Allí se encuentran los Excel, PDFs, logs y la sesión de
WhatsApp. Para una instalación comercial también se puede indicar otra carpeta
con la variable de entorno `NOTARCA_DATA_DIR`:

```powershell
$env:NOTARCA_DATA_DIR = "C:\NotArca\DatosEstudio"
npm.cmd start
```

La aplicación conserva compatibilidad con los Excel ubicados en la raíz del
proyecto, pero las nuevas instalaciones deben colocarlos dentro de `data/`.
Esto permite actualizar la aplicación sin mezclar el código con la información
privada del estudio.

Para personalizar el nombre y el contacto que aparecen en la portada, copiá
`config.example.json` como `data/config.json` y completá sus valores. Ese
archivo es local y no se versiona.

### Modo CLI (sin UI)

```bash
npm run veps        # solo descarga de VEPs
npm run whatsapp    # solo envío por WhatsApp (requiere PDFs ya descargados)
```

## Estructura de archivos

```
proyecto_veps_js/
├── package.json
├── README.md
├── data/                  ← datos privados de una instalación (no se versiona)
│   ├── clientes.xlsx
│   ├── autonomos.xlsx
│   ├── veps_descargados/
│   ├── autonomos_descargados/
│   ├── logs/
│   └── whatsapp_session/
├── public/
│   └── index.html         ← UI con botones
├── src/
│   ├── config.js          ← rutas y constantes
│   ├── excel.js           ← lectura del Excel
│   ├── arca.js            ← automatización ARCA/AFIP (Playwright)
│   ├── whatsapp.js        ← automatización WhatsApp Web
│   ├── server.js          ← servidor Express + SSE
│   ├── run_veps.js        ← CLI: solo VEPs
│   └── run_whatsapp.js    ← CLI: solo WhatsApp
├── veps_descargados/      ← PDFs generados (uno por CUIT)
├── logs/
│   ├── errores.txt        ← errores registrados
│   └── resumen_*.txt      ← resumen detallado de cada corrida
└── whatsapp_session/      ← caché de sesión de WhatsApp Web (no compartir)
```

## Formato del Excel

El archivo `clientes.xlsx` debe tener estas columnas en la primera fila:

| CUIT | Clave Fiscal | Teléfono | Nombre | Método de Pago |
|---|---|---|---|---|
| 20123456789 | CLAVE_DE_EJEMPLO | +5492230000000 | Perez | PagoMisCuentas |

Métodos válidos: `QR`, `Pagar`, `PagoMisCuentas`, `Interbanking`, `XN Group` (también acepta `N Group`). Por defecto: `PagoMisCuentas`.

El teléfono puede ir con o sin `+`, con o sin `54`/`549`. El módulo de WhatsApp normaliza al formato internacional.

## Notas

- El navegador de ARCA se abre **visible** a propósito, igual que en la versión Python: si AFIP pide captcha o la sesión se cuelga, podés intervenir a mano.
- WhatsApp Web también se abre visible. La primera vez tenés que escanear el QR con tu celular; las siguientes ejecuciones reusan la sesión guardada.
- Si un cliente falla, queda registrado en `logs/errores.txt` y el resto se procesa normalmente.
- Cada descarga o envío genera un resumen con cada CUIT agrupado por resultado en `logs/resumen_*.txt`.
- Los selectores de WhatsApp Web cambian seguido. Si rompe algún botón, hay fallbacks en `src/whatsapp.js` (`btnAdjuntar`, `btnEnviar`, etc.) — son los lugares más probables para ajustar.

## Google Sheets y Drive

NotArca puede guardar los clientes en una planilla de Google Sheets (editable desde el celular) y subir los PDFs a Google Drive. Configuración paso a paso, pensada para no técnicos: [docs/GOOGLE_SETUP.md](docs/GOOGLE_SETUP.md).

- Correr NotArca desde **un equipo a la vez**.
- `clientes_cache.json` (en la carpeta de datos) es la copia local de la planilla y contiene las **claves fiscales**, igual que el Excel: cuidala igual.

## Equivalencias con la versión Python

| Python (original)           | JavaScript (esta versión)        |
|-----------------------------|----------------------------------|
| `config.py`                 | `src/config.js`                  |
| `main.py` (lectura Excel)   | `src/excel.js`                   |
| `main.py` (CLI)             | `src/run_veps.js`                |
| `arca_automation_v2.py`     | `src/arca.js`                    |
| `pywhatkit` (no implementado) | `src/whatsapp.js` (Playwright) |
| (no había)                  | `src/server.js` + `public/`      |
