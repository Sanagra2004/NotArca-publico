const test = require('node:test');
const assert = require('node:assert/strict');
const { crearFakeGoogle } = require('./helpers/fakeGoogle');

test('fallar/contar: falla N veces sin operar y cuenta todas las llamadas', async () => {
  const g = crearFakeGoogle();
  g.fallar('drive.crearCarpeta', new Error('boom'), 1);
  await assert.rejects(g.drive.crearCarpeta('A', null), /boom/);
  assert.equal(Object.keys(g.archivos).length, 0);
  const id = await g.drive.crearCarpeta('A', null);
  assert.ok(g.archivos[id]);
  assert.equal(g.contar('drive.crearCarpeta'), 2);
  g.fallar('sheets.escribir', new Error('x'));
  await assert.rejects(g.sheets.escribir('z', []), /x/);
  await assert.rejects(g.sheets.escribir('z', []), /x/);
});

test('buscar filtra por appProperties, nombre, padre, carpeta y papelera; createdTime creciente', async () => {
  const g = crearFakeGoogle();
  const raiz = await g.drive.crearCarpeta('NotArca', null, { notarca: 'root' });
  const sub = await g.drive.crearCarpeta('2026-11', raiz);
  const pdf = await g.drive.subirPdf({ nombre: 'a.pdf', padreId: sub, rutaLocal: '/x.pdf' });
  assert.deepEqual((await g.drive.buscar({ appProperties: { notarca: 'root' } })).map((f) => f.id), [raiz]);
  assert.deepEqual((await g.drive.buscar({ padreId: raiz, carpeta: true })).map((f) => f.name), ['2026-11']);
  assert.deepEqual((await g.drive.buscar({ nombre: 'a.pdf', padreId: sub })).map((f) => f.id), [pdf]);
  assert.equal((await g.drive.buscar({ padreId: sub, carpeta: true })).length, 0);
  assert.ok(g.archivos[raiz].createdTime < g.archivos[sub].createdTime);
  g.archivos[pdf].trashed = true;
  assert.equal((await g.drive.buscar({ nombre: 'a.pdf' })).length, 0);
});

test('planilla: leer/escribir celda, fila, columna, y errores', async () => {
  const g = crearFakeGoogle();
  const { id, url } = await g.sheets.crearPlanilla('T', [
    { titulo: 'Monotributo', filas: [['A', 'B'], ['1', '2']] },
    { titulo: 'Autónomos', filas: [['x'], ['y']] },
  ], { notarca: 'clientes' });
  assert.equal(url, `https://docs.google.com/spreadsheets/d/${id}/edit`);
  assert.equal((await g.drive.buscar({ appProperties: { notarca: 'clientes' } })).length, 1);
  await g.sheets.escribir(id, [{ rango: "'Monotributo'!F7", valores: [['ok']] }, { rango: "'Monotributo'!A1:C1", valores: [['h1', 'h2', 'h3']] }]);
  assert.deepEqual(await g.sheets.leer(id, "'Monotributo'!F7"), [['ok']]);
  assert.deepEqual((await g.sheets.leer(id, 'Monotributo'))[0], ['h1', 'h2', 'h3']);
  assert.equal(g.planillas[id].hojas.Monotributo.length, 7);
  assert.deepEqual(await g.sheets.leer(id, "'Autónomos'!A:A"), [['x'], ['y']]);
  const copia = await g.sheets.leer(id, 'Monotributo'); copia[0][0] = 'mod';
  assert.equal(g.planillas[id].hojas.Monotributo[0][0], 'h1');
  await g.sheets.escribir(id, [{ rango: 'Monotributo!AA2', valores: [['z']] }]);
  assert.equal(g.planillas[id].hojas.Monotributo[1][26], 'z');
  await assert.rejects(g.sheets.leer(id, "'Nope'"), /Unable to parse range/);
  await g.sheets.formatear(id, [{ a: 1 }]);
  assert.deepEqual(g.planillas[id].formatos, [{ a: 1 }]);
});
