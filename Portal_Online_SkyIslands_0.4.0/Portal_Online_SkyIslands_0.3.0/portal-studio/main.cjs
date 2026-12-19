const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const http = require('node:http');

let windowRef;
let playtestWindow = null;
let playtestServer = null;
let playtestSceneContent = '';

async function ensurePlaytestServer() {
  if (playtestServer) return playtestServer.address().port;
  const playerRuntimeDirectory = app.isPackaged
    ? path.join(process.resourcesPath,'portal-web','js')
    : path.resolve(__dirname,'../portal-web/js');
  const routes = new Map([
    ['/playtest.html', { path: path.join(__dirname,'playtest.html'), type: 'text/html; charset=utf-8' }],
    ['/playtest.js', { path: path.join(__dirname,'playtest.js'), type: 'text/javascript; charset=utf-8' }],
    ['/js/scene.js', { path: path.join(playerRuntimeDirectory,'scene.js'), type: 'text/javascript; charset=utf-8' }],
    ['/js/player-runtime.js', { path: path.join(playerRuntimeDirectory,'player-runtime.js'), type: 'text/javascript; charset=utf-8' }],
    ['/js/renderer.js', { path: path.join(playerRuntimeDirectory,'renderer.js'), type: 'text/javascript; charset=utf-8' }]
  ]);
  playtestServer = http.createServer(async (req,res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'content-type':'text/plain; charset=utf-8', 'allow':'GET, HEAD' });
      res.end('Method not allowed.');
      return;
    }
    let pathname;
    try { pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname; }
    catch { res.writeHead(400);res.end();return; }
    const asset = routes.get(pathname);
    if (!asset) { res.writeHead(404, { 'content-type':'text/plain; charset=utf-8' });res.end('Not found.');return; }
    try {
      const body = await fs.readFile(asset.path);
      res.writeHead(200, {
        'content-type':asset.type,
        'content-length':body.length,
        'cache-control':'no-store',
        'x-content-type-options':'nosniff',
        'referrer-policy':'no-referrer'
      });
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch {
      res.writeHead(500, { 'content-type':'text/plain; charset=utf-8' });
      res.end('Playtest asset could not be loaded.');
    }
  });
  await new Promise((resolve,reject) => {
    playtestServer.once('error',reject);
    playtestServer.listen(0,'127.0.0.1',resolve);
  });
  return playtestServer.address().port;
}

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

ipcMain.handle('portal:open-playtest', async (event,payload) => {
  if (!windowRef || event.sender !== windowRef.webContents) throw new Error('Only Portal Studio can start a playtest.');
  if (!payload || typeof payload.content !== 'string' || payload.content.length > 12 * 1024 * 1024) {
    throw new Error('Invalid or excessively large playtest world.');
  }
  playtestSceneContent = payload.content;
  const port = await ensurePlaytestServer();
  if (playtestWindow && !playtestWindow.isDestroyed()) {
    playtestWindow.close();
    playtestWindow = null;
  }
  const nextPlaytestWindow = new BrowserWindow({
    width: 1280, height: 820, minWidth: 800, minHeight: 560,
    parent: windowRef,
    backgroundColor: '#0b111c',
    title: 'Portal Studio · Playtest',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  playtestWindow = nextPlaytestWindow;
  nextPlaytestWindow.on('closed', () => { if (playtestWindow === nextPlaytestWindow) playtestWindow = null; });
  await nextPlaytestWindow.loadURL('http://127.0.0.1:' + port + '/playtest.html');
  return true;
});
ipcMain.handle('portal:get-playtest-scene', (event) => {
  if (!playtestWindow || event.sender !== playtestWindow.webContents) throw new Error('Playtest scene access was denied.');
  return playtestSceneContent;
});
app.on('before-quit', () => { if (playtestServer) playtestServer.close(); });
