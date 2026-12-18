const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');

let windowRef;
function createWindow() {
  windowRef = new BrowserWindow({
    width: 1500, height: 940, minWidth: 1050, minHeight: 680,
    backgroundColor: '#0d1018',
    title: 'Portal Studio',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  windowRef.loadFile(path.join(__dirname, 'index.html'));
  windowRef.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) shell.openExternal(url);
    return { action: 'deny' };
  });
}
app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

ipcMain.handle('portal:open-scene', async () => {
  const result = await dialog.showOpenDialog(windowRef, {
    title: 'Open a Portal world',
    properties: ['openFile'],
    filters: [{ name: 'Portal world', extensions: ['cpworld', 'world'] }, { name: 'Text files', extensions: ['txt'] }]
  });
  if (result.canceled || !result.filePaths[0]) return null;
  const content = await fs.readFile(result.filePaths[0], 'utf8');
  return { path: result.filePaths[0], content };
});
ipcMain.handle('portal:save-scene', async (_event, payload) => {
  if (!payload || typeof payload.content !== 'string' || payload.content.length > 12 * 1024 * 1024) {
    throw new Error('Invalid or excessively large world file.');
  }
  let target = typeof payload.path === 'string' ? payload.path : '';
  if (!target) {
    const result = await dialog.showSaveDialog(windowRef, {
      title: 'Save Portal world',
      defaultPath: 'Untitled.cpworld',
      filters: [{ name: 'Portal world', extensions: ['cpworld'] }]
    });
    if (result.canceled || !result.filePath) return null;
    target = result.filePath;
  }
  if (!/\.(cpworld|world)$/i.test(target)) target += '.cpworld';
  await fs.writeFile(target, payload.content, 'utf8');
  return { path: target };
});
ipcMain.handle('portal:confirm', async (_event, message) => {
  const result = await dialog.showMessageBox(windowRef, { type: 'warning', buttons: ['Cancel', 'Continue'], defaultId: 0, cancelId: 0, message: String(message).slice(0, 500) });
  return result.response === 1;
});
