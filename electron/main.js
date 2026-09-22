const { app, BrowserWindow } = require('electron');
const { PORT } = require('../src/config');
const { startServer } = require('../src/server');

let mainWindow;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 950,
    minWidth: 1100,
    minHeight: 720,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#0f172a',
    webPreferences: {
      contextIsolation: false,
      nodeIntegration: true,
    },
  });

  const appUrl = `http://localhost:${PORT}`;
  mainWindow.loadURL(appUrl);
  mainWindow.once('ready-to-show', () => mainWindow.show());

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(async () => {
  try {
    await startServer({ autoOpenBrowser: false });
    createWindow();
  } catch (error) {
    console.error('No se pudo iniciar NotArca en modo desktop:', error);
    app.quit();
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
