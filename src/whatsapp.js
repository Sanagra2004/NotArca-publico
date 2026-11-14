// src/whatsapp.js
// Envio automatizado de los VEPs por WhatsApp Web.

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { DATA_DIR, CARPETA_VEPS, CARPETA_AUTONOMOS, CARPETA_LOGS, WHATSAPP_URL, WHATSAPP_SESSION, WHATSAPP_MENSAJE, ARCHIVO_ERRORES } = require('./config');
const { limpiarCuit, nombrePdfVep } = require('./arca');
const { registrarEnvioExitoso } = require('./audit');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const MESES = ['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'];
function obtenerMesActual() { const d = new Date(); return { mes: MESES[d.getMonth()], anio: d.getFullYear() }; }
// periodo 'MM/AAAA' (VEP atrasado): el mensaje nombra ese mes en lugar del actual.
function mesDePeriodo(periodo) {
  const [m, a] = String(periodo).split('/').map(Number);
  return { mes: MESES[m - 1], anio: a };
}
function armarMensaje(plantilla, nombre, periodo = null) {
  const { mes, anio } = periodo ? mesDePeriodo(periodo) : obtenerMesActual();
  return plantilla.replace(/\{nombre\}/g, nombre).replace(/\{mes\}/g, mes).replace(/\{anio\}/g, String(anio));
}
function registrarErrorWA(cuit, mensaje, log = console.log) {
  fs.appendFileSync(ARCHIVO_ERRORES, `[WhatsApp][CUIT: ${cuit}] ${mensaje}\n`, 'utf-8');
  log(`  X WA error ${cuit}: ${mensaje}`);
}
function normalizarTelefono(tel) {
  if (!tel) return '';
  let n = String(tel).replace(/\D/g, '');
  if (n.startsWith('54') && !n.startsWith('549')) n = '549' + n.slice(2);
  if (n.startsWith('0')) n = '549' + n.replace(/^0+/, '');
  if (n.length === 10) n = '549' + n;
  return n;
}

async function tomarScreenshot(page, cuit, etiqueta) {
  try {
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const ruta = path.join(CARPETA_LOGS, `wa_${etiqueta}_${cuit}_${ts}.png`);
    await page.screenshot({ path: ruta, fullPage: true });
    return ruta;
  } catch { return null; }
}

// Buscar el boton de enviar verde de WhatsApp (#00a884 / rgb(0,168,132))
// usando JS dentro del browser. Esto es lo mas robusto cuando los
// selectores cambian.
async function findGreenSendButton(page, log) {
  return await page.evaluate(() => {
    // RGB target de WhatsApp green
    function esVerdeWA(rgbStr) {
      if (!rgbStr) return false;
      const m = rgbStr.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
      if (!m) return false;
      const r = +m[1], g = +m[2], b = +m[3];
      // Verde WhatsApp: poco rojo, mucho verde, poco-medio azul
      return r < 60 && g > 120 && b < 160 && (g - r) > 80;
    }
    const todos = document.querySelectorAll('button, [role="button"], div[tabindex]');
    const candidatos = [];
    for (const el of todos) {
      const rect = el.getBoundingClientRect();
      if (rect.width < 20 || rect.height < 20) continue;
      if (rect.width > 200 || rect.height > 200) continue;
      // Solo elementos en la mitad derecha de la pantalla
      if (rect.right < window.innerWidth * 0.5) continue;
      const style = getComputedStyle(el);
      if (esVerdeWA(style.backgroundColor)) {
        candidatos.push({ el, rect, label: el.getAttribute('aria-label') || el.outerHTML.slice(0, 80) });
      }
      // Tambien chequear children con bg verde
      for (const child of el.children) {
        const cs = getComputedStyle(child);
        if (esVerdeWA(cs.backgroundColor)) {
          candidatos.push({ el, rect, label: el.getAttribute('aria-label') || el.outerHTML.slice(0, 80) });
          break;
        }
      }
    }
    if (candidatos.length === 0) return { ok: false, msg: 'sin candidatos verdes' };
    // Tomar el mas a la derecha-abajo (donde esta el boton de enviar)
    candidatos.sort((a, b) => (b.rect.bottom + b.rect.right) - (a.rect.bottom + a.rect.right));
    const target = candidatos[0];
    target.el.scrollIntoView({ block: 'center' });
    target.el.click();
    return { ok: true, msg: `green button clickeado: ${target.label}` };
  });
}

