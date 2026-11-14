// src/arca.js
// Automatizacion de descarga de VEPs en el portal ARCA/AFIP.

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { URL_ARCA, CARPETA_VEPS, CARPETA_LOGS, ARCHIVO_ERRORES } = require('./config');

const soloDigitosCuit = (cuit) => String(cuit || '').replace(/\D/g, '') || 'sin-cuit';
const { normalizarMetodoPago } = require('./excel');
const { esClaveEquivocada } = require('./arcaLogin');
const { crearMensajeDeuda, periodosAdeudados } = require('./deuda');
const { iniciarSesionDescarga, registrarDescargaExitosa, cerrarSesionDescarga } = require('./audit');
const { buscarObligacionesDelPeriodo } = require('./arcaObligaciones');
const { SelectorMetodoPago } = require('./arcaMetodoPago');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// Marcas especiales del estado del cliente
const YA_PAGO = Symbol('YA_PAGO');
const CAMBIO_CLAVE = Symbol('CAMBIO_CLAVE');
const CLAVE_EQUIVOCADA = Symbol('CLAVE_EQUIVOCADA');
const METODO_NO_ENCONTRADO = Symbol('METODO_NO_ENCONTRADO');

// Clasifica el valor devuelto por procesarCliente en una etiqueta de resultado.
function clasificarResultado(ruta) {
  if (ruta === YA_PAGO) return 'yaPago';
  if (ruta === CAMBIO_CLAVE) return 'cambioClave';
  if (ruta === CLAVE_EQUIVOCADA) return 'claveEquivocada';
  if (ruta === METODO_NO_ENCONTRADO) return 'metodoNoEncontrado';
  if (ruta && ruta.tipo === 'error') return 'error';
  if (ruta && typeof ruta === 'string') return 'ok';
  return 'error';
}

// Avisa al hook onResultado (si hay); un fallo del hook se loguea y no corta la corrida.
async function notificarResultado(hooks, datos, log = console.log) {
  if (!hooks || typeof hooks.onResultado !== 'function') return;
  try {
    await hooks.onResultado(datos);
  } catch (e) {
    log(`  ⚠ Error en hook: ${e.message}`);
  }
}

function registrarError(cuit, mensaje, log = console.log) {
  fs.appendFileSync(ARCHIVO_ERRORES, `[CUIT: ${cuit}] ${mensaje}\n`, 'utf-8');
  log(`  X Error ${cuit}: ${mensaje}`);
}

function limpiarCuit(cuit) {
  const cuitStr = String(cuit).split('.')[0];
  return cuitStr.replace(/-/g, '').replace(/\s/g, '').trim();
}

