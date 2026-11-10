// src/autonomos.js
// Automatización de descarga de VEPs para AUTÓNOMOS (CCMA - Cuenta Corriente)

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { URL_ARCA, CARPETA_AUTONOMOS, ARCHIVO_ERRORES } = require('./config');
const { normalizarMetodoPago } = require('./excel');
const { esClaveEquivocada } = require('./arcaLogin');
const { crearMensajeDeuda } = require('./deuda');
const { notificarResultado } = require('./arca');
const { iniciarSesionDescarga, registrarDescargaExitosa, cerrarSesionDescarga } = require('./audit');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const YA_PAGO = Symbol('YA_PAGO');
const CAMBIO_CLAVE = Symbol('CAMBIO_CLAVE');
const CLAVE_EQUIVOCADA = Symbol('CLAVE_EQUIVOCADA');

function registrarError(cuit, mensaje, log = console.log) {
  fs.appendFileSync(ARCHIVO_ERRORES, `[AUTONOMO][CUIT: ${cuit}] ${mensaje}\n`, 'utf-8');
  log(`  X Error ${cuit}: ${mensaje}`);
}

function limpiarCuit(cuit) {
  const cuitStr = String(cuit).split('.')[0];
  return cuitStr.replace(/-/g, '').replace(/\s/g, '').trim();
}