async function clickSendFallback(page, log) {
  const selectores = [
    '[data-testid="send"]',
    'button[aria-label="Enviar" i]', 'button[aria-label="Send" i]',
    'div[role="button"][aria-label="Enviar" i]', 'div[role="button"][aria-label="Send" i]',
    'span[data-icon="send"]', 'span[data-icon="wds-ic-send-filled"]',
    'span[data-icon="wds-ic-circle-send-filled"]', 'span[data-icon="send-filled"]',
    'button:has(span[data-icon*="send" i])',
  ];
  for (const sel of selectores) {
    try {
      const el = page.locator(sel).first();
      if (!(await el.isVisible({ timeout: 1000 }).catch(() => false))) continue;
      if (!(await el.isEnabled().catch(() => true))) continue;
      await el.scrollIntoViewIfNeeded().catch(() => {});
      await el.click({ timeout: 3000 });
      log(`     Enviar via selector: ${sel}`);
      return true;
    } catch {}
  }
  return false;
}

// ── VEPs atrasados (VEP_<cuit>_MM-AAAA.pdf) ──────────────────────────
// Cada PDF atrasado se manda una sola vez: se recuerda el archivo y su fecha de
// modificación; si se vuelve a generar (fecha nueva), se manda de nuevo.
const ARCHIVO_ATRASADOS_ENVIADOS = path.join(DATA_DIR, 'whatsapp_atrasados_enviados.json');

function leerAtrasadosEnviados(archivo = ARCHIVO_ATRASADOS_ENVIADOS) {
  try {
    const d = JSON.parse(fs.readFileSync(archivo, 'utf8'));
    return d && typeof d === 'object' && !Array.isArray(d) ? d : {};
  } catch { return {}; }
}

