// src/arcaObligaciones.js
// Lectura y tildado de obligaciones de Monotributo en la pagina CCMA.

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function leerObligacionesMonotributo(ccma, periodo) {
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
  }, periodo).catch(() => ({
    count: 0, detalle: [], deudasAnteriores: [], encontroSeccion: false,
  }));
}

async function clickPestanaNormalizada(ccma, textoObjetivo, etiqueta, log = console.log) {
  const resultado = await ccma.evaluate((objetivo) => {
    const normalizar = (texto) => String(texto || '')
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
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

// Lee las obligaciones tildables del periodo; si no aparecen en la pestana
// "Subnacional" por defecto, reintenta activando "AUTONOMOS Y MONOTRIBUTISTAS".
async function buscarObligacionesDelPeriodo(ccma, periodo, log = console.log) {
  let tildados = await leerObligacionesMonotributo(ccma, periodo);

  if (!tildados.encontroSeccion || tildados.count === 0) {
    log('  [6/7] No se encontraron obligaciones de Monotributo en Subnacional; probando Autónomos y Monotributistas...');
    for (let intento = 1; intento <= 3 && (!tildados.encontroSeccion || tildados.count === 0); intento++) {
      log(`  [6/7] Intento ${intento}/3: activar AUTÓNOMOS Y MONOTRIBUTISTAS`);
      const activada = await clickPestanaNormalizada(
        ccma,
        'AUTONOMOS Y MONOTRIBUTISTAS',
        'AUTÓNOMOS Y MONOTRIBUTISTAS',
        log,
      );
      if (!activada) {
        await sleep(700);
        continue;
      }
      tildados = await leerObligacionesMonotributo(ccma, periodo);
    }
  }

  return tildados;
}

module.exports = { leerObligacionesMonotributo, clickPestanaNormalizada, buscarObligacionesDelPeriodo };
