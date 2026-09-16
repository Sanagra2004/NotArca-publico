// src/arca.js
// Automatizacion de descarga de VEPs en el portal ARCA/AFIP.

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { URL_ARCA, CARPETA_VEPS, ARCHIVO_ERRORES } = require('./config');
const { normalizarMetodoPago } = require('./excel');
const { crearMensajeDeuda } = require('./deuda');
const { iniciarSesionDescarga, registrarDescargaExitosa, cerrarSesionDescarga } = require('./audit');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// Marcas especiales del estado del cliente
const YA_PAGO = Symbol('YA_PAGO');
const CAMBIO_CLAVE = Symbol('CAMBIO_CLAVE');
const CLAVE_EQUIVOCADA = Symbol('CLAVE_EQUIVOCADA');
const METODO_NO_ENCONTRADO = Symbol('METODO_NO_ENCONTRADO');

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

async function procesarCliente(page, cliente, headlessContext, log = console.log) {
  const cuit = String(cliente['CUIT'] || '').trim();
  const clave = String(cliente['Clave Fiscal'] || '').trim();
  const nombre = String(cliente['Nombre'] || '').trim();
  const metodo = normalizarMetodoPago(cliente['Método de Pago'] || 'PagoMisCuentas');
  const cuitLogin = limpiarCuit(cuit);

  const sep = '-'.repeat(50);
  log(`\n${sep}\n  Procesando: ${nombre} | CUIT: ${cuit}\n${sep}`);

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
      if (/clave|contraseña|incorrect/i.test(errorMsg)) {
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

    const fechaHoy = new Date();
    const periodoActual = String(fechaHoy.getMonth()+1).padStart(2,'0') + '/' + fechaHoy.getFullYear();
    log(`  [6/7] Buscando obligaciones del periodo actual ${periodoActual}...`);

    async function leerObligacionesMonotributo() {
      await ccma.waitForFunction(() => {
        const texto = (document.body.textContent || '').replace(/\s+/g, ' ').toUpperCase();
        return texto.includes('MONOTRIBUTO - OBLIGACIONES');
      }, null, { timeout: 8000 }).catch(() => {});
      return ccma.evaluate((periodo) => {
      const filas = document.querySelectorAll('tr');
      let count = 0;
      const detalle = [];
      const deudasAnteriores = [];
      let bloqueObligaciones = false;
      let encontroSeccion = false;
      for (const tr of filas) {
        const textoFila = (tr.textContent || '').replace(/\s+/g, ' ').trim().toUpperCase();
        if (textoFila.includes('MONOTRIBUTO - OBLIGACIONES')) {
          bloqueObligaciones = true;
          encontroSeccion = true;
          continue;
        }
        if (
          bloqueObligaciones &&
          (textoFila.includes('MONOTRIBUTO - INTERESES') ||
            textoFila.includes('MONOTRIBUTO - ACCESORIOS'))
        ) {
          bloqueObligaciones = false;
          continue;
        }
        if (!bloqueObligaciones) continue;

        const cells = tr.querySelectorAll('td');
        if (cells.length < 2) continue;
        const textoCeldas = Array.from(cells).map(cell => cell.textContent || '').join(' ');
        const periodoFila = textoCeldas.replace(/\s+/g, ' ').match(/\b(0?[1-9]|1[0-2])\s*\/\s*(20\d{2})\b/);
        if (!periodoFila) continue;
        const primera = `${periodoFila[1].padStart(2, '0')}/${periodoFila[2]}`;
        const cb = tr.querySelector('input[type="checkbox"]');
        if (cb) {
          if (primera === periodo) {
            if (!cb.checked) {
              cb.click();
              if (!cb.checked) {
                cb.checked = true;
                cb.dispatchEvent(new Event('change', { bubbles: true }));
              }
            }
            if (cb.checked) {
              count++;
              detalle.push(textoCeldas.replace(/\s+/g, ' ').trim());
            }
          } else {
            deudasAnteriores.push(textoCeldas.replace(/\s+/g, ' ').trim());
          }
        }
      }
      return { count, detalle, deudasAnteriores, encontroSeccion };
      }, periodoActual).catch(() => ({
        count: 0, detalle: [], deudasAnteriores: [], encontroSeccion: false,
      }));
    }

    async function clickPestanaNormalizada(textoObjetivo, etiqueta) {
      const resultado = await ccma.evaluate((objetivo) => {
        const normalizar = (texto) => String(texto || '')
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/\s+/g, ' ')
          .trim()
          .toUpperCase();
        const objetivoNormalizado = normalizar(objetivo);
        const visible = (elemento) => {
          const rect = elemento.getBoundingClientRect();
          const estilo = getComputedStyle(elemento);
          return rect.width > 0 && rect.height > 0 &&
            estilo.visibility !== 'hidden' && estilo.display !== 'none';
        };
        const candidatos = Array.from(document.querySelectorAll(
          'button, a, td, th, div, span, input[type="button"], input[type="submit"]',
        )).filter((elemento) => {
          if (!visible(elemento)) return false;
          const texto = normalizar(elemento.textContent || elemento.value || '');
          return texto === objetivoNormalizado || texto.includes(objetivoNormalizado);
        });
        candidatos.sort((a, b) => (a.textContent || '').length - (b.textContent || '').length);
        const encontrado = candidatos[0];
        if (!encontrado) return false;
        const clickable = encontrado.closest(
          'button, a, td, th, [role="button"], input[type="button"], input[type="submit"]',
        ) || encontrado;
        clickable.scrollIntoView({ block: 'center' });
        clickable.click();
        return true;
      }, textoObjetivo).catch(() => false);
      if (resultado) {
        log(`  [6/7] Pestaña ${etiqueta} activada`);
        await sleep(1800);
      }
      return resultado;
    }

    let tildados = await leerObligacionesMonotributo();

    if (!tildados.encontroSeccion || tildados.count === 0) {
      log('  [6/7] No se encontraron obligaciones de Monotributo en Subnacional; probando Autónomos y Monotributistas...');
      for (let intento = 1; intento <= 3 && (!tildados.encontroSeccion || tildados.count === 0); intento++) {
        log(`  [6/7] Intento ${intento}/3: activar AUTÓNOMOS Y MONOTRIBUTISTAS`);
        const activada = await clickPestanaNormalizada(
          'AUTONOMOS Y MONOTRIBUTISTAS',
          'AUTÓNOMOS Y MONOTRIBUTISTAS',
        );
        if (!activada) {
          await sleep(700);
          continue;
        }
        tildados = await leerObligacionesMonotributo();
      }
    }

    if (!tildados.encontroSeccion || tildados.count === 0) {
      log('  [6/7] Sin obligaciones de Monotributo cargadas → cliente ya está al día. Saltando.');
      return YA_PAGO;
    }

    if (tildados.deudasAnteriores && tildados.deudasAnteriores.length > 0) {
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
      log(`  [6/7] No hay obligaciones del ${periodoActual} → cliente ya pago el mes. Saltando.`);
      return YA_PAGO;
    }
    log(`  [6/7] ${tildados.count} obligaciones del ${periodoActual} tildadas`);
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

    // ── Click metodo de pago: 4 estrategias en cascada CON VERIFICACION ──
    // Despues de cada click, esperamos a ver si aparece el modal o navegacion.
    // Si no, probamos la siguiente.
    const metodosId = { 'QR':'0','Pagar':'1001','PagoMisCuentas':'1002','Interbanking':'1003','XN Group':'1005' };
    const metodoIndex = { 'QR':0, 'Pagar':1, 'PagoMisCuentas':2, 'Interbanking':3, 'XN Group':4 };
    const idBoton = metodosId[metodo] || '1002';
    const idxBoton = metodoIndex[metodo] ?? 2;
    log(`  [7/7] Metodo: ${metodo} (id=${idBoton}, posicion=${idxBoton})`);
    ccma.on('dialog', d => d.accept().catch(() => {}));

    const textosPlaywright = {
      'PagoMisCuentas': ['PagoMisCuentas', 'Banelco', 'MisCuentas'],
      'QR': ['Pago con QR', 'QR'],
      'Pagar': ['pagar', 'Pagar'],
      'Interbanking': ['Interbanking', 'inter banking'],
      'XN Group': ['XN group', 'XN Group', 'xngroup'],
    };
    const textosPW = textosPlaywright[metodo] || [metodo];
    const aliasMetodo = {
      'QR': ['qr', 'pagoqr', 'pago con qr'],
      'Pagar': ['pagar', 'pagar.com'],
      'PagoMisCuentas': ['pagomiscuentas', 'pmc', 'banelco', 'mis cuentas', 'miscuentas'],
      'Interbanking': ['interbanking', 'inter banking', 'inter'],
      'XN Group': ['xn group', 'xn-group', 'xngroup', 'xn'],
    };
    const aliases = (aliasMetodo[metodo] || [metodo.toLowerCase()]).map(s => s.toLowerCase());

    // Esperar a que los metodos esten cargados
    await sleep(1000);

    // Verifica si el click funciono observando si aparece "Aceptar" del modal
    function esPaginaDePagos(pagina) {
      const url = pagina.url();
      return url.includes('seti.afip.gob.ar') || url.includes('veps-a-enviar');
    }

    async function actualizarPaginaDePagos() {
      try {
        const pagina = ccma.context().pages().find(esPaginaDePagos);
        if (pagina && pagina !== ccma) {
          ccma = pagina;
          await ccma.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {});
          log(`  [7/7] Contexto de pagos activo: ${ccma.url()}`);
        }
      } catch {}
    }

    async function detectarErrorARCA() {
      await actualizarPaginaDePagos();
      const url = ccma.url();
      const texto = await ccma.locator('body').innerText({ timeout: 500 }).catch(() => '');
      if (
        /#\/error\b/i.test(url) ||
        /se ha producido un error|se produjo un error/i.test(texto)
      ) {
        const detalle = texto.match(/Detalle\s*([\s\S]*?)(?:Posibles soluciones|Fecha y hora|Versión sistema|$)/i);
        return (detalle ? detalle[1] : texto)
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 500) || 'ARCA informó un error en la gestión del VEP.';
      }
      return null;
    }

    async function clickFunciono() {
      const t0 = Date.now();
      while (Date.now() - t0 < 8000) {
        await actualizarPaginaDePagos();
        try {
          const btn = ccma.getByRole('button', { name: /^aceptar$/i }).first();
          if (await btn.isVisible({ timeout: 300 }).catch(() => false)) return true;
          const aceptarInput = ccma.locator("input[type='submit'][value*='ACEPTAR' i], input[type='button'][value*='ACEPTAR' i]").first();
          if (await aceptarInput.isVisible({ timeout: 200 }).catch(() => false)) return true;
        } catch {}
        // Tambien chequear si navegamos a otra URL (post-confirmacion)
        const url = ccma.url();
        if (url.includes('seti.afip') && !url.includes('veps-a-enviar')) return true;
        if (
          await ccma.getByText('Ver Detalle', { exact: false }).first()
            .isVisible({ timeout: 200 }).catch(() => false)
        ) return true;
        await sleep(300);
      }
      return false;
    }

    async function aceptarModalMedioPago() {
      await actualizarPaginaDePagos();
      const paginas = ccma.context().pages().filter(esPaginaDePagos);
      for (const pagina of paginas) {
        const marcos = pagina.frames();
        for (const marco of marcos) {
          const selectores = [
            'button:has-text("Aceptar")',
            'input[type="submit"][value*="ACEPTAR" i]',
            'input[type="button"][value*="ACEPTAR" i]',
            '[role="button"]:has-text("Aceptar")',
          ];
          for (const selector of selectores) {
            const boton = marco.locator(selector).first();
            if (await boton.isVisible({ timeout: 500 }).catch(() => false)) {
              await boton.scrollIntoViewIfNeeded().catch(() => {});
              await boton.click({ force: true, timeout: 5000 }).catch(() => {});
              await sleep(700);
              if (!await boton.isVisible({ timeout: 300 }).catch(() => false)) return true;
            }
          }
        }
      }
      return false;
    }

    let clickeado = { ok: false, via: 'nada' };

    // Formulario clásico de ARCA: los medios aparecen como input[type=image].
    if (!clickeado.ok) {
      log('  [7/7] Estrategia 0: formulario clásico de ARCA...');
      const resultadoClasico = await ccma.evaluate(({ id, aliases }) => {
        const texto = (el) => [
          el.getAttribute('id') || '',
          el.getAttribute('name') || '',
          el.getAttribute('alt') || '',
          el.getAttribute('title') || '',
          el.getAttribute('src') || '',
          el.parentElement ? el.parentElement.textContent || '' : '',
        ].join(' ').toLowerCase();
        const imagenes = Array.from(document.querySelectorAll('input[type="image"]'));
        const porId = imagenes.find(el => el.id === id);
        const porTexto = imagenes.find(el => {
          const t = texto(el);
          return aliases.some(alias => t.includes(alias));
        });
        const indiceMetodo = { qr: 0, pagar: 1, pagomiscuentas: 2, interbanking: 3, 'xn group': 4 };
        const porPosicion = imagenes[indiceMetodo[aliases[0]]];
        const candidata = porId || porTexto || porPosicion;
        if (!candidata) return { ok: false, total: imagenes.length };
        candidata.scrollIntoView({ block: 'center' });
        candidata.click();
        return { ok: true, total: imagenes.length, descripcion: texto(candidata).slice(0, 160) };
      }, { id: idBoton, aliases });
      if (resultadoClasico.ok) {
        log(`     Medio clásico detectado (${resultadoClasico.descripcion})`);
        if (await clickFunciono()) clickeado = { ok: true, via: 'input[type=image]' };
      } else {
        log(`     No se encontró medio clásico para ${metodo} (${resultadoClasico.total} imágenes)`);
      }
    }

    // ── ESTRATEGIA 1: Playwright getByText (mas confiable para React) ──
    if (!clickeado.ok) {
      log('  [7/7] Estrategia 1: Playwright getByText...');
      for (const t of textosPW) {
        try {
          // Buscar el elemento clickeable que contenga el texto
          // (puede ser un boton, link, o div con role)
          const candidatos = [
            ccma.locator(`button:has-text("${t}")`).first(),
            ccma.locator(`[role="button"]:has-text("${t}")`).first(),
            ccma.locator(`div:has-text("${t}")`).filter({ has: ccma.locator('img') }).first(),
            ccma.getByText(t, { exact: false }).first(),
          ];
          for (const el of candidatos) {
            if (await el.isVisible({ timeout: 1500 }).catch(() => false)) {
              await el.click({ timeout: 3000, force: true });
              if (await clickFunciono()) {
                clickeado = { ok: true, via: `Playwright text="${t}"` };
                break;
              } else {
                log(`     Click se hizo pero modal no aparecio, sigo`);
              }
            }
          }
          if (clickeado.ok) break;
        } catch (e) { /* siguiente texto */ }
      }
    }

    // ── ESTRATEGIA 2: Click por POSICION usando Playwright ──
    if (!clickeado.ok) {
      log(`  [7/7] Estrategia 2: click por posicion ${idxBoton}...`);
      try {
        const posicion = await ccma.evaluate(({ idx }) => {
          const clickables = Array.from(document.querySelectorAll('div, button, [role="button"], a, li'))
            .filter(el => {
              const r = el.getBoundingClientRect();
              if (r.width < 40 || r.width > 700) return false;
              if (r.height < 30 || r.height > 400) return false;
              if (r.top < 50 || r.top > window.innerHeight + 200) return false;
              const s = getComputedStyle(el);
              return s.cursor === 'pointer' || el.tagName === 'BUTTON' || el.getAttribute('role') === 'button';
            });
          if (clickables.length < 2) return { error: `Solo ${clickables.length} cards clickeables encontrados` };
          clickables.sort((a, b) => {
            const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
            if (Math.abs(ra.top - rb.top) > 80) return ra.top - rb.top;
            return ra.left - rb.left;
          });
          // Buscar la mejor fila horizontal
          let mejor = [], actual = [clickables[0]];
          for (let i = 1; i < clickables.length; i++) {
            if (Math.abs(clickables[i].getBoundingClientRect().top - actual[0].getBoundingClientRect().top) < 80) {
              actual.push(clickables[i]);
            } else {
              if (actual.length > mejor.length) mejor = actual;
              actual = [clickables[i]];
            }
          }
          if (actual.length > mejor.length) mejor = actual;
          if (mejor.length < 3) return { error: `Solo ${mejor.length} cards en la fila mas larga (necesito >=3)` };
          if (idx >= mejor.length) return { error: `Pidio idx=${idx} pero solo hay ${mejor.length} cards` };
          const r = mejor[idx].getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2, total: mejor.length };
        }, { idx: idxBoton });

        if (posicion && posicion.x) {
          log(`     Posicion: (${Math.round(posicion.x)}, ${Math.round(posicion.y)}) de ${posicion.total} cards`);
          await ccma.mouse.click(posicion.x, posicion.y);
          if (await clickFunciono()) {
            clickeado = { ok: true, via: `mouse posicion (${posicion.total} cards)` };
          } else {
            log(`     Click por posicion no abrio modal`);
          }
        } else if (posicion && posicion.error) {
          log(`     Posicion fallo: ${posicion.error}`);
        }
      } catch (e) { log(`     Posicion fallo: ${e.message}`); }
    }

    // ── ESTRATEGIA 3: JS evaluate con scan agresivo ──
    if (!clickeado.ok) {
      log('  [7/7] Estrategia 3: JS scan agresivo...');
      const r = await ccma.evaluate(({ id, aliases }) => {
        function clickElem(el) {
          if (!el) return false;
          try { el.scrollIntoView({ block: 'center' }); el.click(); return true; }
          catch { return false; }
        }
        function textoCompleto(el) {
          const partes = [el.textContent || ''];
          el.querySelectorAll('img').forEach(i => partes.push(i.alt || '', i.src || '', i.title || ''));
          partes.push(el.className || '', el.id || '');
          return partes.join(' ').toLowerCase();
        }
        function buscarCard(start) {
          let t = start;
          for (let i = 0; i < 8 && t; i++) {
            const s = getComputedStyle(t);
            const role = t.getAttribute && t.getAttribute('role');
            if (t.tagName === 'BUTTON' || role === 'button' || s.cursor === 'pointer') return t;
            t = t.parentElement;
          }
          return start;
        }
        const porId = document.querySelector(`input[id="${id}"]`);
        if (porId && clickElem(porId)) return { ok: true, via: `id=${id}` };

        const cands = [];
        document.querySelectorAll('button, a, [role="button"], div, li').forEach(el => {
          const txt = textoCompleto(el);
          for (const a of aliases) {
            if (txt.includes(a)) { cands.push({ el, alias: a, len: txt.length }); break; }
          }
        });
        cands.sort((a, b) => a.len - b.len);
        for (const c of cands.slice(0, 8)) {
          const card = buscarCard(c.el);
          if (clickElem(card)) return { ok: true, via: `text alias="${c.alias}"` };
        }
        return { ok: false };
      }, { id: idBoton, aliases });

      if (r.ok) {
        if (await clickFunciono()) {
          clickeado = { ok: true, via: `JS: ${r.via}` };
        } else {
          log(`     JS click se hizo pero modal no aparecio`);
        }
      }
    }

    if (!clickeado.ok) {
      log('  [7/7] Reintento controlado del método de pago...');
      for (let intento = 1; intento <= 3 && !clickeado.ok; intento++) {
        const reintento = await ccma.evaluate(({ id, aliases }) => {
          const normalizar = (valor) => String(valor || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/\s+/g, ' ')
            .toLowerCase();
          const visible = (el) => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0 && getComputedStyle(el).display !== 'none';
          };
          const texto = (el) => normalizar([
            el.id, el.name, el.alt, el.title, el.src,
            el.textContent, el.parentElement && el.parentElement.textContent,
          ].join(' '));
          const imagenes = Array.from(document.querySelectorAll('input[type="image"]'))
            .filter(visible);
          const porId = imagenes.find((el) => el.id === id);
          const porTexto = imagenes.find((el) => aliases.some((alias) => texto(el).includes(alias)));
          const botones = Array.from(document.querySelectorAll(
            'button, a, [role="button"], input[type="button"], input[type="submit"], div, li',
          )).filter(visible);
          const porBoton = botones.find((el) => aliases.some((alias) => texto(el).includes(alias)));
          const candidato = porId || porTexto || porBoton;
          if (!candidato) return false;
          candidato.scrollIntoView({ block: 'center' });
          candidato.click();
          return true;
        }, { id: idBoton, aliases }).catch(() => false);
        if (reintento) {
          log(`     Reintento ${intento}/3 ejecutado`);
          if (await clickFunciono()) clickeado = { ok: true, via: `reintento ${intento}` };
        } else {
          await sleep(800);
        }
      }
    }

        // ── ESTRATEGIA 4: Modo manual (30 segundos para que el usuario clickee) ──
    if (!clickeado.ok) {
      log(`  [7/7] ⏸ Las 3 estrategias fallaron. Tenes 30s para clickear ${metodo} a mano...`);
      const tManual = Date.now();
      while (Date.now() - tManual < 30000) {
        try {
          const btn = ccma.getByRole('button', { name: /^aceptar$/i }).first();
          if (await btn.isVisible({ timeout: 500 }).catch(() => false)) {
            clickeado = { ok: true, via: 'usuario clickeo manualmente' };
            log(`  [7/7] ✓ Detecte que clickeaste, continuo`);
            break;
          }
        } catch {}
        const url = ccma.url();
        if (url.includes('seti.afip') && !url.includes('veps-a-enviar')) {
          clickeado = { ok: true, via: 'usuario clickeo (URL cambio)' };
          log(`  [7/7] ✓ URL cambio, continuo`);
          break;
        }
        await sleep(1000);
      }
    }

    const errorMetodo = await detectarErrorARCA();
    if (errorMetodo) throw new Error(`Error de ARCA al seleccionar el medio de pago: ${errorMetodo}`);

    if (clickeado.ok) {
      log(`  [7/7] Metodo clickeado via: ${clickeado.via}`);
    } else {
      log(`  [7/7] ⚠ No se pudo clickear el metodo. Dump de cards visibles:`);
      const dump = await ccma.evaluate(() => {
        const out = [];
        document.querySelectorAll('button, [role="button"], div, a, li').forEach(el => {
          const r = el.getBoundingClientRect();
          if (r.width < 60 || r.width > 400) return;
          if (r.height < 40 || r.height > 250) return;
          if (r.top < 100 || r.top > window.innerHeight) return;
          const s = getComputedStyle(el);
          if (s.cursor !== 'pointer' && el.tagName !== 'BUTTON') return;
          out.push({
            tag: el.tagName,
            text: (el.textContent || '').trim().slice(0, 60),
            class: (el.className || '').toString().slice(0, 80),
            top: Math.round(r.top),
            left: Math.round(r.left),
          });
        });
        return out.slice(0, 20);
      });
      dump.forEach(d => log(`         ${JSON.stringify(d)}`));
      return METODO_NO_ENCONTRADO;
    }

    // ── Aceptar modal "Medio de pago" / banco ──
    log('  [7/7] Esperando modal de medio de pago...');
    let modalConfirmado = false;
    const tIni = Date.now();
    while (Date.now() - tIni < 30000) {
      const errorModal = await detectarErrorARCA();
      if (errorModal) throw new Error(`Error de ARCA después de seleccionar el medio de pago: ${errorModal}`);
      if (await aceptarModalMedioPago()) {
        await sleep(400);
        modalConfirmado = true;
        log('  [7/7] Modal confirmado (Aceptar)');
        break;
      }
      await sleep(500);
    }
    if (!modalConfirmado) log('  [7/7] No aparecio modal (continuo igual)');

    await ccma.waitForLoadState('load', { timeout: 30000 }).catch(() => {});
    await sleep(2500);
    const errorPostModal = await detectarErrorARCA();
    if (errorPostModal) throw new Error(`Error de ARCA después de confirmar el medio de pago: ${errorPostModal}`);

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

    const rutaPdf = path.join(CARPETA_VEPS, `VEP_${cuitLogin}.pdf`);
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