function marcarAtrasadoEnviado(rutaPdf, archivo = ARCHIVO_ATRASADOS_ENVIADOS) {
  try {
    const d = leerAtrasadosEnviados(archivo);
    d[path.basename(rutaPdf)] = fs.statSync(rutaPdf).mtimeMs;
    const tmp = `${archivo}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(d, null, 2));
    fs.renameSync(tmp, archivo);
  } catch { /* no frenar el envío */ }
}

/** VEPs atrasados de un CUIT que todavía no se mandaron: [{ rutaPdf, periodo }] ordenados por mes. */
function atrasadosPendientes(cuitLimpio, carpeta = CARPETA_VEPS, archivo = ARCHIVO_ATRASADOS_ENVIADOS) {
  let nombres = [];
  try { nombres = fs.readdirSync(carpeta); } catch { return []; }
  const enviados = leerAtrasadosEnviados(archivo);
  const prefijo = `VEP_${cuitLimpio}_`;
  const out = [];
  for (const n of nombres) {
    if (!n.startsWith(prefijo)) continue;
    const m = n.slice(prefijo.length).match(/^(\d{2})-(\d{4})\.pdf$/);
    if (!m) continue;
    const rutaPdf = path.join(carpeta, n);
    let mtime = null;
    try { mtime = fs.statSync(rutaPdf).mtimeMs; } catch { continue; }
    if (enviados[n] === mtime) continue;
    out.push({ rutaPdf, periodo: `${m[1]}/${m[2]}`, orden: Number(m[2]) * 12 + Number(m[1]) });
  }
  return out.sort((a, b) => a.orden - b.orden).map(({ rutaPdf, periodo }) => ({ rutaPdf, periodo }));
}

async function enviarVepACliente(page, cliente, rutaPdf, log = console.log, { periodo = null } = {}) {
  const cuit = String(cliente['CUIT'] || '').trim();
  const cuitLimpio = limpiarCuit(cuit);
  const nombre = String(cliente['Nombre'] || '').trim() || 'Cliente';
  const tel = normalizarTelefono(cliente['Teléfono']);

  const nombreEsperado = nombrePdfVep(cuitLimpio, periodo);
  const nombreActual = path.basename(rutaPdf);
  if (nombreActual !== nombreEsperado) {
    registrarErrorWA(cuit, `SEGURIDAD: "${nombreActual}" != "${nombreEsperado}". ABORTANDO.`, log);
    return false;
  }
  if (!tel) { registrarErrorWA(cuit, 'Telefono invalido', log); return false; }
  if (!fs.existsSync(rutaPdf)) { registrarErrorWA(cuit, `PDF no encontrado: ${rutaPdf}`, log); return false; }

  log(`\n  -> ${nombre}`);
  log(`     CUIT     : ${cuit}`);
  log(`     Telefono : +${tel}`);
  log(`     Archivo  : ${nombreActual}  (match OK)${periodo ? `  [ATRASADO ${periodo}]` : ''}`);

  try {
    await page.goto(`${WHATSAPP_URL}/send?phone=${tel}`, { waitUntil: 'load', timeout: 60000 });

    const selectoresChat = [
      'div[contenteditable="true"][data-tab="10"]',
      'div[contenteditable="true"][data-tab="6"]',
      'footer div[contenteditable="true"]',
      'div[role="textbox"]',
    ];
    let cajaMensaje = null;
    const inicio = Date.now();
    while (Date.now() - inicio < 60000) {
      const textoInvalido = page.locator('text=/numero de telefono.*no es valido|phone number.*invalid/i');
      if (await textoInvalido.isVisible().catch(() => false)) {
        registrarErrorWA(cuit, `Numero no registrado en WhatsApp: +${tel}`, log);
        return false;
      }
      for (const sel of selectoresChat) {
        const el = page.locator(sel).last();
        if (await el.isVisible().catch(() => false)) { cajaMensaje = el; break; }
      }
      if (cajaMensaje) break;
      await sleep(1000);
    }
    if (!cajaMensaje) throw new Error('No cargo la caja de mensaje del chat (60s).');
    await sleep(1500);

    // Retry hasta 3 veces: abrir menu "+" y clickear "Documento" rapido
    // antes de que WhatsApp Web cierre el menu solo
    const btnAdjuntar = page.locator(
      'span[data-icon="plus"], span[data-icon="attach-menu-plus"], ' +
      'button[aria-label*="djuntar" i], button[aria-label*="ttach" i], ' +
      'div[title*="djuntar" i], div[title*="ttach" i]'
    ).first();
    await btnAdjuntar.waitFor({ state: 'visible', timeout: 15000 });

    const btnDoc = page.locator(
      'li:has-text("Documento"), ' +
      'div[role="menuitem"]:has-text("Documento"), ' +
      'span:text-is("Documento"), ' +
      'span:has-text("Documento")'
    ).first();

    let adjuntado = false;
    for (let intento = 1; intento <= 3 && !adjuntado; intento++) {
      log(`     Intento ${intento}/3 - Abriendo menu adjuntar...`);
      try {
        await btnAdjuntar.click({ timeout: 5000 });
        // Esperar Documento en hasta 4 segundos (mas corto = menos chance de cierre)
        await btnDoc.waitFor({ state: 'visible', timeout: 4000 });
        log('     Menu abierto, clickeo Documento + intercept filechooser...');

        // Intercept filechooser ANTES del click
        try {
          const [fc] = await Promise.all([
            page.waitForEvent('filechooser', { timeout: 8000 }),
            btnDoc.click({ timeout: 3000 }),
          ]);
          await fc.setFiles(rutaPdf);
          adjuntado = true;
          log('     Adjuntado via filechooser');
        } catch (eFC) {
          log(`     filechooser fallo: ${eFC.message}`);
        }
      } catch (eMenu) {
        log(`     Menu cerro/fallo: ${eMenu.message}`);
        // Cerrar cualquier menu/dialog colgado antes de reintentar
        await page.keyboard.press('Escape').catch(() => {});
        await sleep(800);
      }
    }
    if (!adjuntado) {
      log('     No funciono via menu, probando setInputFiles directo...');
    }
    if (!adjuntado) {
      const inputs = page.locator('input[type="file"]');
      const n = await inputs.count();
      for (let i = 0; i < n; i++) {
        const inp = inputs.nth(i);
        const accept = (await inp.getAttribute('accept').catch(() => '')) || '';
        if (accept && /^image|video/i.test(accept) && !accept.includes('*')) continue;
        try {
          await inp.setInputFiles(rutaPdf);
          adjuntado = true;
          log(`     Adjuntado via input #${i}`);
          break;
        } catch {}
      }
    }
    if (!adjuntado) throw new Error('No se pudo adjuntar el PDF');

    log('     Esperando preview del documento (hasta 15s)...');
    let previewListo = false;
    const tPrev = Date.now();
    while (Date.now() - tPrev < 15000) {
      const cap = page.locator('div[contenteditable="true"][data-tab="10"], div[contenteditable="true"][data-tab="6"]').last();
      const sendIcon = page.locator('[data-icon*="send" i]').first();
      if (await cap.isVisible().catch(() => false) || await sendIcon.isVisible().catch(() => false)) {
        previewListo = true; break;
      }
      await sleep(500);
    }
    if (!previewListo) log('     ⚠ Preview no detectado claramente, intento continuar');
    await sleep(2000);

    // ── Caption: tipear directamente (la caja del preview tiene foco auto) ──
    // No buscamos la caja con selectores porque WhatsApp tiene 2 contenteditable
    // (la del chat principal y la del preview). El preview se abre con foco en
    // su propia caja, asi que tipeamos directo con keyboard.type
    const mensaje = armarMensaje(WHATSAPP_MENSAJE, nombre, periodo);
    log(`     Mensaje: "${mensaje}"`);
    try {
      // Pequena pausa para asegurar que el preview termine de tomar foco
      await sleep(800);
      // Tipear el mensaje directamente (el preview lo recibe en su caption box)
      await page.keyboard.type(mensaje, { delay: 15 });
      await sleep(1000);
      log('     Caption tipeado');
    } catch (e) {
      log(`     No pude tipear el caption: ${e.message}`);
    }

    // ── ENVIAR: 3 estrategias en cascada ──
    log('     [1/3] Buscando boton verde (WhatsApp send button)...');
    let enviado = false;
    const r1 = await findGreenSendButton(page, log);
    if (r1.ok) {
      log(`     ✓ ${r1.msg}`);
      enviado = true;
    } else {
      log(`     boton verde no encontrado: ${r1.msg}`);
    }

    if (!enviado) {
      log('     [2/3] Probando Enter...');
      try {
        if (captionBox) { await captionBox.focus(); await sleep(200); }
        await page.keyboard.press('Enter');
        enviado = true;
        log('     OK Enter enviado');
      } catch (e) {
        log(`     Enter fallo: ${e.message}`);
      }
    }

    if (!enviado) {
      log('     [3/3] Fallback selectores...');
      enviado = await clickSendFallback(page, log);
    }

    // Esperar y verificar
    await sleep(6000);

    // Si despues de todo el modal sigue ahi, dar al usuario 30s para clickear manualmente
    const previewSigue = await page.locator(
      'div[role="dialog"] [data-icon*="send" i], ' +
      'div[aria-label*="iew" i] [data-icon*="send" i]'
    ).first().isVisible({ timeout: 2000 }).catch(() => false);

    if (previewSigue) {
      log('     ⏸ Preview sigue abierto. Tenes 30 segundos para clickear ENVIAR a mano...');
      // Esperar a que el preview se cierre (max 30s)
      const tEsp = Date.now();
      while (Date.now() - tEsp < 30000) {
        const sigueAhi = await page.locator('div[role="dialog"], div[aria-label*="iew" i]').first().isVisible({ timeout: 1000 }).catch(() => false);
        if (!sigueAhi) { enviado = true; log('     ✓ Detecté que cerraste manualmente, continuo.'); break; }
        await sleep(1000);
      }
    }

    if (!enviado) {
      const ss = await tomarScreenshot(page, cuitLimpio, 'send_falla');
      if (ss) log(`     📸 Screenshot: ${ss}`);
      throw new Error('No se pudo enviar (boton verde, Enter, selectores y espera manual fallaron)');
    }

    log(`     OK enviado a ${nombre}`);
    // Registrar en auditoría
    registrarEnvioExitoso(cuit, rutaPdf);
    return true;
  } catch (e) {
    registrarErrorWA(cuit, e.message || String(e), log);
    return false;
  }
}

