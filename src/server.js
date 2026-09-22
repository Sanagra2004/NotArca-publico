// src/server.js
// Servidor Express local que sirve la pagina de control con botones.

const path = require('path');
const express = require('express');
const open = require('open');
const { PORT, ESTUDIO_NOMBRE, ESTUDIO_CONTACTO } = require('./config');
const { leerClientes, leerAutonomos } = require('./excel');
const { automatizarVeps } = require('./arca');
const { automatizarAutonomos } = require('./autonomos');
const { enviarVepsPorWhatsapp, enviarVepsPorWhatsappAutonomos } = require('./whatsapp');
const { generarReporteAudit, limpiarAuditAntigua, obtenerHistorialCliente, obtenerEstadisticasClientes } = require('./audit');
const { guardarResumen } = require('./resumen');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, '..', 'public')));

const sseClients = new Set();
function emit(msg) {
  const line = String(msg);
  process.stdout.write(line + '\n');
  for (const res of sseClients) {
    res.write(`data: ${JSON.stringify({ msg: line, ts: Date.now() })}\n\n`);
  }
}

function emitirResumenFinal(tipo, resultado, archivo, extras = {}) {
  const resumen = {
    tipo,
    fecha: new Date().toISOString(),
    archivo,
    ok: resultado.ok || [],
    yaPago: resultado.yaPago || [],
    cambioClave: resultado.cambioClave || [],
    claveEquivocada: resultado.claveEquivocada || [],
    metodoNoEncontrado: resultado.metodoNoEncontrado || [],
    saltados: resultado.saltados || [],
    error: resultado.error || [],
    detalle: resultado.detalle || {},
    ...extras,
  };
  for (const res of sseClients) {
    res.write(`data: ${JSON.stringify({ type: 'summary', summary: resumen, ts: Date.now() })}\n\n`);
  }
  return resumen;
}

app.get('/api/logs', (req, res) => {
  res.set({ 'Content-Type':'text/event-stream', 'Cache-Control':'no-cache', 'Connection':'keep-alive' });
  res.flushHeaders();
  sseClients.add(res);
  res.write(`data: ${JSON.stringify({ msg: 'Conectado al stream de logs.' })}\n\n`);
  req.on('close', () => sseClients.delete(res));
});

app.get('/api/config', (req, res) => {
  res.json({
    ok: true,
    estudioNombre: ESTUDIO_NOMBRE,
    contacto: ESTUDIO_CONTACTO,
  });
});

let busy = false;

