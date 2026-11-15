// src/arcaMetodoPago.js
// Seleccion del medio de pago en la pagina de VEP de ARCA/AFIP.
// El sitio cambia de forma (SPA en pestana nueva, formulario clasico, etc.)
// por lo que se prueban varias estrategias en cascada hasta que una funcione.

const fs = require('fs');
const path = require('path');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// Tope de espera para que ARCA termine de dibujar los medios de pago.
const ESPERA_MEDIOS_MS = 15000;

const METODOS_ID = { 'QR': '0', 'Pagar': '1001', 'PagoMisCuentas': '1002', 'Interbanking': '1003', 'XN Group': '1005' };
const METODO_INDEX = { 'QR': 0, 'Pagar': 1, 'PagoMisCuentas': 2, 'Interbanking': 3, 'XN Group': 4 };
const TEXTOS_PLAYWRIGHT = {
  'PagoMisCuentas': ['PagoMisCuentas', 'Banelco', 'MisCuentas'],
  'QR': ['Pago con QR', 'QR'],
  'Pagar': ['pagar', 'Pagar'],
  'Interbanking': ['Interbanking', 'inter banking'],
  'XN Group': ['XN group', 'XN Group', 'xngroup'],
};
const ALIAS_METODO = {
  'QR': ['qr', 'pagoqr', 'pago con qr'],
  'Pagar': ['pagar', 'pagar.com'],
  'PagoMisCuentas': ['pagomiscuentas', 'pmc', 'banelco', 'mis cuentas', 'miscuentas'],
  'Interbanking': ['interbanking', 'inter banking', 'inter'],
  'XN Group': ['xn group', 'xn-group', 'xngroup', 'xn'],
};

function esPaginaDePagos(pagina) {
  const url = pagina.url();
  return url.includes('seti.afip.gob.ar') || url.includes('veps-a-enviar');
}

// Encapsula la pagina "actual" de la gestion de pago, que puede cambiar
// (el sitio a veces abre la SPA en una pestana nueva) y las estrategias
// de click en cascada usadas para seleccionar el medio de pago.
class SelectorMetodoPago {
  constructor(ccmaInicial, log = console.log, opciones = {}) {
    this.pagina = ccmaInicial;
    this.log = log;
    this.dialogAceptado = false;
    // Carpeta donde guardar captura + HTML cuando falla la seleccion automatica.
    this.carpetaDiagnostico = opciones.carpetaDiagnostico || null;
    this.etiqueta = opciones.etiqueta || 'cliente';
  }