async function automatizarVeps(clientes, log = console.log) {
  const resultados = { ok: [], error: [], saltados: [], yaPago: [], cambioClave: [], claveEquivocada: [], metodoNoEncontrado: [], pdfs: {}, detalle: {} };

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
      try {
        ruta = await procesarCliente(page, cliente, headlessContext, log);
      } catch (eCliente) {
        // Cualquier excepcion no atrapada dentro de procesarCliente: registrar y seguir
        log(`  ⚠ Excepcion no atrapada en ${nombre}: ${eCliente.message}`);
        registrarError(cuit, `Excepcion no atrapada: ${eCliente.message}`, log);
        resultados.error.push(cuit);
        resultados.detalle[cuit] = { nombre, motivo: `Crash: ${eCliente.message.slice(0, 100)}` };
        await sleep(2000);
        continue;
      }
      if (ruta === YA_PAGO) {
        resultados.yaPago.push(cuit);
        resultados.detalle[cuit] = { nombre, motivo: 'Ya al día (no tiene obligaciones del mes)' };
      } else if (ruta === CAMBIO_CLAVE) {
        resultados.cambioClave.push(cuit);
        resultados.detalle[cuit] = { nombre, motivo: '⚠ AFIP pide cambiar la clave fiscal - actualizar en Excel' };
      } else if (ruta === CLAVE_EQUIVOCADA) {
        resultados.claveEquivocada.push(cuit);
        resultados.detalle[cuit] = { nombre, motivo: '❌ Contraseña equivocada - actualizar en Excel' };
      } else if (ruta === METODO_NO_ENCONTRADO) {
        resultados.metodoNoEncontrado.push(cuit);
        resultados.detalle[cuit] = { nombre, motivo: 'No se encontró el botón del método de pago en la página' };
      } else if (ruta && ruta.tipo === 'error') {
        resultados.error.push(cuit);
        resultados.detalle[cuit] = { nombre, motivo: ruta.mensaje };
      } else if (ruta) {
        resultados.ok.push(cuit);
        resultados.pdfs[cuit] = ruta;
        registrarDescargaExitosa(sesionId, cuit, ruta);
      } else {
        resultados.error.push(cuit);
        resultados.detalle[cuit] = { nombre, motivo: 'Error genérico (ver logs/errores.txt para detalle)' };
      }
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

  if (r.error.length > 0) {
    log(`\n  ❌ ERROR GENERICO - ver logs/errores.txt (${r.error.length}):`);
    r.error.forEach(cuit => {
      const d = r.detalle[cuit] || { nombre: cuit };
      log(`     • ${d.nombre} (${cuit})${d.motivo ? ` — ${d.motivo}` : ''}`);
    });
  }

  log(`\n${sep}\n`);
}

module.exports = { automatizarVeps, procesarCliente, limpiarCuit };