async function enviarVepsPorWhatsapp(clientes, log = console.log) {
  const resultados = { ok: [], error: [], saltados: [], sinTelefono: [], sinPdf: [], atrasados: [] };
  const aEnviar = []; // [{ cliente, envios: [{ rutaPdf, periodo }] }]

  for (const c of clientes) {
    const cuit = String(c['CUIT'] || '').trim();
    if (c._saltar) { resultados.saltados.push(cuit); log(`  SALTADO (clave): ${c.Nombre || cuit}`); continue; }
    if (c._sinTelefono || !c['Teléfono']) { resultados.sinTelefono.push(cuit); log(`  SIN TELEFONO: ${c.Nombre || cuit}`); continue; }
    const cuitLimpio = limpiarCuit(cuit);
    const envios = [];
    const rutaPdf = path.join(CARPETA_VEPS, nombrePdfVep(cuitLimpio));
    if (fs.existsSync(rutaPdf)) envios.push({ rutaPdf, periodo: null });
    envios.push(...atrasadosPendientes(cuitLimpio));
    if (envios.length === 0) {
      resultados.sinPdf.push(cuit);
      log(`  SIN PDF: ${c.Nombre || cuit}`);
      continue;
    }
    aEnviar.push({ cliente: c, envios });
  }

  if (aEnviar.length === 0) { log('No hay clientes para enviar.'); return resultados; }
  const totalAtrasados = aEnviar.reduce((n, x) => n + x.envios.filter((e) => e.periodo).length, 0);
  log(`\n  -> ${aEnviar.length} a enviar por WhatsApp${totalAtrasados ? ` (incluye ${totalAtrasados} VEP(s) atrasado(s))` : ''}\n`);

  log('Abriendo WhatsApp Web maximizado... Si es la primera vez, escanea el QR.');
  // MAXIMIZADO: viewport null + --start-maximized para usar toda la pantalla
  const context = await chromium.launchPersistentContext(WHATSAPP_SESSION, {
    headless: false,
    viewport: null,
    args: ['--start-maximized', '--disable-popup-blocking'],
  });
  let page = context.pages()[0] || await context.newPage();
  await page.goto(WHATSAPP_URL, { waitUntil: 'load', timeout: 60000 });

  log('Esperando login (hasta 2 min)...');
  try {
    await page.waitForSelector(
      'div[aria-label*="hat" i], div[aria-label*="onversaciones" i], div[id="pane-side"], header div[role="textbox"]',
      { timeout: 120000 }
    );
    log('OK WhatsApp Web listo.\n');
  } catch { log('WARN: No se detecto la pantalla principal.'); }

  for (const { cliente, envios } of aEnviar) {
    const cuit = String(cliente['CUIT'] || '').trim();
    let todoOk = true;
    for (const { rutaPdf, periodo } of envios) {
      // Recovery: si la pagina anterior quedo en mal estado, recrearla
      try {
        if (page.isClosed()) {
          log('     ⚠ Pagina cerrada, abriendo una nueva...');
          page = await context.newPage();
          await page.goto(WHATSAPP_URL, { waitUntil: 'load', timeout: 60000 });
          await sleep(3000);
        }
      } catch (eRec) {
        log(`     Recovery fallo: ${eRec.message}`);
      }

      const ok = await enviarVepACliente(page, cliente, rutaPdf, log, { periodo });
      if (ok && periodo) {
        marcarAtrasadoEnviado(rutaPdf);
        resultados.atrasados.push(`${cuit} ${periodo}`);
      }
      if (!ok) todoOk = false;
      await sleep(3000);
    }
    if (todoOk) resultados.ok.push(cuit); else resultados.error.push(cuit);
  }
  await context.close().catch(() => {});
  return resultados;
}