  // Espera (con tope) a que la pagina muestre el medio de pago buscado o,
  // en el formulario clasico, los input[type=image]. Reemplaza el sleep fijo:
  // si ARCA tarda en dibujar las tarjetas, las estrategias no corren a ciegas.
  async esperarMediosDePago(textos, timeoutMs = ESPERA_MEDIOS_MS) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      for (const marco of await this.contextosPago()) {
        try {
          if (await marco.locator('input[type="image"]').first()
            .isVisible({ timeout: 100 }).catch(() => false)) return Date.now() - t0;
          for (const t of textos) {
            if (await marco.getByText(t, { exact: false }).first()
              .isVisible({ timeout: 100 }).catch(() => false)) return Date.now() - t0;
          }
        } catch {}
      }
      await sleep(300);
    }
    return null;
  }

  // Guarda captura y HTML (de cada frame) de la pagina de pagos para poder
  // diagnosticar por que fallo la seleccion automatica. Nunca corta la corrida.
  async guardarDiagnostico() {
    if (!this.carpetaDiagnostico) return;
    try {
      fs.mkdirSync(this.carpetaDiagnostico, { recursive: true });
      const sello = new Date().toISOString().replace(/[:.]/g, '-');
      const base = path.join(this.carpetaDiagnostico, `metodo_pago_${this.etiqueta}_${sello}`);
      await this.pagina.screenshot({ path: `${base}.png`, fullPage: true }).catch(() => {});
      const partes = [];
      for (const marco of this.pagina.frames()) {
        const html = await marco.content().catch(() => '');
        partes.push(`<!-- FRAME: ${marco.url()} -->\n${html}`);
      }
      fs.writeFileSync(`${base}.html`, partes.join('\n\n'), 'utf8');
      this.log(`  [7/7] 📸 Diagnóstico guardado: ${base}.png / .html`);
    } catch (e) {
      this.log(`  [7/7] No se pudo guardar el diagnóstico: ${e.message}`);
    }
  }

  async contextosPago() {
    await this.actualizarPaginaDePagos();
    const contextos = [];
    const paginas = [...new Set([
      this.pagina,
      ...this.pagina.context().pages().filter(esPaginaDePagos),
    ])];
    for (const pagina of paginas) {
      for (const marco of pagina.frames()) {
        if (!contextos.includes(marco)) contextos.push(marco);
      }
    }
    return contextos;
  }

  async actualizarPaginaDePagos() {
    try {
      const paginas = this.pagina.context().pages().filter(esPaginaDePagos);
      let pagina = null;
      for (const candidata of paginas) {
        if (await candidata.getByText('Medios de pago', { exact: false }).first()
          .isVisible({ timeout: 200 }).catch(() => false)) {
          pagina = candidata;
          break;
        }
      }
      // No cambiar a una pestaña antigua solo por pertenecer a seti.afip:
      // ARCA puede dejar varias pestañas abiertas durante la misma corrida.
      if (pagina && pagina !== this.pagina) {
        this.pagina = pagina;
        await this.pagina.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {});
        this.log(`  [7/7] Contexto de pagos activo: ${this.pagina.url()}`);
      }
    } catch {}
  }

  async detectarErrorARCA() {
    await this.actualizarPaginaDePagos();
    const url = this.pagina.url();
    const texto = await this.pagina.locator('body').innerText({ timeout: 500 }).catch(() => '');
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

  async clickFunciono() {
    const t0 = Date.now();
    while (Date.now() - t0 < 8000) {
      await this.actualizarPaginaDePagos();
      try {
        for (const marco of await this.contextosPago()) {
          const btn = marco.getByRole('button', { name: /^aceptar$/i }).first();
          if (await btn.isVisible({ timeout: 300 }).catch(() => false)) return true;
          const aceptarInput = marco.locator("input[type='submit'][value*='ACEPTAR' i], input[type='button'][value*='ACEPTAR' i]").first();
          if (await aceptarInput.isVisible({ timeout: 200 }).catch(() => false)) return true;
        }
      } catch {}
      const url = this.pagina.url();
      if (url.includes('seti.afip') && !url.includes('veps-a-enviar')) return true;
      for (const marco of await this.contextosPago()) {
        if (await marco.getByText('Ver Detalle', { exact: false }).first()
          .isVisible({ timeout: 200 }).catch(() => false)) return true;
      }
      await sleep(300);
    }
    return false;
  }

  async aceptarModalMedioPago() {
    await this.actualizarPaginaDePagos();
    const paginas = this.pagina.context().pages().filter(esPaginaDePagos);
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

  // Formulario clasico de ARCA: los medios aparecen como input[type=image].
  async _estrategiaFormularioClasico(idBoton, aliases, metodo) {
    this.log('  [7/7] Estrategia 0: formulario clásico de ARCA...');
    const contextos = await this.contextosPago();
    for (const marco of contextos) {
      const resultado = await marco.evaluate(({ id, aliases }) => {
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
      if (resultado.ok) {
        this.log(`     Medio clásico detectado (${resultado.descripcion})`);
        if (await this.clickFunciono()) return { ok: true, via: 'input[type=image]' };
      }
    }
    this.log(`     No se encontró medio clásico para ${metodo}`);
    return { ok: false };
  }

  // Playwright getByText (mas confiable para React).
  async _estrategiaPlaywrightTexto(textosPW) {
    this.log('  [7/7] Estrategia 1: Playwright getByText...');
    for (const marco of await this.contextosPago()) {
      for (const t of textosPW) {
        try {
          const candidatos = [
            marco.locator(`button:has-text("${t}")`).first(),
            marco.locator(`[role="button"]:has-text("${t}")`).first(),
            marco.locator(`div:has-text("${t}")`).filter({ has: marco.locator('img') }).first(),
            marco.getByText(t, { exact: false }).first(),
          ];
          for (const el of candidatos) {
            if (await el.isVisible({ timeout: 1500 }).catch(() => false)) {
              await el.click({ timeout: 3000, force: true });
              if (await this.clickFunciono()) {
                return { ok: true, via: `Playwright text="${t}"` };
              }
              this.log(`     Click se hizo pero modal no aparecio, sigo`);
            } else {
              continue;
            }
          }
        } catch (e) { /* siguiente texto */ }
      }
    }
    return { ok: false };
  }

  // Click por POSICION usando Playwright.
  async _estrategiaPorPosicion(idxBoton) {
    this.log(`  [7/7] Estrategia 2: click por posicion ${idxBoton}...`);
    try {
      const posicion = await this.pagina.evaluate(({ idx }) => {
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
        this.log(`     Posicion: (${Math.round(posicion.x)}, ${Math.round(posicion.y)}) de ${posicion.total} cards`);
        await this.pagina.mouse.click(posicion.x, posicion.y);
        if (await this.clickFunciono()) {
          return { ok: true, via: `mouse posicion (${posicion.total} cards)` };
        } else {
          this.log(`     Click por posicion no abrio modal`);
        }
      } else if (posicion && posicion.error) {
        this.log(`     Posicion fallo: ${posicion.error}`);
      }
    } catch (e) { this.log(`     Posicion fallo: ${e.message}`); }
    return { ok: false };
  }

  // JS evaluate con scan agresivo.
  async _estrategiaJsScan(idBoton, aliases) {
    this.log('  [7/7] Estrategia 3: JS scan agresivo...');
    for (const marco of await this.contextosPago()) {
      const r = await marco.evaluate(({ id, aliases }) => {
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
        if (await this.clickFunciono()) {
          return { ok: true, via: `JS: ${r.via}` };
        }
        this.log(`     JS click se hizo pero modal no aparecio`);
      }
    }
    return { ok: false };
  }

  async _estrategiaReintento(idBoton, aliases) {
    this.log('  [7/7] Reintento controlado del método de pago...');
    for (let intento = 1; intento <= 3; intento++) {
      let reintento = false;
      for (const marco of await this.contextosPago()) {
        reintento = await marco.evaluate(({ id, aliases }) => {
        const normalizar = (valor) => String(valor || '')
          .normalize('NFD')
          .replace(/[̀-ͯ]/g, '')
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
        if (reintento) break;
      }
      if (reintento) {
        this.log(`     Reintento ${intento}/3 ejecutado`);
        if (await this.clickFunciono()) return { ok: true, via: `reintento ${intento}` };
      } else {
        await sleep(800);
      }
    }
    return { ok: false };
  }

  // Modo manual: 30 segundos para que el usuario clickee a mano.
  async _estrategiaManual(metodo) {
    this.log(`  [7/7] ⏸ Las 3 estrategias fallaron. Tenes 30s para clickear ${metodo} a mano...`);
    const tManual = Date.now();
    while (Date.now() - tManual < 30000) {
      try {
        const btn = this.pagina.getByRole('button', { name: /^aceptar$/i }).first();
        if (await btn.isVisible({ timeout: 500 }).catch(() => false)) {
          this.log(`  [7/7] ✓ Detecte que clickeaste, continuo`);
          return { ok: true, via: 'usuario clickeo manualmente' };
        }
      } catch {}
      const url = this.pagina.url();
      if (url.includes('seti.afip') && !url.includes('veps-a-enviar')) {
        this.log(`  [7/7] ✓ URL cambio, continuo`);
        return { ok: true, via: 'usuario clickeo (URL cambio)' };
      }
      await sleep(1000);
    }
    return { ok: false };
  }

  async _dumpCardsVisibles() {
    const dump = await this.pagina.evaluate(() => {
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
    dump.forEach(d => this.log(`         ${JSON.stringify(d)}`));
  }

  // Corre las estrategias en cascada, cada una con verificacion, hasta
  // que una funcione o se agoten. Devuelve { ok, pagina } donde `pagina`
  // es la referencia actualizada (puede haber cambiado de pestana).
  async seleccionar(metodo) {
    const idBoton = METODOS_ID[metodo] || '1002';
    const idxBoton = METODO_INDEX[metodo] ?? 2;
    this.log(`  [7/7] Metodo: ${metodo} (id=${idBoton}, posicion=${idxBoton})`);
    this.pagina.on('dialog', d => {
      this.dialogAceptado = true;
      d.accept().catch(() => {});
    });

    const textosPW = TEXTOS_PLAYWRIGHT[metodo] || [metodo];
    const aliases = (ALIAS_METODO[metodo] || [metodo.toLowerCase()]).map(s => s.toLowerCase());

    // Esperar a que los metodos esten dibujados (en vez de un sleep fijo).
    const demora = await this.esperarMediosDePago(textosPW);
    if (demora === null) {
      this.log(`  [7/7] ⚠ Los medios de pago no aparecieron en ${ESPERA_MEDIOS_MS / 1000}s, intento igual...`);
    } else {
      this.log(`  [7/7] Medios de pago visibles (${(demora / 1000).toFixed(1)}s)`);
    }

    const estrategias = [
      () => this._estrategiaFormularioClasico(idBoton, aliases, metodo),
      () => this._estrategiaPlaywrightTexto(textosPW),
      () => this._estrategiaPorPosicion(idxBoton),
      () => this._estrategiaJsScan(idBoton, aliases),
      () => this._estrategiaReintento(idBoton, aliases),
      async () => { await this.guardarDiagnostico(); return { ok: false }; },
      () => this._estrategiaManual(metodo),
    ];

    let clickeado = { ok: false, via: 'nada' };
    for (const estrategia of estrategias) {
      clickeado = await estrategia();
      if (clickeado.ok) break;
    }

    const errorMetodo = await this.detectarErrorARCA();
    if (errorMetodo) throw new Error(`Error de ARCA al seleccionar el medio de pago: ${errorMetodo}`);

    if (clickeado.ok) {
      this.log(`  [7/7] Metodo clickeado via: ${clickeado.via}`);
    } else {
      if (this.dialogAceptado) {
        this.log('  [7/7] Medio confirmado por diálogo nativo de ARCA');
        await sleep(1500);
        return { ok: true, pagina: this.pagina };
      }
      this.log(`  [7/7] ⚠ No se pudo clickear el metodo. Dump de cards visibles:`);
      await this._dumpCardsVisibles();
      return { ok: false, pagina: this.pagina };
    }

    // Aceptar modal "Medio de pago" / banco
    this.log('  [7/7] Esperando modal de medio de pago...');
    let modalConfirmado = false;
    const tIni = Date.now();
    while (Date.now() - tIni < 30000) {
      const errorModal = await this.detectarErrorARCA();
      if (errorModal) throw new Error(`Error de ARCA después de seleccionar el medio de pago: ${errorModal}`);
      if (await this.aceptarModalMedioPago()) {
        await sleep(400);
        modalConfirmado = true;
        this.log('  [7/7] Modal confirmado (Aceptar)');
        break;
      }
      await sleep(500);
    }
    if (!modalConfirmado) this.log('  [7/7] No aparecio modal (continuo igual)');

    await this.pagina.waitForLoadState('load', { timeout: 30000 }).catch(() => {});
    await sleep(2500);
    const errorPostModal = await this.detectarErrorARCA();
    if (errorPostModal) throw new Error(`Error de ARCA después de confirmar el medio de pago: ${errorPostModal}`);

    return { ok: true, pagina: this.pagina };
  }

}

module.exports = { SelectorMetodoPago };
