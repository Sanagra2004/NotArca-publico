// Tests del selector de medio de pago contra una página local (sin ARCA).
// Necesitan un Chromium de Playwright; si no hay, se saltean.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { chromium } = require('playwright');
const { SelectorMetodoPago } = require('../src/arcaMetodoPago');

async function lanzar() {
  const opciones = process.env.NOTARCA_TEST_CHROMIUM
    ? { executablePath: process.env.NOTARCA_TEST_CHROMIUM }
    : {};
  return chromium.launch(opciones).catch(() => null);
}

// Página que dibuja las tarjetas de medios de pago recién después de `demoraMs`.
function htmlConDemora(demoraMs) {
  return `<html><body><h2>Medios de pago</h2><div id="cards"></div>
  <script>
    setTimeout(() => {
      document.getElementById('cards').innerHTML =
        '<button>QR</button><button>Pagar</button><button>PagoMisCuentas</button>';
    }, ${demoraMs});
  </script></body></html>`;
}

test('esperarMediosDePago espera a que aparezcan las tarjetas', async (t) => {
  const browser = await lanzar();
  if (!browser) return t.skip('Chromium de Playwright no disponible');
  try {
    const page = await browser.newPage();
    await page.setContent(htmlConDemora(1500));
    const selector = new SelectorMetodoPago(page, () => {});
    const demora = await selector.esperarMediosDePago(['PagoMisCuentas'], 5000);
    assert.ok(demora !== null, 'debería encontrar el medio de pago');
    assert.ok(demora >= 1000, `esperó solo ${demora}ms`);
  } finally { await browser.close(); }
});

test('esperarMediosDePago devuelve null si nunca aparecen', async (t) => {
  const browser = await lanzar();
  if (!browser) return t.skip('Chromium de Playwright no disponible');
  try {
    const page = await browser.newPage();
    await page.setContent('<html><body>Cargando...</body></html>');
    const selector = new SelectorMetodoPago(page, () => {});
    assert.equal(await selector.esperarMediosDePago(['PagoMisCuentas'], 800), null);
  } finally { await browser.close(); }
});

test('guardarDiagnostico deja captura y HTML en la carpeta de logs', async (t) => {
  const browser = await lanzar();
  if (!browser) return t.skip('Chromium de Playwright no disponible');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notarca-diag-'));
  try {
    const page = await browser.newPage();
    await page.setContent('<html><body><h2>Medios de pago</h2></body></html>');
    const lineas = [];
    const selector = new SelectorMetodoPago(page, (l) => lineas.push(l), {
      carpetaDiagnostico: dir, etiqueta: '20123456789',
    });
    await selector.guardarDiagnostico();
    const archivos = fs.readdirSync(dir);
    assert.ok(archivos.some(f => /^metodo_pago_20123456789_.*\.png$/.test(f)), archivos.join(','));
    const html = archivos.find(f => f.endsWith('.html'));
    assert.match(fs.readFileSync(path.join(dir, html), 'utf8'), /Medios de pago/);
    assert.ok(lineas.some(l => /Diagnóstico guardado/.test(l)));
  } finally {
    await browser.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('guardarDiagnostico sin carpeta no hace nada', async () => {
  const selector = new SelectorMetodoPago({ frames: () => [] }, () => {});
  await selector.guardarDiagnostico(); // no debe tirar
});