/**
 * Enviar VEPs de AUTÓNOMOS por WhatsApp (igual que monotributistas pero desde carpeta diferente)
 */
async function enviarVepsPorWhatsappAutonomos(clientes, log = console.log) {
  const resultados = { ok: [], error: [], saltados: [], sinTelefono: [], sinPdf: [] };
  const aEnviar = [];

  for (const c of clientes) {
    const cuit = String(c['CUIT'] || '').trim();
    if (c._saltar) { resultados.saltados.push(cuit); log(`  SALTADO (clave): ${c.Nombre || cuit}`); continue; }
    if (c._sinTelefono || !c['Teléfono']) { resultados.sinTelefono.push(cuit); log(`  SIN TELEFONO: ${c.Nombre || cuit}`); continue; }
    const cuitLimpio = limpiarCuit(cuit);
    const rutaPdf = path.join(CARPETA_AUTONOMOS, `AUTONOMO_${cuitLimpio}.pdf`);
    if (!fs.existsSync(rutaPdf)) {
      resultados.sinPdf.push(cuit);
      log(`  SIN PDF: ${c.Nombre || cuit}`);
      continue;
    }
    aEnviar.push(c);
  }

  if (aEnviar.length === 0) { log('No hay autónomos para enviar.'); return resultados; }
  log(`\n  -> ${aEnviar.length} autónomos a enviar por WhatsApp\n`);

  log('Abriendo WhatsApp Web (autónomos)...');
  const context = await chromium.launchPersistentContext(WHATSAPP_SESSION, {
    headless: false,
    viewport: null,
    args: ['--start-maximized', '--disable-popup-blocking'],
  });
  let page = context.pages()[0] || await context.newPage();
  await page.goto(WHATSAPP_URL, { waitUntil: 'load', timeout: 60000 });

  log('Esperando login (hasta 2 min)...');
  try {
    await page.waitForSelector(
      'div[aria-label*="hat" i], div[aria-label*="onversaciones" i], div[id="pane-side"], header div[role="textbox"]',
      { timeout: 120000 }
    );
    log('OK WhatsApp Web listo.\n');
  } catch { log('WARN: No se detecto la pantalla principal.'); }

  for (const cliente of aEnviar) {
    const cuit = String(cliente['CUIT'] || '').trim();
    const cuitLimpio = limpiarCuit(cuit);
    const rutaPdf = path.join(CARPETA_AUTONOMOS, `AUTONOMO_${cuitLimpio}.pdf`);

    try {
      if (page.isClosed()) {
        log('     ⚠ Pagina cerrada, abriendo una nueva...');
        page = await context.newPage();
        await page.goto(WHATSAPP_URL, { waitUntil: 'load', timeout: 60000 });
        await sleep(3000);
      }
    } catch (eRec) {
      log(`     Recovery fallo: ${eRec.message}`);
    }

    const ok = await enviarVepACliente(page, cliente, rutaPdf, log);
    if (ok) resultados.ok.push(cuit); else resultados.error.push(cuit);
    await sleep(3000);
  }
  await context.close().catch(() => {});
  return resultados;
}

module.exports = {
  enviarVepsPorWhatsapp, enviarVepsPorWhatsappAutonomos, normalizarTelefono, armarMensaje,
  atrasadosPendientes, marcarAtrasadoEnviado,
};
