const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { crearAuth } = require('../src/google/auth');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'notarca-'));
const escribirClienteOAuth = (dir) =>
  fs.writeFileSync(path.join(dir, 'google_oauth_client.json'), JSON.stringify({
    installed: { client_id: 'x.apps.googleusercontent.com', client_secret: 's', redirect_uris: ['http://localhost'] },
  }));
async function esperar(fn, ms = 2000) {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error('timeout esperando condición');
    await new Promise((r) => setTimeout(r, 10));
  }
}

test('sin token -> no conectado; con token -> conectado; desconectar borra', () => {
  const dir = tmp(); escribirClienteOAuth(dir);
  const a = crearAuth({ dataDir: dir, abrirNavegador: () => {} });
  assert.equal(a.estaConectado(), false);
  fs.writeFileSync(path.join(dir, 'google_token.json'), JSON.stringify({ refresh_token: 'r' }));
  assert.equal(a.estaConectado(), true);
  a.desconectar();
  assert.equal(fs.existsSync(path.join(dir, 'google_token.json')), false);
});

test('sin google_oauth_client.json -> error con guía', async () => {
  const a = crearAuth({ dataDir: tmp(), abrirNavegador: () => {} });
  await assert.rejects(a.conectar(), /GOOGLE_SETUP\.md/);
});

test('conectar: abre URL con scope drive.file y loopback', async () => {
  const dir = tmp(); escribirClienteOAuth(dir);
  let url;
  const a = crearAuth({ dataDir: dir, abrirNavegador: (u) => { url = u; } });
  const p = a.conectar();
  await esperar(() => url);
  assert.match(url, /drive\.file/);
  assert.match(decodeURIComponent(url), /redirect_uri=http:\/\/127\.0\.0\.1:\d+/);
  assert.match(url, /access_type=offline/);
  assert.match(url, /prompt=consent/);
  a._cancelar(); await assert.rejects(p, /cancelad/i);
});

test('callback con ?error= rechaza con mensaje', async () => {
  const dir = tmp(); escribirClienteOAuth(dir);
  let url;
  const a = crearAuth({ dataDir: dir, abrirNavegador: (u) => { url = u; } });
  const p = a.conectar();
  p.catch(() => {});
  await esperar(() => url);
  const redirect = new URL(decodeURIComponent(new URL(url).searchParams.get('redirect_uri')));
  const res = await fetch(`${redirect.origin}/?error=access_denied`);
  await res.text();
  await assert.rejects(p, /Google rechazó la conexión: access_denied/);
});

test('obtenerCliente sin cliente OAuth -> error con guía; con token devuelve credenciales', () => {
  const dir = tmp();
  const a = crearAuth({ dataDir: dir, abrirNavegador: () => {} });
  assert.throws(() => a.obtenerCliente(), /GOOGLE_SETUP\.md/);
  escribirClienteOAuth(dir);
  fs.writeFileSync(path.join(dir, 'google_token.json'), JSON.stringify({ refresh_token: 'r' }));
  const c = a.obtenerCliente();
  assert.equal(c.credentials.refresh_token, 'r');
});
