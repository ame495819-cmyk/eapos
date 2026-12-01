'use strict';
const { app, BrowserWindow, dialog, ipcMain, clipboard, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { createKeyStore, issueLicense, saveLicenseFile, normalizeMachineId, MACHINE_ID } = require('../license-tool.cjs');
const { findMatchingTrustedPublicKey } = require('../license-generator.cjs');

const ROOT = path.resolve(__dirname, '../..');
const PUBLIC_KEYS = [path.join(ROOT, 'src/license-public-key.pem'), path.join(ROOT, 'src/license-previous-public-key.pem')];
const store = createKeyStore();
const outputDir = path.join(app.getPath('documents'), 'EaPOS-Licenses');
let mainWindow;

function keyStatus() {
  if (!store.has()) return { configured: false };
  try {
    const pem = store.load();
    findMatchingTrustedPublicKey(pem, PUBLIC_KEYS);
    return { configured: true };
  } catch (error) {
    return { configured: false, error: error.message };
  }
}

async function chooseAndSaveKey() {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'اختيار مفتاح توقيع EaPOS الخاص',
    properties: ['openFile'],
    filters: [{ name: 'Private key PEM', extensions: ['pem'] }]
  });
  if (result.canceled || !result.filePaths[0]) return { canceled: true };
  const pem = fs.readFileSync(result.filePaths[0], 'utf8');
  findMatchingTrustedPublicKey(pem, PUBLIC_KEYS);
  store.save(pem);
  return { configured: true };
}

ipcMain.handle('license:status', () => ({ ...keyStatus(), outputDir }));
ipcMain.handle('license:choose-key', async () => {
  try { return await chooseAndSaveKey(); }
  catch (error) { return { error: error.message }; }
});
ipcMain.handle('license:issue', async (_event, input) => {
  try {
    const status = keyStatus();
    if (!status.configured) throw new Error(status.error || 'اختار مفتاح التوقيع الصحيح أولًا.');
    const machineId = normalizeMachineId(input?.machineId);
    if (!MACHINE_ID.test(machineId)) throw new Error('كود الجهاز غير صحيح. يجب أن يبدأ بـ EP- ويتبعه 24 رقمًا/حرفًا سداسيًا.');
    const type = input?.type === 'perpetual' ? 'perpetual' : 'trial';
    const days = Number(input?.days);
    if (type === 'trial' && (!Number.isInteger(days) || days < 1 || days > 3650)) throw new Error('مدة التجربة يجب أن تكون من 1 إلى 3650 يومًا.');
    const customer = String(input?.customer || '').trim();
    if (!customer || customer.length > 200) throw new Error('اكتب اسم العميل (من حرف إلى 200 حرف).');
    const privateKeyPem = store.load();
    const issued = issueLicense({ privateKeyPem, publicKeyPaths: PUBLIC_KEYS, machineId, customer, type, days });
    const file = saveLicenseFile({ outputDir, issued });
    clipboard.writeText(issued.token);
    return { ok: true, token: issued.token, file, customer: issued.payload.customer, type, days: type === 'trial' ? days : null };
  } catch (error) { return { error: error.message }; }
});
ipcMain.handle('license:copy', (_event, value) => { clipboard.writeText(String(value || '')); return true; });
ipcMain.handle('license:open-folder', async () => {
  fs.mkdirSync(outputDir, { recursive: true });
  return shell.openPath(outputDir);
});

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 980, height: 760, minWidth: 780, minHeight: 650,
    backgroundColor: '#0b1220',
    title: 'EaPOS | مركز إصدار التراخيص',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  mainWindow.loadFile(path.join(__dirname, 'index.html'));
}
app.whenReady().then(createWindow);
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