// Mueve los PDFs existentes a una subcarpeta archivo_AAAA-MM-DD-HHMM/
// para que cada corrida arranque limpia y no se mezclen meses.
function archivarPDFsViejos(log = console.log) {
  if (!fs.existsSync(CARPETA_VEPS)) return;
  const archivos = fs.readdirSync(CARPETA_VEPS).filter(f => f.toLowerCase().endsWith('.pdf'));
  if (archivos.length === 0) return;
  const d = new Date();
  const stamp = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}_${String(d.getHours()).padStart(2,'0')}${String(d.getMinutes()).padStart(2,'0')}`;
  const dest = path.join(CARPETA_VEPS, `archivo_${stamp}`);
  fs.mkdirSync(dest, { recursive: true });
  let movidos = 0;
  for (const f of archivos) {
    try {
      fs.renameSync(path.join(CARPETA_VEPS, f), path.join(dest, f));
      movidos++;
    } catch (e) {
      log(`  ⚠ No pude mover ${f}: ${e.message}`);
    }
  }
  log(`\n  📦 ${movidos} PDF(s) del periodo anterior movidos a: ${dest}\n`);
}

// Nombre local del PDF: VEP_<cuit>.pdf (mes actual) o VEP_<cuit>_MM-AAAA.pdf (mes atrasado).
function nombrePdfVep(cuitLogin, periodoAtrasado = null) {
  return periodoAtrasado
    ? `VEP_${cuitLogin}_${periodoAtrasado.replace('/', '-')}.pdf`
    : `VEP_${cuitLogin}.pdf`;
}

function periodoDeHoy() {
  const d = new Date();
  return String(d.getMonth() + 1).padStart(2, '0') + '/' + d.getFullYear();
}

/**
 * opciones.periodo: 'MM/AAAA' a tildar (por defecto, el mes actual). Si es otro mes,
 *   el PDF se guarda como VEP_<cuit>_MM-AAAA.pdf.
 * opciones.info: objeto que se completa con info.deudas = ['MM/AAAA', ...] (meses
 *   anteriores adeudados) cuando se pudo leer el estado de cuenta; si no, queda sin definir.
 */
async function procesarCliente(page, cliente, headlessContext, log = console.log, opciones = {}) {
  const cuit = String(cliente['CUIT'] || '').trim();
  const clave = String(cliente['Clave Fiscal'] || '').trim();
  const nombre = String(cliente['Nombre'] || '').trim();
  const metodo = normalizarMetodoPago(cliente['Método de Pago'] || 'PagoMisCuentas');
  const cuitLogin = limpiarCuit(cuit);

  const sep = '-'.repeat(50);
  log(`\n${sep}\n  Procesando: ${nombre} | CUIT: ${cuit}\n${sep}`);

  const periodoActual = periodoDeHoy();
  const periodoObjetivo = opciones.periodo || periodoActual;
  const esAtrasado = periodoObjetivo !== periodoActual;
  const info = opciones.info || {};

  let mono = null, ccma = null, vepPage = null;
  // (ccma puede reasignarse si la SPA abre nueva pestana)

  try {
    log('  [1/7] Login en ARCA...');
    await page.goto(URL_ARCA, { waitUntil: 'load', timeout: 60000 });
    await page.waitForSelector("input[name='F1:username']", { timeout: 20000 });
    await page.fill("input[name='F1:username']", cuitLogin);
    await page.click("input#F1\\:btnSiguiente");
    await page.waitForSelector("input[name='F1:password']", { timeout: 20000 });
    await page.fill("input[name='F1:password']", clave);
    await page.click("input[type='submit'][value='Ingresar']");

    try {
      await page.waitForURL('**/portal/**', { timeout: 30000 });
    } catch (e) {
      let errorMsg = '';
      const selErr = ["#F1\\:errors", '.rich-messages', "[id*='error']", "[class*='error']"];
      for (const sel of selErr) {
        try {
          const el = page.locator(sel).first();
          if (await el.isVisible()) { errorMsg = await el.innerText(); break; }
        } catch {}
      }
      const url = page.url();
      if (url.includes('vencida') || url.includes('cambio')) {
        log(`  [1/7] ⚠ AFIP pide cambio de clave.`);
        return CAMBIO_CLAVE;
      }
      if (esClaveEquivocada(errorMsg)) {
        log(`  [1/7] ❌ Contraseña equivocada.`);
        return CLAVE_EQUIVOCADA;
      }
      throw new Error(`Login fallido. URL: ${url}. ${errorMsg}`.trim());
    }
    log(`  [1/7] Login exitoso. URL: ${page.url()}`);

    log("  [2/7] Click en 'Ver todos'...");
    await page.waitForSelector('text=Ver todos', { timeout: 20000, state: 'visible' });
    await page.click('text=Ver todos');
    await page.waitForLoadState('load', { timeout: 20000 });

    log('  [3/7] Abriendo Monotributo...');
    const [monoPage] = await Promise.all([
      page.context().waitForEvent('page', { timeout: 30000 }),
      page.click('text=Monotributo'),
    ]);
    mono = monoPage;
    await mono.waitForLoadState('load', { timeout: 30000 });

    // En caso de que el usuario represente a multiples CUITs
    log('  [3/7b] Verificando selector de representacion...');
    try {
      const btnRepresentar = mono.locator(`text=${cuitLogin}, input[value="${cuitLogin}"]`).first();
      if (await btnRepresentar.isVisible({ timeout: 5000 }).catch(() => false)) {
        log(`  [3/7b] Selector de representacion encontrado para ${cuitLogin}, seleccionando...`);
        await btnRepresentar.click();
        await sleep(2000);
        await mono.waitForLoadState('load', { timeout: 20000 });
      }
    } catch {
      log('  [3/7b] Sin selector de representacion, continuando...');
    }

    log('  [4/7] Abriendo CCMA...');
    await mono.waitForSelector('button#bBtn1', { state: 'visible', timeout: 30000 });
    await sleep(1000);
    const [ccmaPage] = await Promise.all([
      mono.context().waitForEvent('page', { timeout: 30000 }),
      mono.evaluate(`__doPostBack('ctl00$ContentPlaceHolder1$tEstadoCuenta$bBtn1','')`),
    ]);
    ccma = ccmaPage;
    await ccma.waitForLoadState('load', { timeout: 30000 });

    log('  [5/7] Calculando deuda...');
    await ccma.waitForSelector("input[name='CalDeud']", { timeout: 15000 });
    await sleep(1000);
    await ccma.evaluate('valida_fecha_calculo()');
    await ccma.waitForLoadState('load', { timeout: 20000 });

    // ── 6/7: Volante de Pago ──
    // En clientes "ya pagos" no aparece este boton. Si no esta en 5s,
    // marcamos como ya_pago y salimos sin error.
    log("  [6/7] Click en 'VOLANTE DE PAGO'...");
    let tieneVolante = true;
    try {
      await ccma.waitForSelector("input[value='VOLANTE DE PAGO']", { timeout: 5000 });
    } catch {
      tieneVolante = false;
    }
    if (!tieneVolante) {
      log('  [6/7] Sin "VOLANTE DE PAGO" → cliente ya esta al dia. Saltando.');
      if (!esAtrasado) info.deudas = [];
      return YA_PAGO;
    }
    await ccma.click("input[value='VOLANTE DE PAGO']");
    await ccma.waitForLoadState('load', { timeout: 20000 });

    log('  [6/7] Componente Subnacional...');
    try {
      const btnSubnacional = ccma.getByText('MONOTRIB. COMPONENTE SUBNACIONAL', { exact: false }).first();
      if (await btnSubnacional.isVisible({ timeout: 2000 }).catch(() => false)) {
        await btnSubnacional.click();
        await sleep(1500);
      } else {
        log('  [6/7] Botón COMPONENTE SUBNACIONAL no encontrado, continuando...');
      }
    } catch {}

    log(esAtrasado
      ? `  [6/7] Buscando obligaciones del periodo ATRASADO ${periodoObjetivo}...`
      : `  [6/7] Buscando obligaciones del periodo actual ${periodoActual}...`);

    let tildados = await buscarObligacionesDelPeriodo(ccma, periodoObjetivo, log);

    if (!tildados.encontroSeccion) {
      log('  [6/7] Sin obligaciones de Monotributo cargadas → cliente ya está al día. Saltando.');
      return YA_PAGO;
    }

    // Meses anteriores adeudados (se anotan en la hoja Deudas aunque el mes actual ya esté pago).
    if (!esAtrasado) info.deudas = periodosAdeudados(tildados.deudasAnteriores || [], periodoActual);

    if (!esAtrasado && tildados.deudasAnteriores && tildados.deudasAnteriores.length > 0) {
      log(`  [DEBEN] ⚠ El cliente adeuda ${tildados.deudasAnteriores.length} periodo(s) anterior(es). Guardando reporte...`);
      const dirDeben = path.join(path.dirname(CARPETA_VEPS), 'DEBEN');
      if (!fs.existsSync(dirDeben)) fs.mkdirSync(dirDeben, { recursive: true });
      const archivoDeben = path.join(dirDeben, `DEBEN_${cuitLogin}.txt`);
      const reporte = crearMensajeDeuda({
        nombre,
        cuit,
        tipo: 'Monotributo',
        lineas: tildados.deudasAnteriores,
      });
      fs.writeFileSync(archivoDeben, reporte, 'utf-8');
      tildados.deudasAnteriores.forEach(d => log(`         ! DEUDA: ${d}`));
    }

    if (tildados.count === 0) {
      log(`  [6/7] No hay obligaciones del ${periodoObjetivo} → ese mes ya está pago. Saltando.`);
      return YA_PAGO;
    }
    log(`  [6/7] ${tildados.count} obligaciones del ${periodoObjetivo} tildadas`);
    tildados.detalle.forEach(d => log(`         - ${d}`));
    await sleep(2000);

    log('  [7/7] Generando VEP...');
    await ccma.evaluate(`
      const btn = document.querySelector('input[name="GenerarVEP"]');
      btn.style.display = 'block';
      btn.dispatchEvent(new MouseEvent('click', {bubbles: true, cancelable: true}));
    `);

    // Esperar pagina de metodo de pago: puede ser la vieja (input[type=image])
    // o la nueva SPA (seti.afip.gob.ar con cards). Poll cada 500ms hasta 60s.
    log('  [7/7] Esperando pagina de metodo de pago...');
    const tIniMp = Date.now();
    let llegoMetodoPago = null;
    while (Date.now() - tIniMp < 60000) {
      try {
        const url = ccma.url();
        if (url.includes('seti.afip.gob.ar') || url.includes('veps-a-enviar')) {
          llegoMetodoPago = 'SPA (' + url + ')'; break;
        }
      } catch {}
      if (await ccma.locator("input[type='image']").first().isVisible({ timeout: 300 }).catch(() => false)) {
        llegoMetodoPago = 'vieja (inputs image)'; break;
      }
      if (await ccma.locator('text=Medios de pago').first().isVisible({ timeout: 300 }).catch(() => false)) {
        llegoMetodoPago = 'SPA (texto Medios de pago)'; break;
      }
      if (await ccma.locator('text=Seleccionar medio de pago').first().isVisible({ timeout: 300 }).catch(() => false)) {
        llegoMetodoPago = 'SPA (texto Seleccionar medio de pago)'; break;
      }
      // Tambien chequear si se abrio nueva pestana con seti.afip
      try {
        const pages = ccma.context().pages();
        for (const p of pages) {
          if (p !== ccma && p.url().includes('seti.afip.gob.ar')) {
            log('  [7/7] Detecte nueva pestana con SPA, cambio el contexto');
            ccma = p;
            llegoMetodoPago = 'SPA en nueva pestana'; break;
          }
        }
      } catch {}
      if (llegoMetodoPago) break;
      await sleep(500);
    }
    if (!llegoMetodoPago) {
      throw new Error('No se cargo la pagina de metodo de pago (60s)');
    }
    log(`  [7/7] Pagina cargada: ${llegoMetodoPago}`);
    await sleep(1000);

    // ── Seleccion del medio de pago (cascada de estrategias) ──
    const selectorMetodoPago = new SelectorMetodoPago(ccma, log, {
      carpetaDiagnostico: CARPETA_LOGS,
      etiqueta: soloDigitosCuit(cuit),
    });
    const resultadoMetodo = await selectorMetodoPago.seleccionar(metodo);
    ccma = resultadoMetodo.pagina;
    if (!resultadoMetodo.ok) {
      return METODO_NO_ENCONTRADO;
    }

    // ── Click "Ver Detalle" → popup con VEP ──
    log('  [7/7] Buscando boton "Ver Detalle"...');
    const selectoresVerDetalle = [
      'button:has-text("Ver Detalle")',
      'a:has-text("Ver Detalle")',
      'text=Ver Detalle',
      'button:has-text("Ver detalle")',
    ];
    let verDetalleSel = null;
    for (const sel of selectoresVerDetalle) {
      try {
        await ccma.waitForSelector(sel, { timeout: 5000, state: 'visible' });
        verDetalleSel = sel; break;
      } catch {}
    }
    if (!verDetalleSel) throw new Error('No se encontro el boton "Ver Detalle"');

    const rutaPdf = path.join(CARPETA_VEPS, nombrePdfVep(cuitLogin, esAtrasado ? periodoObjetivo : null));
    try {
      const [vp] = await Promise.all([
        ccma.context().waitForEvent('page', { timeout: 10000 }),
        ccma.locator(verDetalleSel).first().click(),
      ]);
      vepPage = vp;
      await vepPage.waitForLoadState('load', { timeout: 20000 });
    } catch {
      vepPage = ccma;
    }

    await sleep(2500);

    log('  [7/7] Generando PDF headless...');
    let pdfPage = null;
    try {
      const cookies = await page.context().cookies();
      await headlessContext.clearCookies();
      await headlessContext.addCookies(cookies);
      pdfPage = await headlessContext.newPage();
      await pdfPage.goto(vepPage.url(), { waitUntil: 'load', timeout: 30000 });
      await sleep(4000);
      await pdfPage.pdf({ path: rutaPdf, format: 'A4', printBackground: true });
    } finally {
      if (pdfPage) try { await pdfPage.close(); } catch {}
    }

    log(`  OK PDF: ${rutaPdf}`);
    return rutaPdf;

  } catch (e) {
    registrarError(cuit, e.message || String(e), log);
    return { tipo: 'error', mensaje: e.message || String(e) };
  } finally {
    for (const p of [vepPage, ccma, mono]) {
      if (p && p !== page) try { await p.close(); } catch {}
    }
    try { await page.goto(URL_ARCA, { timeout: 15000 }); await page.waitForLoadState('load', { timeout: 10000 }); } catch {}
  }
}

async function automatizarVeps(clientes, log = console.log, hooks = {}) {
  const resultados = { ok: [], error: [], saltados: [], yaPago: [], cambioClave: [], claveEquivocada: [], metodoNoEncontrado: [], pdfs: {}, detalle: {}, deudas: {} };

  // Archivar PDFs del periodo anterior (asi no se mezclan meses)
  archivarPDFsViejos(log);

  // Iniciar sesión de auditoría
  const sesionId = iniciarSesionDescarga();
  log(`  [Auditoría] Sesión iniciada: ${sesionId}`);

  const aProcesar = [];
  for (const c of clientes) {
    const cuit = String(c['CUIT'] || '').trim();
    if (c._saltar) {
      resultados.saltados.push(cuit);
      const razon = (c._razonesSaltar || []).join(', ') || 'sin razon';
      resultados.detalle[cuit] = { nombre: c.Nombre || cuit, motivo: `Saltado en pre-check: ${razon}` };
      log(`  SALTADO: ${c.Nombre || cuit}  (${razon})`);
      try { fs.appendFileSync(ARCHIVO_ERRORES, `[SALTADO][CUIT: ${cuit}] ${razon}\n`, 'utf-8'); } catch {}
    } else {
      aProcesar.push(c);
    }
  }

  if (aProcesar.length === 0) { log('No hay clientes procesables.'); return resultados; }
  log(`\n  -> ${aProcesar.length} a procesar (${resultados.saltados.length} saltados)\n`);

  const browser = await chromium.launch({ headless: false, args: ['--disable-popup-blocking'] });
  const context = await browser.newContext({ acceptDownloads: true, javaScriptEnabled: true });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  const headlessBrowser = await chromium.launch({ headless: false });
  const headlessContext = await headlessBrowser.newContext();

  try {
    for (const cliente of aProcesar) {
      const cuit = String(cliente['CUIT'] || '').trim();
      const nombre = String(cliente['Nombre'] || '').trim() || cuit;
      let ruta;
      const info = {};
      try {
        ruta = await procesarCliente(page, cliente, headlessContext, log, { info });
      } catch (eCliente) {
        // Cualquier excepcion no atrapada dentro de procesarCliente: registrar y seguir
        log(`  ⚠ Excepcion no atrapada en ${nombre}: ${eCliente.message}`);
        registrarError(cuit, `Excepcion no atrapada: ${eCliente.message}`, log);
        resultados.error.push(cuit);
        resultados.detalle[cuit] = { nombre, motivo: `Crash: ${eCliente.message.slice(0, 100)}` };
        await notificarResultado(hooks, { cliente, resultado: 'error' }, log);
        await sleep(2000);
        continue;
      }
      const resultado = clasificarResultado(ruta);
      if (resultado === 'yaPago') {
        resultados.yaPago.push(cuit);
        resultados.detalle[cuit] = { nombre, motivo: 'Ya al día (no tiene obligaciones del mes)' };
      } else if (resultado === 'cambioClave') {
        resultados.cambioClave.push(cuit);
        resultados.detalle[cuit] = { nombre, motivo: '⚠ AFIP pide cambiar la clave fiscal - actualizar en Excel' };
      } else if (resultado === 'claveEquivocada') {
        resultados.claveEquivocada.push(cuit);
        resultados.detalle[cuit] = { nombre, motivo: '❌ Contraseña equivocada - actualizar en Excel' };
      } else if (resultado === 'metodoNoEncontrado') {
        resultados.metodoNoEncontrado.push(cuit);
        resultados.detalle[cuit] = { nombre, motivo: 'No se encontró el botón del método de pago en la página' };
      } else if (resultado === 'ok') {
        resultados.ok.push(cuit);
        resultados.pdfs[cuit] = ruta;
        registrarDescargaExitosa(sesionId, cuit, ruta);
      } else if (ruta && ruta.tipo === 'error') {
        resultados.error.push(cuit);
        resultados.detalle[cuit] = { nombre, motivo: ruta.mensaje };
      } else {
        resultados.error.push(cuit);
        resultados.detalle[cuit] = { nombre, motivo: 'Error genérico (ver logs/errores.txt para detalle)' };
      }
      if (info.deudas && info.deudas.length) {
        resultados.deudas[cuit] = { nombre, periodos: info.deudas };
      }
      await notificarResultado(hooks, { cliente, resultado, ruta: resultado === 'ok' ? ruta : undefined, deudas: info.deudas }, log);
      await sleep(2000);
    }
  } finally {
    await headlessBrowser.close().catch(() => {});
    await browser.close().catch(() => {});
  }

  // Cerrar sesión de auditoría con resumen
  cerrarSesionDescarga(sesionId, {
    total: aProcesar.length,
    exitosos: resultados.ok.length,
    yaPago: resultados.yaPago.length,
    cambioClave: resultados.cambioClave.length,
    metodoNoEncontrado: resultados.metodoNoEncontrado.length,
    errores: resultados.error.length,
    detalle: resultados.detalle,
  });

  // Imprimir resumen categorizado al final
  imprimirResumenCategorizado(resultados, log);

  return resultados;
}

/**
 * Segunda pasada: genera un VEP por cada mes atrasado pedido.
 * pedidos: [{ cliente, periodo: 'MM/AAAA' }]. No archiva los PDFs del mes actual.
 * Devuelve { items: [{ cuit, nombre, periodo, resultado, ruta?, motivo? }] }.
 */
async function automatizarVepsAtrasados(pedidos, log = console.log, hooks = {}) {
  const items = [];
  const aProcesar = [];
  for (const p of pedidos || []) {
    const cuit = String(p.cliente['CUIT'] || '').trim();
    const nombre = String(p.cliente['Nombre'] || '').trim() || cuit;
    if (p.cliente._saltar) {
      const razon = (p.cliente._razonesSaltar || []).join(', ') || 'sin razon';
      log(`  SALTADO: ${nombre} ${p.periodo} (${razon})`);
      items.push({ cuit, nombre, periodo: p.periodo, resultado: 'saltado', motivo: `Saltado: ${razon}` });
      await notificarResultado(hooks, { cliente: p.cliente, resultado: 'saltado', periodo: p.periodo }, log);
    } else {
      aProcesar.push(p);
    }
  }
  if (aProcesar.length === 0) { log('No hay meses atrasados para generar.'); return { items }; }
  log(`\n  -> ${aProcesar.length} VEP(s) atrasado(s) a generar\n`);

  const sesionId = iniciarSesionDescarga();
  const browser = await chromium.launch({ headless: false, args: ['--disable-popup-blocking'] });
  const context = await browser.newContext({ acceptDownloads: true, javaScriptEnabled: true });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  const headlessBrowser = await chromium.launch({ headless: false });
  const headlessContext = await headlessBrowser.newContext();

  try {
    for (const { cliente, periodo } of aProcesar) {
      const cuit = String(cliente['CUIT'] || '').trim();
      const nombre = String(cliente['Nombre'] || '').trim() || cuit;
      log(`\n  📅 ${nombre} — mes atrasado ${periodo}`);
      let ruta;
      try {
        ruta = await procesarCliente(page, cliente, headlessContext, log, { periodo });
      } catch (e) {
        registrarError(cuit, `Excepcion no atrapada (${periodo}): ${e.message}`, log);
        ruta = { tipo: 'error', mensaje: e.message };
      }
      const resultado = clasificarResultado(ruta);
      const item = { cuit, nombre, periodo, resultado };
      if (resultado === 'ok') {
        item.ruta = ruta;
        registrarDescargaExitosa(sesionId, cuit, ruta);
      } else if (ruta && ruta.tipo === 'error') {
        item.motivo = ruta.mensaje;
      }
      items.push(item);
      await notificarResultado(hooks, {
        cliente, resultado, periodo, ruta: resultado === 'ok' ? ruta : undefined, mensaje: item.motivo,
      }, log);
      await sleep(2000);
    }
  } finally {
    await headlessBrowser.close().catch(() => {});
    await browser.close().catch(() => {});
  }

  const cuenta = (r) => items.filter((i) => i.resultado === r).length;
  cerrarSesionDescarga(sesionId, {
    total: aProcesar.length,
    exitosos: cuenta('ok'),
    yaPago: cuenta('yaPago'),
    cambioClave: cuenta('cambioClave'),
    metodoNoEncontrado: cuenta('metodoNoEncontrado'),
    errores: cuenta('error'),
    detalle: {},
  });
  return { items };
}

function imprimirResumenCategorizado(r, log) {
  const sep = '═'.repeat(60);
  log(`\n${sep}\n  RESUMEN POR CATEGORIA\n${sep}`);

  if (r.ok.length > 0) {
    log(`\n  ✅ EXITOSOS (${r.ok.length}):`);
    r.ok.forEach(cuit => {
      const d = r.detalle[cuit] || { nombre: cuit };
      log(`     • ${d.nombre} (${cuit})`);
    });
  }

  if (r.yaPago.length > 0) {
    log(`\n  💚 YA AL DIA - sin obligaciones del mes (${r.yaPago.length}):`);
    r.yaPago.forEach(cuit => {
      const d = r.detalle[cuit] || { nombre: cuit };
      log(`     • ${d.nombre} (${cuit})`);
    });
  }

  if (r.cambioClave.length > 0) {
    log(`\n  🔑 CAMBIO DE CLAVE REQUERIDO - actualizar en Excel (${r.cambioClave.length}):`);
    r.cambioClave.forEach(cuit => {
      const d = r.detalle[cuit] || { nombre: cuit };
      log(`     • ${d.nombre} (${cuit})  ← ENTRA A AFIP Y CAMBIA LA CLAVE`);
    });
  }

  if (r.claveEquivocada && r.claveEquivocada.length > 0) {
    log(`\n  ❌ CONTRASEÑA EQUIVOCADA - actualizar en Excel (${r.claveEquivocada.length}):`);
    r.claveEquivocada.forEach(cuit => {
      const d = r.detalle[cuit] || { nombre: cuit };
      log(`     • ${d.nombre} (${cuit})`);
    });
  }

  if (r.metodoNoEncontrado.length > 0) {
    log(`\n  ⚠ METODO DE PAGO NO ENCONTRADO - revisar manualmente (${r.metodoNoEncontrado.length}):`);
    r.metodoNoEncontrado.forEach(cuit => {
      const d = r.detalle[cuit] || { nombre: cuit };
      log(`     • ${d.nombre} (${cuit})`);
    });
  }

  if (r.saltados.length > 0) {
    log(`\n  ⛔ SALTADOS - clave roja u otros (${r.saltados.length}):`);
    r.saltados.forEach(cuit => {
      const d = r.detalle[cuit] || { nombre: cuit };
      log(`     • ${d.nombre} (${cuit})  ${d.motivo || ''}`);
    });
  }

  const conDeuda = Object.entries(r.deudas || {});
  if (conDeuda.length > 0) {
    log(`\n  📅 DEBEN MESES ANTERIORES - anotados en la hoja "Deudas" (${conDeuda.length}):`);
    conDeuda.forEach(([cuit, d]) => log(`     • ${d.nombre} (${cuit}): ${d.periodos.join(', ')}`));
  }

  if (r.error.length > 0) {
    log(`\n  ❌ ERROR GENERICO - ver logs/errores.txt (${r.error.length}):`);
    r.error.forEach(cuit => {
      const d = r.detalle[cuit] || { nombre: cuit };
      log(`     • ${d.nombre} (${cuit})${d.motivo ? ` — ${d.motivo}` : ''}`);
    });
  }

  log(`\n${sep}\n`);
}

module.exports = {
  automatizarVeps, automatizarVepsAtrasados, procesarCliente, limpiarCuit, clasificarResultado, notificarResultado,
  nombrePdfVep,
  _simbolos: { YA_PAGO, CAMBIO_CLAVE, CLAVE_EQUIVOCADA, METODO_NO_ENCONTRADO },
};