function archivarPDFsViejos(log = console.log) {
  if (!fs.existsSync(CARPETA_AUTONOMOS)) return;
  const archivos = fs.readdirSync(CARPETA_AUTONOMOS).filter(f => f.toLowerCase().endsWith('.pdf'));
  if (archivos.length === 0) return;
  const d = new Date();
  const stamp = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}_${String(d.getHours()).padStart(2,'0')}${String(d.getMinutes()).padStart(2,'0')}`;
  const dest = path.join(CARPETA_AUTONOMOS, `archivo_${stamp}`);
  fs.mkdirSync(dest, { recursive: true });
  let movidos = 0;
  for (const f of archivos) {
    try {
      fs.renameSync(path.join(CARPETA_AUTONOMOS, f), path.join(dest, f));
      movidos++;
    } catch (e) {
      log(`  ⚠ No pude mover ${f}: ${e.message}`);
    }
  }
  log(`\n  📦 ${movidos} PDF(s) anterior movido(s) a: ${dest}\n`);
}

async function procesarAutonomo(page, cliente, headlessContext, log = console.log) {
  const cuit = String(cliente['CUIT'] || '').trim();
  const clave = String(cliente['Clave Fiscal'] || '').trim();
  const nombre = String(cliente['Nombre'] || '').trim();
  const metodo = normalizarMetodoPago(cliente['Método de Pago'] || 'PagoMisCuentas');
  const cuitLogin = limpiarCuit(cuit);

  const sep = '-'.repeat(50);
  log(`\n${sep}\n  Autónomo: ${nombre} | CUIT: ${cuit}\n${sep}`);

  let ccmaPage = null, vepPage = null;

  try {
    log('  [1/6] Login en ARCA...');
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
        log(`  [1/6] ⚠ AFIP pide cambio de clave.`);
        return CAMBIO_CLAVE;
      }
      if (esClaveEquivocada(errorMsg)) {
        log(`  [1/6] ❌ Contraseña equivocada.`);
        return CLAVE_EQUIVOCADA;
      }
      throw new Error(`Login fallido. URL: ${url}. ${errorMsg}`.trim());
    }
    log(`  [1/6] Login exitoso. URL: ${page.url()}`);

    log('  [2/6] Abriendo "Cuenta Corriente de Contribuyentes"...');
    await page.waitForSelector('text=Cuenta Corriente', { timeout: 20000, state: 'visible' });
    const [ccmaTab] = await Promise.all([
      page.context().waitForEvent('page', { timeout: 30000 }),
      page.click('text=Cuenta Corriente'),
    ]);
    ccmaPage = ccmaTab;
    await ccmaPage.waitForLoadState('load', { timeout: 30000 });

    log('  [3/6] Verificando selector de CUIT...');
    // Puede que aparezca un selector de CUIT, si es así, selecciona el correcto
    try {
      const selectCuit = ccmaPage.locator('select, [role="combobox"]').first();
      const isVisible = await selectCuit.isVisible({ timeout: 5000 }).catch(() => false);
      if (isVisible) {
        log('  [3/6] Selector de CUIT encontrado, seleccionando...');
        await selectCuit.selectOption(cuitLogin);
        await sleep(2000);
        await ccmaPage.waitForLoadState('load', { timeout: 20000 });
      } else {
        // Chequeo de representacion por botones / links
        const btnRepresentar = ccmaPage.locator(`text=${cuitLogin}, input[value="${cuitLogin}"]`).first();
        if (await btnRepresentar.isVisible({ timeout: 2000 }).catch(() => false)) {
          log(`  [3/6] Selector de representacion encontrado para ${cuitLogin}, seleccionando...`);
          await btnRepresentar.click();
          await sleep(2000);
          await ccmaPage.waitForLoadState('load', { timeout: 20000 });
        }
      }
    } catch {
      log('  [3/6] Sin selector de CUIT, continuando...');
    }

    log('  [4/6] Cálculo de deuda...');
    await ccmaPage.waitForSelector("input[name='CalDeud']", { timeout: 15000 });
    await sleep(1000);
    await ccmaPage.evaluate('valida_fecha_calculo()').catch(() => {});
    await ccmaPage.waitForLoadState('load', { timeout: 20000 }).catch(() => {});

    log('  [5/6] Buscando "Volante de Pago"...');
    let tieneVolante = true;
    try {
      await ccmaPage.waitForSelector("input[value='VOLANTE DE PAGO']", { timeout: 5000 });
    } catch {
      tieneVolante = false;
    }
    if (!tieneVolante) {
      log('  [5/6] Sin "VOLANTE DE PAGO" → sin deuda. Saltando.');
      return YA_PAGO;
    }
    await ccmaPage.click("input[value='VOLANTE DE PAGO']");
    await ccmaPage.waitForLoadState('load', { timeout: 20000 });

    log('  [6/6] Buscando sección AUTONOMO - OBLIGACIONES...');
    // Buscar la tabla de autónomos
    try {
      await ccmaPage.waitForSelector('text=AUTONOMO.*OBLIGACIONES', { timeout: 10000 });
    } catch {
      throw new Error('No se encontró sección "AUTONOMO - OBLIGACIONES". Verificar si es monotributista.');
    }

    // Seleccionar SOLO el primer checkbox de AUTONOMO - OBLIGACIONES
    const checkboxes = ccmaPage.locator('input[type="checkbox"]');
    const count = await checkboxes.count();

    if (count === 0) {
      log('  [6/6] Sin obligaciones adeudadas. Saltando.');
      return YA_PAGO;
    }

    if (count > 1) {
      log(`  [DEBEN] ⚠ El cliente adeuda ${count - 1} periodo(s) anterior(es). Guardando reporte...`);
      const deudasAnteriores = await ccmaPage.evaluate(() => {
        const cbs = document.querySelectorAll('input[type="checkbox"]');
        const deudas = [];
        let bloqueObligaciones = false;
        for (let i = 1; i < cbs.length; i++) {
          const tr = cbs[i].closest('tr');
          if (tr) {
            const textoFila = (tr.textContent || '').replace(/\s+/g, ' ').trim().toUpperCase();
            if (textoFila.includes('AUTONOMO - OBLIGACIONES')) {
              bloqueObligaciones = true;
              continue;
            }
            if (
              bloqueObligaciones &&
              (textoFila.includes('AUTONOMO - INTERESES') ||
                textoFila.includes('AUTONOMO - ACCESORIOS'))
            ) {
              bloqueObligaciones = false;
              continue;
            }
            if (!bloqueObligaciones) continue;

            const cells = tr.querySelectorAll('td');
            if (cells.length > 0) {
              deudas.push(Array.from(cells).map(cell => cell.textContent || '').join(' | '));
            }
          }
        }
        return deudas;
      });
      const dirDeben = path.join(path.dirname(CARPETA_AUTONOMOS), 'DEBEN');
      if (!fs.existsSync(dirDeben)) fs.mkdirSync(dirDeben, { recursive: true });
      const archivoDeben = path.join(dirDeben, `DEBEN_${cuitLogin}.txt`);
      const reporte = crearMensajeDeuda({
        nombre,
        cuit,
        tipo: 'Autónomos',
        lineas: deudasAnteriores,
      });
      fs.writeFileSync(archivoDeben, reporte, 'utf-8');
      deudasAnteriores.forEach(d => log(`         ! DEUDA: ${d}`));
    }

    log(`  [6/6] ${count} checkbox(es) encontrado(s), seleccionando SOLO el primero...`);
    const primerCheckbox = checkboxes.first();
    const isChecked = await primerCheckbox.isChecked().catch(() => false);
    if (!isChecked) {
      await primerCheckbox.check();
      await sleep(1000);
    }

    log('  [6/6] Generando VEP/QR...');
    const btnGenerar = ccmaPage.locator('input[value*="GENERAR VEP"], button:has-text("GENERAR")').first();
    if (await btnGenerar.isVisible({ timeout: 5000 }).catch(() => false)) {
      await btnGenerar.click();
      await sleep(1000);
    } else {
      await ccmaPage.evaluate(() => {
        const btn = document.querySelector('input[name="GenerarVEP"]') ||
                   document.querySelector('input[value*="GENERAR"]');
        if (btn) btn.click();
      });
      await sleep(1000);
    }

    // Seleccionar método de pago (igual que monotributistas)
    const metodosId = { 'QR':'0','Pagar':'1001','PagoMisCuentas':'1002','Interbanking':'1003','XN Group':'1005' };
    const idBoton = metodosId[metodo] || '1002';
    log(`  [6/6] Método: ${metodo} (id=${idBoton})`);
    ccmaPage.on('dialog', d => d.accept().catch(() => {}));
    await ccmaPage.evaluate((id) => document.querySelector(`input[id="${id}"]`).scrollIntoView(), idBoton).catch(() => {});
    await sleep(1000);
    await ccmaPage.evaluate((id) => document.querySelector(`input[id="${id}"]`).click(), idBoton).catch(() => {});

    log('  [6/6] Esperando modal de medio de pago...');
    let modalConfirmado = false;
    const tIni = Date.now();
    while (Date.now() - tIni < 15000) {
      const btn = ccmaPage.getByRole('button', { name: /^aceptar$/i }).first();
      if (await btn.isVisible().catch(() => false)) {
        await sleep(400);
        await btn.click().catch(() => {});
        modalConfirmado = true;
        log('  [6/6] Modal confirmado (Aceptar)');
        break;
      }
      await sleep(500);
    }
    if (!modalConfirmado) log('  [6/6] No aparecio modal (continuo igual)');

    await ccmaPage.waitForLoadState('load', { timeout: 30000 }).catch(() => {});
    await sleep(1000);

    log('  [6/6] Buscando "Ver Detalle"...');
    const selectoresVerDetalle = [
      'button:has-text("Ver Detalle")',
      'a:has-text("Ver Detalle")',
      'text=Ver Detalle',
      'button:has-text("Ver detalle")',
    ];
    let verDetalleSel = null;
    for (const sel of selectoresVerDetalle) {
      try {
        await ccmaPage.waitForSelector(sel, { timeout: 5000, state: 'visible' });
        verDetalleSel = sel;
        break;
      } catch {}
    }
    if (!verDetalleSel) throw new Error('No se encontro boton "Ver Detalle"');

    const rutaPdf = path.join(CARPETA_AUTONOMOS, `AUTONOMO_${cuitLogin}.pdf`);
    try {
      const [vp] = await Promise.all([
        ccmaPage.context().waitForEvent('page', { timeout: 10000 }),
        ccmaPage.locator(verDetalleSel).first().click(),
      ]);
      vepPage = vp;
      await vepPage.waitForLoadState('load', { timeout: 20000 });
    } catch {
      vepPage = ccmaPage;
    }

    await sleep(2500);

    log('  [6/6] Generando PDF...');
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
    return null;
  } finally {
    for (const p of [vepPage, ccmaPage]) {
      if (p && p !== page) try { await p.close(); } catch {}
    }
    try { await page.goto(URL_ARCA, { timeout: 15000 }); await page.waitForLoadState('load', { timeout: 10000 }); } catch {}
  }
}

// Clasifica el valor devuelto por procesarAutonomo en una etiqueta de resultado.
function clasificarResultado(ruta) {
  if (ruta === YA_PAGO) return 'yaPago';
  if (ruta === CAMBIO_CLAVE) return 'cambioClave';
  if (ruta === CLAVE_EQUIVOCADA) return 'claveEquivocada';
  if (ruta && ruta.tipo === 'error') return 'error';
  if (ruta && typeof ruta === 'string') return 'ok';
  return 'error';
}

async function automatizarAutonomos(clientes, log = console.log, hooks = {}) {
  const resultados = { ok: [], error: [], saltados: [], yaPago: [], cambioClave: [], claveEquivocada: [], pdfs: {}, detalle: {} };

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
      try { fs.appendFileSync(ARCHIVO_ERRORES, `[SALTADO-AUTONOMO][CUIT: ${cuit}] ${razon}\n`, 'utf-8'); } catch {}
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
      try {
        ruta = await procesarAutonomo(page, cliente, headlessContext, log);
      } catch (eCliente) {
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
        resultados.detalle[cuit] = { nombre, motivo: 'Ya al día (no tiene obligaciones)' };
      } else if (resultado === 'cambioClave') {
        resultados.cambioClave.push(cuit);
        resultados.detalle[cuit] = { nombre, motivo: '⚠ AFIP pide cambiar la clave fiscal - actualizar en Excel' };
      } else if (resultado === 'claveEquivocada') {
        resultados.claveEquivocada.push(cuit);
        resultados.detalle[cuit] = { nombre, motivo: '❌ Contraseña equivocada - actualizar en Excel' };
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
      await notificarResultado(hooks, { cliente, resultado, ruta: resultado === 'ok' ? ruta : undefined }, log);
      await sleep(2000);
    }
  } finally {
    await headlessBrowser.close().catch(() => {});
    await browser.close().catch(() => {});
  }

  cerrarSesionDescarga(sesionId, {
    total: aProcesar.length,
    exitosos: resultados.ok.length,
    yaPago: resultados.yaPago.length,
    cambioClave: resultados.cambioClave.length,
    claveEquivocada: resultados.claveEquivocada.length,
    errores: resultados.error.length,
    detalle: resultados.detalle,
  });

  imprimirResumenCategorizado(resultados, log);

  return resultados;
}

function imprimirResumenCategorizado(r, log) {
  const sep = '═'.repeat(60);
  log(`\n${sep}\n  RESUMEN POR CATEGORIA (AUTÓNOMOS)\n${sep}`);

  if (r.ok.length > 0) {
    log(`\n  ✅ EXITOSOS (${r.ok.length}):`);
    r.ok.forEach(cuit => {
      const d = r.detalle[cuit] || { nombre: cuit };
      log(`     • ${d.nombre} (${cuit})`);
    });
  }

  if (r.yaPago.length > 0) {
    log(`\n  💚 YA AL DIA (${r.yaPago.length}):`);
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

  if (r.saltados.length > 0) {
    log(`\n  ⛔ SALTADOS - clave roja u otros (${r.saltados.length}):`);
    r.saltados.forEach(cuit => {
      const d = r.detalle[cuit] || { nombre: cuit };
      log(`     • ${d.nombre} (${cuit})  ${d.motivo || ''}`);
    });
  }

  if (r.error.length > 0) {
    log(`\n  ❌ ERROR GENERICO - ver logs/errores.txt (${r.error.length}):`);
    r.error.forEach(cuit => {
      const d = r.detalle[cuit] || { nombre: cuit };
      log(`     • ${d.nombre} (${cuit})`);
    });
  }

  log(`\n${sep}\n`);
}

module.exports = {
  automatizarAutonomos, procesarAutonomo, limpiarCuit, clasificarResultado,
  _simbolos: { YA_PAGO, CAMBIO_CLAVE, CLAVE_EQUIVOCADA },
};
