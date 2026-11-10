// Único módulo que habla con `googleapis`. Mantener fino: la lógica vive en otros módulos.
const fs = require('fs');
const { google } = require('googleapis');

const MIME_CARPETA = 'application/vnd.google-apps.folder';
const MIME_PLANILLA = 'application/vnd.google-apps.spreadsheet';
const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");

function crearApi(oauthClient) {
  const drive = google.drive({ version: 'v3', auth: oauthClient });
  const sheets = google.sheets({ version: 'v4', auth: oauthClient });

  return {
    drive: {
      async buscar({ appProperties, nombre, padreId, carpeta } = {}) {
        const q = ['trashed=false'];
        for (const [k, v] of Object.entries(appProperties || {})) {
          q.push(`appProperties has { key='${esc(k)}' and value='${esc(v)}' }`);
        }
        if (nombre !== undefined) q.push(`name='${esc(nombre)}'`);
        if (padreId) q.push(`'${esc(padreId)}' in parents`);
        if (carpeta) q.push(`mimeType='${MIME_CARPETA}'`);
        const res = await drive.files.list({
          q: q.join(' and '),
          fields: 'files(id,name,createdTime)',
          orderBy: 'createdTime',
          pageSize: 100,
          spaces: 'drive',
        });
        return res.data.files || [];
      },
      async crearCarpeta(nombre, padreId, appProperties) {
        const requestBody = { name: nombre, mimeType: MIME_CARPETA };
        if (padreId) requestBody.parents = [padreId];
        if (appProperties) requestBody.appProperties = appProperties;
        const res = await drive.files.create({ requestBody, fields: 'id' });
        return res.data.id;
      },
      async subirPdf({ nombre, padreId, rutaLocal }) {
        const requestBody = { name: nombre };
        if (padreId) requestBody.parents = [padreId];
        const res = await drive.files.create({
          requestBody,
          media: { mimeType: 'application/pdf', body: fs.createReadStream(rutaLocal) },
          fields: 'id',
        });
        return res.data.id;
      },
      async reemplazarPdf(fileId, rutaLocal) {
        await drive.files.update({
          fileId,
          media: { mimeType: 'application/pdf', body: fs.createReadStream(rutaLocal) },
        });
      },
    },
    sheets: {
      async crearPlanilla(titulo, hojas, appProperties) {
        const res = await sheets.spreadsheets.create({
          requestBody: {
            properties: { title: titulo },
            sheets: hojas.map((h) => ({
              properties: { title: h.titulo },
              data: [{
                startRow: 0, startColumn: 0,
                rowData: (h.filas || []).map((fila) => ({
                  values: fila.map((v) => ({ userEnteredValue: { stringValue: String(v ?? '') } })),
                })),
              }],
            })),
          },
          fields: 'spreadsheetId,spreadsheetUrl,sheets.properties',
        });
        const id = res.data.spreadsheetId;
        if (appProperties) await drive.files.update({ fileId: id, requestBody: { appProperties } });
        const hojaIds = {};
        for (const s of res.data.sheets || []) hojaIds[s.properties.title] = s.properties.sheetId;
        return { id, url: res.data.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${id}/edit`, hojaIds };
      },
      async leer(spreadsheetId, rango) {
        const res = await sheets.spreadsheets.values.get({
          spreadsheetId, range: rango, valueRenderOption: 'FORMATTED_VALUE',
        });
        return res.data.values || [];
      },
      async escribir(spreadsheetId, datos) {
        await sheets.spreadsheets.values.batchUpdate({
          spreadsheetId,
          requestBody: {
            valueInputOption: 'RAW',
            data: datos.map((d) => ({ range: d.rango, values: d.valores })),
          },
        });
      },
      async formatear(spreadsheetId, requests) {
        await sheets.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests } });
      },
      url(spreadsheetId) {
        return `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`;
      },
    },
  };
}

module.exports = { crearApi, MIME_CARPETA, MIME_PLANILLA };
