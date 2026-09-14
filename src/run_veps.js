const { leerClientes, verificarDatos } = require('./excel');
const { automatizarVeps } = require('./arca');
(async () => {
  let clientes;
  try { clientes = await leerClientes(); verificarDatos(clientes); }
  catch (e) { console.error(`ERROR leer Excel: ${e.message}`); process.exit(1); }
  if (!clientes.length) { console.log('Sin clientes.'); process.exit(0); }
  const r = await automatizarVeps(clientes);
  const sep = '='.repeat(45);
  console.log(`\n${sep}\n  RESUMEN FINAL\n${sep}`);
  console.log(`  Exitosos  : ${r.ok.length}  -> ${JSON.stringify(r.ok)}`);
  console.log(`  Ya al dia : ${r.yaPago.length}  -> ${JSON.stringify(r.yaPago)}`);
  console.log(`  Saltados  : ${r.saltados.length}  -> ${JSON.stringify(r.saltados)}`);
  console.log(`  Con error : ${r.error.length}  -> ${JSON.stringify(r.error)}`);
})();