app.get('/api/clientes', async (req, res) => {
  try {
    const clientes = await leerClientes();
    const safe = clientes.map(c => ({
      Nombre: c.Nombre, CUIT: c.CUIT,
      'Teléfono': c['Teléfono'], 'Método de Pago': c['Método de Pago'],
      saltar: !!c._saltar, razonSaltar: (c._razonesSaltar || []).join(', '),
      sinTelefono: !!c._sinTelefono,
    }));
    res.json({ ok: true, clientes: safe });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.get('/api/autonomos-clientes', async (req, res) => {
  try {
    const clientes = await leerAutonomos();
    const safe = clientes.map(c => ({
      Nombre: c.Nombre, CUIT: c.CUIT,
      'Teléfono': c['Teléfono'], 'Método de Pago': c['Método de Pago'],
      saltar: !!c._saltar, razonSaltar: (c._razonesSaltar || []).join(', '),
      sinTelefono: !!c._sinTelefono,
    }));
    res.json({ ok: true, clientes: safe });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

function filtrarPorCuits(clientes, cuits) {
  if (!Array.isArray(cuits) || cuits.length === 0) return clientes;
  const set = new Set(cuits.map(c => String(c).trim()));
  return clientes.filter(c => set.has(String(c.CUIT).trim()));
}

app.post('/api/veps', async (req, res) => {
  if (busy) return res.status(409).json({ ok: false, error: 'Ya hay tarea en curso.' });
  busy = true;
  const cuitsSel = Array.isArray(req.body?.cuits) ? req.body.cuits : null;
  res.json({ ok: true, msg: 'Iniciando descarga de VEPs...' });
  try {
    let clientes = await leerClientes();
    if (cuitsSel) {
      const antes = clientes.length;
      clientes = filtrarPorCuits(clientes, cuitsSel);
      emit(`Filtro: ${clientes.length} de ${antes} clientes seleccionados`);
      clientes.forEach(c => emit(`  - ${c.Nombre} (${c.CUIT})`));
    }
    emit(`Clientes a procesar: ${clientes.length}`);
    const r = await automatizarVeps(clientes, emit);
    emit(`\n=== RESUMEN VEPs ===`);
    emit(`OK Exitosos     : ${r.ok.length}`);
    emit(`Ya al dia       : ${r.yaPago.length}`);
    emit(`Cambio de clave : ${(r.cambioClave || []).length}`);
    emit(`Metodo no encontrado: ${(r.metodoNoEncontrado || []).length}`);
    emit(`Saltados        : ${r.saltados.length}`);
    emit(`Con error       : ${r.error.length}`);
    const archivoResumen = guardarResumen('Descarga de VEPs - Monotributo', r);
    emit(`Resumen guardado : ${archivoResumen}`);
    emitirResumenFinal('Descarga de VEPs - Monotributo', r, archivoResumen);
  } catch (e) { emit(`ERROR: ${e.message}`); }
  finally { busy = false; emit('-- Tarea terminada --'); }
});

app.post('/api/whatsapp', async (req, res) => {
  if (busy) return res.status(409).json({ ok: false, error: 'Ya hay tarea en curso.' });
  busy = true;
  const cuitsSel = Array.isArray(req.body?.cuits) ? req.body.cuits : null;
  res.json({ ok: true, msg: 'Iniciando envio por WhatsApp...' });
  try {
    let clientes = await leerClientes();
    if (cuitsSel) {
      const antes = clientes.length;
      clientes = filtrarPorCuits(clientes, cuitsSel);
      emit(`Filtro: ${clientes.length} de ${antes} clientes seleccionados`);
      clientes.forEach(c => emit(`  - ${c.Nombre} (${c.CUIT})`));
    } else {
      emit(`Sin filtro: TODOS los clientes (${clientes.length})`);
    }
    const r = await enviarVepsPorWhatsapp(clientes, emit);
    emit(`\n=== RESUMEN WHATSAPP ===`);
    emit(`OK Enviados : ${r.ok.length} -> ${JSON.stringify(r.ok)}`);
    emit(`Saltados    : ${r.saltados.length} -> ${JSON.stringify(r.saltados)}`);
    emit(`Sin tel     : ${r.sinTelefono.length} -> ${JSON.stringify(r.sinTelefono)}`);
    emit(`Sin PDF     : ${r.sinPdf.length} -> ${JSON.stringify(r.sinPdf)}`);
    emit(`Con error   : ${r.error.length} -> ${JSON.stringify(r.error)}`);
    const resumenWhatsapp = {
      ok: r.ok || [], error: r.error || [], saltados: r.saltados || [],
      yaPago: [], cambioClave: [], claveEquivocada: [], metodoNoEncontrado: [],
      detalle: {},
    };
    const archivoResumen = guardarResumen('Envío por WhatsApp - Monotributo', resumenWhatsapp, [
      { titulo: 'Sin teléfono', valores: r.sinTelefono || [] },
      { titulo: 'Sin PDF', valores: r.sinPdf || [] },
    ]);
    emit(`Resumen guardado : ${archivoResumen}`);
    emitirResumenFinal('Envío por WhatsApp - Monotributo', resumenWhatsapp, archivoResumen, {
      sinTelefono: r.sinTelefono || [], sinPdf: r.sinPdf || [],
    });
  } catch (e) { emit(`ERROR: ${e.message}`); }
  finally { busy = false; emit('-- Tarea terminada --'); }
});

app.post('/api/full', async (req, res) => {
  if (busy) return res.status(409).json({ ok: false, error: 'Ya hay tarea en curso.' });
  busy = true;
  const cuitsSel = Array.isArray(req.body?.cuits) ? req.body.cuits : null;
  res.json({ ok: true, msg: 'Iniciando flujo completo...' });
  try {
    let clientes = await leerClientes();
    if (cuitsSel) {
      const antes = clientes.length;
      clientes = filtrarPorCuits(clientes, cuitsSel);
      emit(`Filtro: ${clientes.length} de ${antes} clientes seleccionados`);
    }
    emit(`Clientes a procesar: ${clientes.length}`);
    const rV = await automatizarVeps(clientes, emit);
    emit(`\nVEPs: OK ${rV.ok.length} | Ya al dia ${rV.yaPago.length} | Saltados ${rV.saltados.length} | Errores ${rV.error.length}`);
    const okSet = new Set(rV.ok);
    const aMandar = clientes.filter(c => okSet.has(String(c.CUIT).trim()));
    emit(`\nEnviando por WhatsApp a ${aMandar.length}...`);
    const rW = await enviarVepsPorWhatsapp(aMandar, emit);
    emit(`\n=== RESUMEN FLUJO COMPLETO ===`);
    emit(`VEPs: OK ${rV.ok.length} / Ya al dia ${rV.yaPago.length} / Saltados ${rV.saltados.length} / Errores ${rV.error.length}`);
    emit(`WhatsApp: OK ${rW.ok.length} / Sin tel ${rW.sinTelefono.length} / Sin PDF ${rW.sinPdf.length} / Errores ${rW.error.length}`);
    const archivoVeps = guardarResumen('Flujo completo - Descarga de VEPs', rV);
    const resumenWhatsapp = {
      ok: rW.ok || [], error: rW.error || [], saltados: rW.saltados || [],
      yaPago: [], cambioClave: [], claveEquivocada: [], metodoNoEncontrado: [],
      detalle: {},
    };
    const archivoWhatsapp = guardarResumen('Flujo completo - Envío por WhatsApp', resumenWhatsapp, [
      { titulo: 'Sin teléfono', valores: rW.sinTelefono || [] },
      { titulo: 'Sin PDF', valores: rW.sinPdf || [] },
    ]);
    emit(`Resumen VEPs guardado : ${archivoVeps}`);
    emit(`Resumen WhatsApp guardado : ${archivoWhatsapp}`);
    emitirResumenFinal('Flujo completo', rV, archivoVeps, {
      whatsapp: {
        ...resumenWhatsapp,
        sinTelefono: rW.sinTelefono || [], sinPdf: rW.sinPdf || [],
        archivo: archivoWhatsapp,
      },
    });
  } catch (e) { emit(`ERROR: ${e.message}`); }
  finally { busy = false; emit('-- Tarea terminada --'); }
});

// ── ENDPOINTS PARA AUTÓNOMOS ──────────────────────────────────────
app.post('/api/autonomos', async (req, res) => {
  if (busy) return res.status(409).json({ ok: false, error: 'Ya hay tarea en curso.' });
  busy = true;
  const cuitsSel = Array.isArray(req.body?.cuits) ? req.body.cuits : null;
  res.json({ ok: true, msg: 'Iniciando descarga de Autónomos...' });
  try {
    let clientes = await leerClientes();
    if (cuitsSel) {
      const antes = clientes.length;
      clientes = filtrarPorCuits(clientes, cuitsSel);
      emit(`Filtro: ${clientes.length} de ${antes} clientes seleccionados`);
      clientes.forEach(c => emit(`  - ${c.Nombre} (${c.CUIT})`));
    }
    emit(`Clientes a procesar: ${clientes.length}`);
    const r = await automatizarAutonomos(clientes, emit);
    emit(`\n=== RESUMEN AUTÓNOMOS ===`);
    emit(`OK Exitosos : ${r.ok.length} -> ${JSON.stringify(r.ok)}`);
    emit(`Sin deuda   : ${r.yaPago.length} -> ${JSON.stringify(r.yaPago)}`);
    emit(`Saltados    : ${r.saltados.length} -> ${JSON.stringify(r.saltados)}`);
    emit(`Con error   : ${r.error.length} -> ${JSON.stringify(r.error)}`);
    emitirResumenFinal('Descarga de Autónomos', r, null);
  } catch (e) { emit(`ERROR: ${e.message}`); }
  finally { busy = false; emit('-- Tarea terminada --'); }
});

app.post('/api/whatsapp-autonomos', async (req, res) => {
  if (busy) return res.status(409).json({ ok: false, error: 'Ya hay tarea en curso.' });
  busy = true;
  const cuitsSel = Array.isArray(req.body?.cuits) ? req.body.cuits : null;
  res.json({ ok: true, msg: 'Iniciando envío de Autónomos por WhatsApp...' });
  try {
    let clientes = await leerClientes();
    if (cuitsSel) {
      const antes = clientes.length;
      clientes = filtrarPorCuits(clientes, cuitsSel);
      emit(`Filtro: ${clientes.length} de ${antes} clientes seleccionados`);
      clientes.forEach(c => emit(`  - ${c.Nombre} (${c.CUIT})`));
    } else {
      emit(`Sin filtro: TODOS los clientes (${clientes.length})`);
    }
    const r = await enviarVepsPorWhatsappAutonomos(clientes, emit);
    emit(`\n=== RESUMEN WHATSAPP AUTÓNOMOS ===`);
    emit(`OK Enviados : ${r.ok.length} -> ${JSON.stringify(r.ok)}`);
    emit(`Saltados    : ${r.saltados.length} -> ${JSON.stringify(r.saltados)}`);
    emit(`Sin tel     : ${r.sinTelefono.length} -> ${JSON.stringify(r.sinTelefono)}`);
    emit(`Sin PDF     : ${r.sinPdf.length} -> ${JSON.stringify(r.sinPdf)}`);
    emit(`Con error   : ${r.error.length} -> ${JSON.stringify(r.error)}`);
    emitirResumenFinal('Envío por WhatsApp - Autónomos', {
      ok: r.ok || [], error: r.error || [], saltados: r.saltados || [], detalle: {},
    }, null, { sinTelefono: r.sinTelefono || [], sinPdf: r.sinPdf || [] });
  } catch (e) { emit(`ERROR: ${e.message}`); }
  finally { busy = false; emit('-- Tarea terminada --'); }
});

app.post('/api/full-autonomos', async (req, res) => {
  if (busy) return res.status(409).json({ ok: false, error: 'Ya hay tarea en curso.' });
  busy = true;
  const cuitsSel = Array.isArray(req.body?.cuits) ? req.body.cuits : null;
  res.json({ ok: true, msg: 'Iniciando flujo completo de Autónomos...' });
  try {
    let clientes = await leerClientes();
    if (cuitsSel) {
      const antes = clientes.length;
      clientes = filtrarPorCuits(clientes, cuitsSel);
      emit(`Filtro: ${clientes.length} de ${antes} clientes seleccionados`);
    }
    emit(`Clientes a procesar: ${clientes.length}`);
    const rA = await automatizarAutonomos(clientes, emit);
    emit(`\nAutónomos: OK ${rA.ok.length} | Sin deuda ${rA.yaPago.length} | Saltados ${rA.saltados.length} | Errores ${rA.error.length}`);
    const okSet = new Set(rA.ok);
    const aMandar = clientes.filter(c => okSet.has(String(c.CUIT).trim()));
    emit(`\nEnviando por WhatsApp a ${aMandar.length}...`);
    const rW = await enviarVepsPorWhatsappAutonomos(aMandar, emit);
    emit(`\n=== RESUMEN FLUJO COMPLETO AUTÓNOMOS ===`);
    emit(`Autónomos: OK ${rA.ok.length} / Sin deuda ${rA.yaPago.length} / Saltados ${rA.saltados.length} / Errores ${rA.error.length}`);
    emit(`WhatsApp: OK ${rW.ok.length} / Sin tel ${rW.sinTelefono.length} / Sin PDF ${rW.sinPdf.length} / Errores ${rW.error.length}`);
    emitirResumenFinal('Flujo completo de Autónomos', rA, null, {
      whatsapp: {
        ok: rW.ok || [], error: rW.error || [], saltados: rW.saltados || [],
        sinTelefono: rW.sinTelefono || [], sinPdf: rW.sinPdf || [], detalle: {},
      },
    });
  } catch (e) { emit(`ERROR: ${e.message}`); }
  finally { busy = false; emit('-- Tarea terminada --'); }
});

app.get('/api/audit', async (req, res) => {
  try {
    const reporte = generarReporteAudit();
    res.json({ ok: true, reporte });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.get('/api/audit/historial/:cuit', async (req, res) => {
  try {
    const { cuit } = req.params;
    const historial = obtenerHistorialCliente(cuit);
    res.json({ ok: true, cuit, historial });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.get('/api/audit/estadisticas', async (req, res) => {
  try {
    const estadisticas = obtenerEstadisticasClientes();
    res.json({ ok: true, estadisticas });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

function startServer(options = {}) {
  const { autoOpenBrowser = true } = options;

  return new Promise((resolve, reject) => {
    const server = app.listen(PORT, async () => {
      const url = `http://localhost:${PORT}`;
      console.log(`\n  Panel corriendo en: ${url}\n`);
      if (autoOpenBrowser) {
        console.log('  Abriendo navegador...\n');
      }
      // Limpiar registros de auditoría muy antiguos al iniciar
      try { limpiarAuditAntigua(30); } catch {}
      if (autoOpenBrowser) {
        try { await open(url); } catch {}
      }
      resolve(server);
    });
    server.on('error', (err) => reject(err));
  });
}

if (require.main === module) {
  startServer({ autoOpenBrowser: true }).catch((error) => {
    console.error('Error al iniciar el servidor:', error);
    process.exit(1);
  });
}

module.exports = {
  app,
  startServer,
  emit,
  emitirResumenFinal,
};
