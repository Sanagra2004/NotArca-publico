// src/run_whatsapp.js
// Ejecutable CLI: lee Excel y manda los PDFs por WhatsApp Web.

const { leerClientes } = require('./excel');
const { enviarVepsPorWhatsapp } = require('./whatsapp');

(async () => {
  let clientes;
  try { clientes = await leerClientes(); }
  catch (e) { console.error(`ERROR al leer Excel: ${e.message}`); process.exit(1); }
  if (!clientes.length) { console.log('No hay clientes en el Excel.'); process.exit(0); }
  const r = await enviarVepsPorWhatsapp(clientes);
  const sep = '='.repeat(45);
  console.log(`\n${sep}\n  RESUMEN WHATSAPP\n${sep}`);
  console.log(`  Enviados   : ${r.ok.length}  -> ${JSON.stringify(r.ok)}`);
  console.log(`  Saltados   : ${r.saltados.length}  -> ${JSON.stringify(r.saltados)}`);
  console.log(`  Sin tel    : ${r.sinTelefono.length}  -> ${JSON.stringify(r.sinTelefono)}`);
  console.log(`  Sin PDF    : ${r.sinPdf.length}  -> ${JSON.stringify(r.sinPdf)}`);
  console.log(`  Con error  : ${r.error.length}  -> ${JSON.stringify(r.error)}`);
})();
