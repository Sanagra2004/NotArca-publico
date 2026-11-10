const fs = require('fs');
const path = require('path');
const http = require('http');
const { google } = require('googleapis');

const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const TIMEOUT_MS = 5 * 60 * 1000;
const PAGINA_OK = '<!doctype html><html lang="es"><head><meta charset="utf-8"><title>NotArca</title></head>' +
  '<body style="font-family:sans-serif;text-align:center;margin-top:20vh"><h2>Listo, ya podés volver a NotArca</h2></body></html>';

function crearAuth({ dataDir, abrirNavegador }) {
  const rutaCliente = path.resolve(dataDir, 'google_oauth_client.json');
  const rutaToken = path.join(dataDir, 'google_token.json');
  let cancelarPendiente = null;

  function leerCredencialesCliente() {
    if (!fs.existsSync(rutaCliente)) {
      throw new Error(`Falta el archivo de credenciales de Google: ${rutaCliente} – ver docs/GOOGLE_SETUP.md`);
    }
    const json = JSON.parse(fs.readFileSync(rutaCliente, 'utf8'));
    const c = json.installed || json.web;
    if (!c || !c.client_id) throw new Error('google_oauth_client.json inválido – ver docs/GOOGLE_SETUP.md');
    return c;
  }

  function leerToken() {
    try { return JSON.parse(fs.readFileSync(rutaToken, 'utf8')); } catch { return null; }
  }

  function guardarToken(tokens) {
    const merged = { ...(leerToken() || {}), ...tokens };
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = `${rutaToken}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(merged, null, 2));
    fs.renameSync(tmp, rutaToken);
  }

  function estaConectado() {
    const t = leerToken();
    return !!(t && t.refresh_token);
  }

  function desconectar() {
    try { fs.unlinkSync(rutaToken); } catch { /* no existía */ }
  }

  function conectar() {
    let c;
    try { c = leerCredencialesCliente(); } catch (e) { return Promise.reject(e); }
    if (cancelarPendiente) cancelarPendiente(new Error('Conexión cancelada'));

    return new Promise((resolve, reject) => {
      const server = http.createServer();
      let timer = null;
      let terminado = false;
      const terminar = (err) => {
        if (terminado) return;
        terminado = true;
        clearTimeout(timer);
        cancelarPendiente = null;
        server.close();
        if (server.closeAllConnections) server.closeAllConnections();
        if (err) reject(err); else resolve();
      };
      cancelarPendiente = terminar;

      server.on('error', (e) => terminar(e));
      server.on('request', async (req, res) => {
        const u = new URL(req.url, 'http://127.0.0.1');
        const error = u.searchParams.get('error');
        const code = u.searchParams.get('code');
        if (!error && !code) { res.writeHead(404); res.end(); return; }
        const pagina = (status, html) => {
          res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' });
          res.end(html);
        };
        if (error) {
          pagina(400, `<p>Google rechazó la conexión: ${error.replace(/[<>&]/g, '')}</p>`);
          terminar(new Error(`Google rechazó la conexión: ${error}`));
          return;
        }
        try {
          const { tokens } = await client.getToken(code);
          guardarToken(tokens);
          pagina(200, PAGINA_OK);
          terminar();
        } catch (e) {
          pagina(500, '<p>No se pudo completar la conexión.</p>');
          terminar(e);
        }
      });

      let client;
      server.listen(0, '127.0.0.1', () => {
        if (terminado) return;
        const redirect = `http://127.0.0.1:${server.address().port}`;
        client = new google.auth.OAuth2(c.client_id, c.client_secret, redirect);
        const url = client.generateAuthUrl({ access_type: 'offline', prompt: 'consent', scope: [SCOPE] });
        timer = setTimeout(() => terminar(new Error('Tiempo de espera agotado al conectar con Google')), TIMEOUT_MS);
        try { abrirNavegador(url); } catch (e) { terminar(e); }
      });
    });
  }

  function obtenerCliente() {
    const c = leerCredencialesCliente();
    const client = new google.auth.OAuth2(c.client_id, c.client_secret, (c.redirect_uris && c.redirect_uris[0]) || 'http://127.0.0.1');
    const t = leerToken();
    if (t) client.setCredentials(t);
    client.on('tokens', (nuevos) => guardarToken(nuevos));
    return client;
  }

  return {
    estaConectado, conectar, desconectar, obtenerCliente,
    _cancelar() { if (cancelarPendiente) cancelarPendiente(new Error('Conexión cancelada')); },
  };
}

module.exports = { crearAuth, SCOPE };
