'use strict';
const { app, BrowserWindow, ipcMain, dialog, Menu, screen, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const crypto = require('node:crypto');
const { openDatabase } = require('./src/database.cjs');
const externalBackups = require('./src/external-backups.cjs');
const { resetWithExternalBackup } = require('./src/reset-coordinator.cjs');
const printService = require('./src/print-service.cjs');
const bwipjs = require('bwip-js');
const licenseService = require('./src/license.cjs');
let db;
let isLicensed = false;
let isTrialExpiredReadOnly = false;
let isAuthenticated = false;
let authenticatedUser = null;
let isQuitting = false;
let localBackupDoneForQuit = false;
let externalBackupDoneForQuit = false;
let integrityRestrictedMode = false;
let integrityProblems = [];
let backupConfigPath = '';
let userDataDirectory = '';
let installDirectory = '';
let scheduledBackupTimer = null;
let licenseExpiryTimer = null;
const maintenanceArgs = new Set(process.argv.slice(1));

function backupContext() { return { configPath: backupConfigPath, userDataDirectory, installDirectory }; }
function recoveryFilePath() { return path.join(app.getPath('documents'), 'EaPOS_Recovery.key'); }
function getOrCreateRecoveryCode() {
  const file = recoveryFilePath();
  fsSync.mkdirSync(path.dirname(file), { recursive: true });
  if (fsSync.existsSync(file)) {
    const existing = fsSync.readFileSync(file, 'utf8').trim();
    if (/^[a-f0-9]{64}$/i.test(existing)) return existing;
  }
  const code = crypto.randomBytes(32).toString('hex').toUpperCase();
  fsSync.writeFileSync(file, code + '\n', { encoding: 'utf8', mode: 0o600, flag: 'w' });
  return code;
}
async function getBackupDirectory() { return externalBackups.ensureDirectory(backupContext()); }
let lastExternalBackupMark = null;
async function createExternalBackup(reason = 'manual', force = false, keepAll = false, preState = null) {
  // The hourly job loads and serialises the whole database on the main process;
  // skip it entirely when nothing was written since the last external copy.
  const mark = db?.changeCounter?.();
  if (reason === 'hourly' && mark != null && mark === lastExternalBackupMark) return { created: false, skipped: true };
  const directory = await getBackupDirectory();
  if (!directory) throw new Error('لم يتم العثور على قرص غير C قابل للكتابة. افتح الإعدادات واختر مجلد نسخ احتياطي على قرص آخر.');
  const state = preState || db?.loadState();
  if (!state) throw new Error('لا توجد قاعدة بيانات تحتوي على بيانات لإنشاء نسخة منها');
  const result = await externalBackups.createBackup({ directory, state, appVersion: app.getVersion(), reason, force, keepAll });
  if (mark != null) lastExternalBackupMark = mark;
  return result;
}

function stopBackupSchedule() {
  if (scheduledBackupTimer) clearInterval(scheduledBackupTimer);
  scheduledBackupTimer = null;
}

function watchTrialExpiry(status) {
  if (licenseExpiryTimer) clearTimeout(licenseExpiryTimer);
  licenseExpiryTimer = null;
  if (!status?.activated || status.license?.type !== 'تجريبي' || !status.license.expiresAt) return;
  const expiry = Date.parse(status.license.expiresAt);
  if (!Number.isFinite(expiry)) return;
  const delay = Math.max(0, expiry + 1000 - Date.now());
  licenseExpiryTimer = setTimeout(async () => {
    try {
      const current = await licenseService.getStatus();
      watchTrialExpiry(current);
    } catch (error) {
      if (error.code === 'LICENSE_EXPIRED') {
        isTrialExpiredReadOnly = true;
        stopBackupSchedule();
      } else {
        licenseExpiryTimer = setTimeout(() => watchTrialExpiry(status), 60 * 1000);
      }
    }
  }, Math.min(delay, 0x7fffffff));
  licenseExpiryTimer.unref?.();
}

async function runMaintenanceCommand() {
  const userData = app.getPath('userData');
  userDataDirectory = userData;
  installDirectory = app.isPackaged ? path.dirname(process.execPath) : __dirname;
  backupConfigPath = path.join(userDataDirectory, 'backup-settings.json');
  const dbPath = path.join(userData, 'eapos.sqlite');
  if (maintenanceArgs.has('--eapos-final-backup')) {
    try {
      if (!(await fs.stat(dbPath).catch(() => null))) { app.exit(0); return true; }
      db = openDatabase(dbPath, 2);
      await createExternalBackup('before-uninstall', true, true);
      db.close(); db = null;
      app.exit(0); return true;
    } catch (error) {
      console.error('Final EaPOS backup failed:', error);
      try { db?.close(); } catch {}
      db = null; app.exit(2); return true;
    }
  }
  if (maintenanceArgs.has('--eapos-remove-local-data')) {
    try {
      // Fail closed: never delete the local database until a verified external
      // backup has been written successfully to a location outside this app.
      const dbExists = !!(await fs.stat(dbPath).catch(() => null));
      if (dbExists) {
        db = openDatabase(dbPath, 2);
        const directory = await getBackupDirectory();
        if (!directory) throw new Error('لا يوجد مجلد آمن لحفظ النسخ الاحتياطية');

        // Preserve the last two verified SQLite recovery points, then write
        // the current live state as the newest recovery point (retention = 2).
        const localRecoveryPoints = db.exportBackupStates();
        for (const point of localRecoveryPoints.slice(-2)) {
          if (!point.state || !Array.isArray(point.state.items) || !Array.isArray(point.state.sales)) {
            throw new Error('إحدى النسخ المحلية غير مكتملة؛ تم إيقاف الإزالة لحماية البيانات');
          }
          await externalBackups.createBackup({ directory, state: point.state, appVersion: app.getVersion(), reason: 'preserved-local-recovery', force: true, keepAll: true });
        }
        await createExternalBackup('before-uninstall', true, true);
        // Also preserve any portable backup files manually placed under userData.
        await externalBackups.preserveInternalBackupFiles({ sourceDirectory: userData, destinationDirectory: directory });
        db.close(); db = null;
      } else {
        // Even without a live database, never delete userData if it contains
        // portable backups that cannot be safely moved and verified.
        const directory = await getBackupDirectory();
        if (!directory) throw new Error('لا يوجد مجلد آمن لحفظ النسخ الاحتياطية');
        await externalBackups.preserveInternalBackupFiles({ sourceDirectory: userData, destinationDirectory: directory });
      }
      await fs.rm(userData, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 });
      app.exit(0); return true;
    } catch (error) {
      console.error('Could not back up and remove local EaPOS data:', error);
      try { db?.close(); } catch {}
      db = null;
      app.exit(3); return true;
    }
  }
  return false;
}

const PUBLIC_IPC_CHANNELS = new Set(['eapos:auth-status', 'eapos:auth-setup', 'eapos:auth-user', 'eapos:auth-credentials', 'eapos:logout']);
const INTEGRITY_READ_ONLY_CHANNELS = new Set([
  'eapos:auth-status', 'eapos:auth-credentials', 'eapos:auth-user', 'eapos:logout',
  'eapos:load-state', 'eapos:db-info', 'eapos:license-status', 'eapos:printers-list',
  'eapos:barcode-svg'
]);
const TRIAL_READ_ONLY_CHANNELS = new Set([
  'eapos:auth-status', 'eapos:auth-credentials', 'eapos:auth-user', 'eapos:logout',
  'eapos:load-state', 'eapos:db-info', 'eapos:profit-report-get', 'eapos:printers-list', 'eapos:barcode-svg', 'eapos:print-html'
]);
function handle(channel, fn) {
  ipcMain.removeHandler(channel);
  ipcMain.handle(channel, (_event, ...args) => {
    if (integrityRestrictedMode && !INTEGRITY_READ_ONLY_CHANNELS.has(channel)) {
      throw new Error('EaPOS يعمل في وضع الحماية للقراءة فقط بسبب اكتشاف اختلاف في ملفات البرنامج. تم إيقاف العمليات التي تغيّر البيانات حتى تتم مراجعة النسخة وإصلاحها.');
    }
    if (!isLicensed) throw new Error('يجب تفعيل EaPOS أولاً لاستخدام البرنامج');
    if (isTrialExpiredReadOnly && !TRIAL_READ_ONLY_CHANNELS.has(channel) && !(channel === 'eapos:auth-setup' && db && !db.hasAdmin())) {
      throw new Error('انتهت الفترة التجريبية؛ البرنامج متاح للعرض والتقارير والطباعة فقط');
    }
    if (!isAuthenticated && !PUBLIC_IPC_CHANNELS.has(channel)) {
      throw new Error('يجب تسجيل الدخول أولاً لاستخدام البرنامج');
    }
    if (isAuthenticated && !isChannelAllowed(channel, args)) throw new Error('ليس لديك صلاحية لتنفيذ هذه العملية');
    const result = fn(...args);
    if (result && typeof result === 'object' && Array.isArray(result.items) && Array.isArray(result.sales)) return sanitizeStateForUser(result);
    return authenticatedUser?.role === 'admin' ? result : stripSensitiveData(result);
  });
}
function stripSensitiveData(value) {
  if (Array.isArray(value)) return value.map(stripSensitiveData);
  if (!value || typeof value !== 'object') return value;
  const hidden = new Set(['cost', 'avgCost', 'unitCost', 'oldCost', 'newCost', 'oldAverageCost', 'newAverageCost', 'cogs', 'grossProfit', 'netProfit', 'profit', 'profitMargin']);
  const out = {};
  for (const [key, child] of Object.entries(value)) if (!hidden.has(key)) out[key] = stripSensitiveData(child);
  return out;
}
function sanitizeStateForUser(state) {
  if (!state || authenticatedUser?.role === 'admin') return state;
  const p=authenticatedUser?.permissions||{};
  const out={...state};
  if(!p.canSell){for(const k of ['sales','salesReturns','customers','customerPayments','customerCredits','quotations'])out[k]=[];}
  if(!p.canPurchase){for(const k of ['purchases','purchaseReturns','suppliers','supplierPayments','supplierCredits'])out[k]=[];}
  if(!p.canManageExpenses){for(const k of ['expenses','cashMovements','cashCounts','cardTransactions'])out[k]=[];}
  if(!p.canManageItems){for(const k of ['stockMovements','stocktakes'])out[k]=[];}
  if(!p.canViewReports)out.auditLog=[];
  out.users=[]; out.maintenance=[]; out.technicians=[]; out.voidedSales=[];
  return stripSensitiveData(out);
}
function isChannelAllowed(channel, args) {
  if(channel==='eapos:measurement-unit-delete'||channel==='eapos:data-reset') return authenticatedUser?.role==='admin';
  if(channel.startsWith('eapos:maintenance-')) return false;
  if(channel==='eapos:record-upsert' && ['maintenance','technicians'].includes(args[0])) return false;
  if(channel==='eapos:record-upsert' && args[0]==='users' && args[1]?.role==='admin' && args[1]?.id!==authenticatedUser?.id) return false;
  const user=authenticatedUser||{}; if(user.role==='admin') return true;
  const p=user.permissions||{};
  if(channel==='eapos:save-state'||channel==='eapos:import-state'||channel==='eapos:save-settings'||channel==='eapos:auth-update-credentials'||channel==='eapos:choose-backup-directory'||channel==='eapos:open-backup-directory'||channel.startsWith('eapos:backup')||channel==='eapos:restore-backup'||channel==='eapos:restore-external-backup') return false;
  if(channel.startsWith('eapos:sale-return')||channel==='eapos:sale-void') return !!p.canReturn;
  if(channel==='eapos:sale-create' && Number(args[0]?.discount||0)>0 && !p.canDiscount) return false;
  if(channel==='eapos:sale-update' && Number(args[0]?.discount||0)>0 && !p.canDiscount) return false;
  if(channel.startsWith('eapos:sale-')) return !!p.canSell;
  if(channel.startsWith('eapos:purchase-')||channel.startsWith('eapos:supplier-payment')) return !!p.canPurchase;
  if(channel==='eapos:profit-report-get') return user.role === 'admin';
  if(channel.startsWith('eapos:expense-')||channel==='eapos:cash-movement-create'||channel==='eapos:cash-movement-reverse'||channel==='eapos:cash-count-create'||channel==='eapos:card-transaction-create') return !!p.canManageExpenses;
  if(channel==='eapos:stock-adjust'||channel==='eapos:stocktake-create'||channel==='eapos:category-delete') return !!p.canManageItems;
  if(channel==='eapos:item-remove') return !!p.canManageItems;
  if(channel==='eapos:customer-payment-create'||channel==='eapos:open-whatsapp') return !!p.canSell;
  if(channel==='eapos:record-upsert') {
    const key=args[0];
    if(key==='quotations') return !!p.canSell;
    if(['users','shifts'].includes(key)) return false;
    if(['items','categories'].includes(key)) return !!p.canManageItems;
    if(['suppliers','technicians'].includes(key)) return !!p.canPurchase;
    if(key==='customers') return !!p.canSell;
  }
  if(channel.startsWith('eapos:shift-')) return false;
  return true;
}
let licensedIpcReady = false;
function registerLicenseIpc() {
  if (licensedIpcReady) return;
  licensedIpcReady = true;
  ipcMain.handle('eapos:license-status', async () => {
    try {
      const status = await licenseService.getStatus();
      watchTrialExpiry(status);
      return status;
    } catch (error) {
      if (error.code === 'LICENSE_EXPIRED') { isTrialExpiredReadOnly = true; stopBackupSchedule(); }
      return { activated: false, expired: error.code === 'LICENSE_EXPIRED', machineId: licenseService.getMachineId(), error: error.message };
    }
  });
  ipcMain.handle('eapos:license-activate', async (_event, token) => {
    if (integrityRestrictedMode) throw new Error('تم إيقاف التفعيل مؤقتًا بسبب تنبيه سلامة البرنامج. أصلح النسخة أولًا.');
    const result = await licenseService.activate(token);
    isTrialExpiredReadOnly = false;
    watchTrialExpiry(result);
    await initializeLicensedRuntime();
    return result;
  });
}
  function startBackupSchedule() {
    if (scheduledBackupTimer || isTrialExpiredReadOnly || !db) return;
    // A brand-new installation has no app_state until first-run setup is completed.
    // Skip empty-database backup attempts instead of reporting them as failures.
    if (db.hasState?.()) {
      try { db.createBackup('startup'); } catch (error) { console.error('Startup SQLite backup failed:', error); }
      createExternalBackup('startup', false).catch(error => console.warn('Startup external backup skipped:', error.message));
    }
    // Keep the timer alive before setup; the first saved state is backed up hourly.
    scheduledBackupTimer = setInterval(() => {
      if (!db?.hasState?.()) return;
      try { db.createBackup('hourly'); } catch (error) { console.error('Hourly SQLite backup failed:', error); }
      createExternalBackup('hourly', true).catch(error => console.warn('Hourly external backup skipped:', error.message));
    }, 60 * 60 * 1000);
    scheduledBackupTimer.unref?.();
  }
  function initializeLicensedRuntime() {
    if (db) { isLicensed = true; startBackupSchedule(); return; }
  userDataDirectory = app.getPath('userData');
  installDirectory = app.isPackaged ? path.dirname(process.execPath) : __dirname;
  backupConfigPath = path.join(userDataDirectory, 'backup-settings.json');
  const dbPath = path.join(userDataDirectory, 'eapos.sqlite');
  db = openDatabase(dbPath, 2);
  if (db.hasAdmin()) {
    const keyFile = recoveryFilePath();
    if (fsSync.existsSync(keyFile)) {
      const code = fsSync.readFileSync(keyFile, 'utf8').trim();
      if (/^[a-f0-9]{64}$/i.test(code)) db.ensureAdminRecoveryCode(code);
      else if (!db.hasAdminRecoveryKey()) db.ensureAdminRecoveryCode(getOrCreateRecoveryCode());
      else console.warn('EaPOS recovery key file is invalid; restore the saved USB copy before recovery.');
    } else if (!db.hasAdminRecoveryKey()) {
      db.ensureAdminRecoveryCode(getOrCreateRecoveryCode());
    } else {
      console.warn('EaPOS recovery key is missing. Restore EaPOS_Recovery.key from its secure USB copy into Documents before using recovery.');
    }
  }
  // Never auto-import backups from Desktop/Downloads/Documents. A fresh customer
  // installation must remain empty until the user explicitly selects a backup.
  // This prevents unrelated or stale customer data from being restored silently.
  isLicensed = true;
  registerIpc();
  startBackupSchedule();
}

function registerIpc() {
  handle('eapos:auth-status', () => ({ hasAdmin: db.hasAdmin(), authenticated: isAuthenticated }));
  handle('eapos:auth-credentials', () => db.getAdminCredentials());
  handle('eapos:auth-setup', credentials => {
    const recoveryCode = getOrCreateRecoveryCode();
    const result = db.createAdmin({ ...credentials, recoveryCode });
    const auth = db.authenticateUser({ username: credentials.username, password: credentials.password });
    isAuthenticated = !!auth.authenticated; authenticatedUser = auth.user || null; try { db?.setAuditActor?.(authenticatedUser); } catch {}
    return { ...result, ...auth, recoveryFilePath: recoveryFilePath() };
  });
  handle('eapos:auth-user', credentials => {
    const result = db.authenticateUser(credentials);
    isAuthenticated = !!result.authenticated; authenticatedUser = result.user || null; try { db?.setAuditActor?.(authenticatedUser); } catch {}
    return result;
  });
  handle('eapos:auth-update-credentials', credentials => db.updateAdminCredentials(credentials));
  handle('eapos:logout', () => { isAuthenticated = false; authenticatedUser = null; try { db?.setAuditActor?.(null); } catch {} return { loggedOut: true }; });
  handle('eapos:load-state', () => db.loadState());
  handle('eapos:save-state', state => db.saveState(state));
  handle('eapos:import-state', state => db.replaceState(state));
  handle('eapos:save-settings', settings => db.saveSettings(settings));
  handle('eapos:backup-state', async () => {
    const directory = await getBackupDirectory();
    return { available: !!directory, directory, backups: directory ? await externalBackups.listBackups(directory) : [] };
  });
  handle('eapos:open-backup-directory', async () => {
    const directory = await getBackupDirectory();
    if (!directory) throw new Error('مجلد النسخ الاحتياطي غير مضبوط');
    const error = await shell.openPath(directory);
    if (error) throw new Error('تعذر فتح مجلد النسخ الاحتياطي: ' + error);
    return { opened: true, directory };
  });
  handle('eapos:open-whatsapp', async (phone, message) => {
    const raw=String(phone||'').trim();
    let digits=raw.replace(/[\s()+.-]/g,'');
    if(!/^\d{8,15}$/.test(digits)) throw new Error('رقم الهاتف غير صحيح');
    if(digits.startsWith('00')) digits=digits.slice(2);
    else if(digits.startsWith('0')) digits='20'+digits.slice(1);
    else if(/^1[0125]\d{8}$/.test(digits)) digits='20'+digits;
    const url='https://wa.me/'+digits+'?text='+encodeURIComponent(String(message||'').slice(0,1000));
    await shell.openExternal(url);
    return { opened:true };
  });
  handle('eapos:choose-backup-directory', async () => {
    const result = await dialog.showOpenDialog(BrowserWindow.getFocusedWindow() || undefined, {
      title: 'اختيار مجلد النسخ الاحتياطي', defaultPath: app.getPath('documents'),
      properties: ['openDirectory', 'createDirectory']
    });
    if (result.canceled || !result.filePaths?.[0]) return '';
    return externalBackups.setDirectory({ directory: result.filePaths[0], ...backupContext() });
  });
  handle('eapos:create-external-backup', () => createExternalBackup('manual', true));
  handle('eapos:restore-external-backup', async name => {
    const directory = await getBackupDirectory();
    if (!directory) throw new Error('مجلد النسخ الاحتياطي غير مضبوط');
    const record = await externalBackups.readBackup({ directory, name });
    const current = db.loadState();
    if (current) await externalBackups.createBackup({ directory, state: current, appVersion: app.getVersion(), reason: 'before-restore', force: true });
    db.replaceState(record.data);
    return db.loadState();
  });
  handle('eapos:list-backups', () => db.listBackups());
  handle('eapos:restore-backup', id => db.restoreBackup(id));
  handle('eapos:db-info', () => db.info());
  handle('eapos:sale-create', sale => db.createSale(sale));
  handle('eapos:sale-return-create', ret => db.createSaleReturn(ret));
  handle('eapos:sale-update', sale => db.updateSale(sale));
  handle('eapos:sale-void', params => db.voidSale(params));
  handle('eapos:item-remove', id => db.removeOrArchiveItem(id));
  handle('eapos:sale-hold-list', () => db.listHeldSales());
  handle('eapos:sale-hold-save', held => db.saveHeldSale(held));
  handle('eapos:sale-hold-delete', (id, reason) => db.deleteHeldSale(id, reason));
  handle('eapos:purchase-create', purchase => db.createPurchase(purchase));
  handle('eapos:purchase-return-create', ret => db.createPurchaseReturn(ret));
  handle('eapos:purchase-update', purchase => db.updatePurchase(purchase));
  handle('eapos:purchase-delete', id => db.deletePurchase(id));
  handle('eapos:profit-report-get', params => db.getDetailedProfitReport(params));
  handle('eapos:supplier-payment-create', payment => db.createSupplierPayment(payment));
  handle('eapos:customer-payment-create', payment => db.createCustomerPayment(payment));
  handle('eapos:expense-create', expense => db.createExpense(expense));
  handle('eapos:expense-update', expense => db.updateExpense(expense));
  handle('eapos:expense-void', id => db.voidExpense(id));
  handle('eapos:cash-movement-create', movement => db.createCashMovement(movement));
  handle('eapos:cash-movement-reverse', input => db.reverseCashMovement(input));
  handle('eapos:cash-count-create', record => db.createCashCount(record));
  handle('eapos:department-transfer-create', transfer => { if (authenticatedUser?.role !== 'admin') throw new Error('تحويلات خزائن الأقسام للمدير فقط'); return db.createDepartmentTransfer(transfer); });
  handle('eapos:department-opening-update', input => { if (authenticatedUser?.role !== 'admin') throw new Error('تعديل الأرصدة الافتتاحية للمدير فقط'); return db.updateDepartmentOpening(input); });
  handle('eapos:card-transaction-create', movement => db.createCardTransaction(movement));
  handle('eapos:record-upsert', (key, record) => {
    if (key === 'items' && authenticatedUser?.role !== 'admin') {
      const current = db.getItemRecord?.(record?.id);
      record = { ...record, cost: current?.cost ?? 0, avgCost: current?.avgCost ?? 0 };
    }
    return db.upsertRecord(key, record);
  });
  handle('eapos:stocktake-create', record => db.createStocktake(record));
  handle('eapos:stock-adjust', input => db.adjustStock(input));
  handle('eapos:category-delete', id => db.deleteCategory(id));
  handle('eapos:measurement-unit-delete', id => db.deleteMeasurementUnit(id));
  handle('eapos:data-reset', options => resetWithExternalBackup({
    options,
    db,
    createExternalBackup: snapshot => createExternalBackup('before-reset', true, true, snapshot)
  }));
  handle('eapos:printers-list', async () => {
    const owner=BrowserWindow.getAllWindows().find(w=>!w.isDestroyed());
    if(!owner) return [];
    const printers=await owner.webContents.getPrintersAsync();
    return printers.map(p=>({name:p.name,displayName:p.displayName,description:p.description||'',isDefault:!!p.isDefault,status:p.status}));
  });
  handle('eapos:barcode-svg', value => {
    const text=String(value||'').trim();
    if(!text) throw new Error('لا يوجد باركود لهذا الصنف');
    return bwipjs.toSVG({bcid:'code128',text,scale:2,height:12,includetext:false,padding:0});
  });
  handle('eapos:print-html', async options => {
    // Printing (and the system print dialog) can take keyboard focus away from the app; give it back if we had it.
    const hadFocus = !!(mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused());
    try {
      return await printService.printHtml({ options, BrowserWindow, tempDir: path.join(app.getPath('temp'), 'eapos-print') });
    } finally {
      if (hadFocus) focusMainWindow();
    }
  });
  handle('eapos:refocus', () => { focusMainWindow(true); return true; });
}
let mainWindow = null;
// Windows/Electron: keyboard shortcuts only reach the page while webContents owns keyboard focus. Native dialogs
// (confirm/alert, print dialog) and window switches can leave it unfocused, so restore it explicitly.
function focusMainWindow(force = false) {
  const win = mainWindow;
  if (!win || win.isDestroyed() || win.isMinimized() || !win.isVisible()) return;
  if (force) { try { win.blur(); win.focus(); } catch {} }   // known Electron workaround after native dialogs
  if (!win.webContents.isDestroyed()) win.webContents.focus();
}
function createRecoveryWindow() {
  const win = new BrowserWindow({ width: 520, height: 520, resizable: false, center: true, show: false,
    autoHideMenuBar: true, webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
  win.once('ready-to-show', () => win.show());
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'recovery.html'));
  return win;
}

function createWindow() {
  const area = screen.getPrimaryDisplay().workArea;
  const width = Math.max(320, Math.min(1440, Math.floor(area.width * 0.94)));
  const height = Math.max(300, Math.min(920, Math.floor(area.height * 0.90)));
  const win = new BrowserWindow({
    width, height, minWidth: Math.min(760, width), minHeight: Math.min(540, height),
    center: true, show: false, autoHideMenuBar: true, fullscreenable: false, resizable: true,
    backgroundColor: '#f5f7fb',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true, nodeIntegration: false, sandbox: true
    }
  });
  mainWindow = win;
  win.once('ready-to-show', () => { win.show(); focusMainWindow(); });
  win.on('focus', () => focusMainWindow());
  win.on('restore', () => focusMainWindow());
  win.webContents.on('did-finish-load', () => focusMainWindow());
  win.on('closed', () => { if (mainWindow === win) mainWindow = null; });
  win.setMenuBarVisibility(false);
  win.setAutoHideMenuBar(true);
  win.setFullScreen(false);
  win.webContents.on('before-input-event', (event, input) => {
    if (input.key === 'F11' || (input.alt && input.key === 'Enter')) event.preventDefault();
  });
  win.on('enter-full-screen', () => win.setFullScreen(false));
  win.on('close', async (event) => {
    if (isQuitting || win.__closeApproved) return;
    event.preventDefault();
    if (win.__closeDialogOpen) return;
    win.__closeDialogOpen = true;
    try {
      const answer = await dialog.showMessageBox(win, {
        type: 'question', buttons: ['إغلاق البرنامج', 'رجوع'],
        defaultId: 1, cancelId: 1, noLink: true,
        title: 'تأكيد إغلاق EaPOS',
        message: 'هل أنت متأكد أنك تريد إغلاق البرنامج؟',
        detail: 'سيحفظ البرنامج نسخة داخلية آمنة، ثم يحاول إنشاء نسخة خارجية قبل الخروج.'
      });
      if (answer.response === 0) {
        try {
          if (db && !isTrialExpiredReadOnly && db.hasState?.()) {
            db.createBackup('before-exit');
            localBackupDoneForQuit = true;
            await createExternalBackup('before-exit', true);
            externalBackupDoneForQuit = true;
          }
        }
        catch (backupError) {
          const warning = await dialog.showMessageBox(win, {
            type: 'warning', buttons: ['إغلاق بدون نسخة خارجية', 'العودة للبرنامج'],
            defaultId: 1, cancelId: 1, noLink: true, title: 'تعذر إنشاء النسخة الاحتياطية',
            message: 'لم يتم إنشاء نسخة احتياطية خارجية.',
            detail: `${backupError.message}\nالبيانات الحالية ستظل داخل الجهاز، لكن تأكد من إعداد مسار خارجي قبل إلغاء التثبيت.`
          });
          if (warning.response !== 0) return;
        }
        win.__closeApproved = true; win.close();
      }
    } finally { win.__closeDialogOpen = false; }
  });
  win.webContents.setWindowOpenHandler(({ url }) => url === 'about:blank' ? { action: 'allow' } : { action: 'deny' });
  win.webContents.on('will-navigate', (event, url) => { if (!url.startsWith('file://')) event.preventDefault(); });
  win.loadFile(path.join(__dirname, 'index.html'));
  return win;
}
// النسخة المحمية تحمل integrity.json موقّعًا. عند اكتشاف اختلاف لا نحذف البيانات
// ولا نغلق البرنامج مباشرة؛ نفعّل وضع قراءة فقط ونمنع كل العمليات المعدّلة للبيانات.
function writeIntegrityIncident(problems) {
  try {
    const dir = path.join(app.getPath('userData'), 'logs');
    fsSync.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'security-integrity.log');
    const lines = (problems || []).map(item => {
      const value = String(item).replace(/[\r\n]/g, ' ');
      const type = value.includes('غير مغطى') ? 'MANIFEST_COVERAGE_MISSING' : value.includes('توقيع') ? 'SIGNATURE_INVALID' : value.includes('مفقود') || value.includes('غير صالح') ? 'MANIFEST_INVALID' : 'FILE_HASH_MISMATCH';
      return `${new Date().toISOString()} | ${type} | ${value}`;
    });
    fsSync.appendFileSync(file, lines.join('\n') + '\n', { encoding: 'utf8', mode: 0o600 });
  } catch (error) { console.error('Could not write integrity incident log:', error.message); }
}
function verifyProtectedBuild() {
  // Every packaged customer build must carry a signed manifest. Do not trust a
  // mutable package.json flag to decide whether integrity verification is enabled.
  if (!app.isPackaged) return true;
  const integrity = require('./src/integrity.cjs');
  const keys = ['license-public-key.pem', 'license-previous-public-key.pem']
    .map(name => { try { return fsSync.readFileSync(path.join(__dirname, 'src', name), 'utf8'); } catch { return null; } })
    .filter(Boolean);
  const result = integrity.verifyIntegrity(__dirname, keys);
  if (result.ok) return true;
  integrityRestrictedMode = true;
  integrityProblems = result.problems || ['فشل غير محدد في فحص السلامة'];
  writeIntegrityIncident(integrityProblems);
  dialog.showMessageBoxSync({
    type: 'warning', buttons: ['متابعة بوضع القراءة فقط'], defaultId: 0, noLink: true,
    title: 'EaPOS — تنبيه سلامة البرنامج',
    message: 'تم اكتشاف اختلاف في ملفات البرنامج.',
    detail: 'سيعمل البرنامج بوضع القراءة فقط؛ تم إيقاف البيع والشراء والتعديل والحذف والاستعادة مؤقتًا لحماية بياناتك. لم يتم حذف قاعدة البيانات أو النسخ الاحتياطية.\n\nالملفات محل المراجعة:\n' + integrityProblems.slice(0, 10).join('\n') + '\n\nتم تسجيل الواقعة في مجلد بيانات EaPOS داخل logs\\security-integrity.log.'
  });
  return false;
}
app.whenReady().then(async () => {
  if (app.isPackaged) verifyProtectedBuild();
  // لا نشغّل أوامر الصيانة/الإزالة التلقائية في وضع الحماية؛ تبقى بيانات المستخدم كما هي.
  if (!integrityRestrictedMode && await runMaintenanceCommand()) return;
  Menu.setApplicationMenu(null);
  userDataDirectory = app.getPath('userData');
  installDirectory = app.isPackaged ? path.dirname(process.execPath) : __dirname;
  backupConfigPath = path.join(userDataDirectory, 'backup-settings.json');
  const dbPath = path.join(userDataDirectory, 'eapos.sqlite');
  if (maintenanceArgs.has('--eapos-recover-admin') && !integrityRestrictedMode) {
    db = openDatabase(dbPath, 2);
    isLicensed = true;
    ipcMain.handle('eapos:recovery-reset', async (_event, payload) => {
      const code = fsSync.readFileSync(recoveryFilePath(), 'utf8').trim();
      db.createBackup('before-password-recovery');
      const result = db.resetAdminPasswordWithRecovery({ recoveryCode: code, password: payload?.password });
      return result;
    });
    createRecoveryWindow();
    return;
  }
  registerLicenseIpc();
  let status;
  try { status = await licenseService.getStatus(); }
  catch (error) { status = { activated: false, expired: error.code === 'LICENSE_EXPIRED', machineId: licenseService.getMachineId(), error: error.message }; }
  if (status.activated) { initializeLicensedRuntime(); watchTrialExpiry(status); }
  else if (status.expired) { isTrialExpiredReadOnly = true; initializeLicensedRuntime(); }
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
}).catch(err => { console.error('EaPOS startup failed:', err); app.quit(); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
let finalQuitStarted = false;
app.on('before-quit', (event) => {
  if (!isQuitting && BrowserWindow.getAllWindows().length) {
    event.preventDefault();
    const win = BrowserWindow.getAllWindows()[0];
    if (win && !win.isDestroyed()) win.close();
    return;
  }
  if (finalQuitStarted) {
    event.preventDefault();
    return;
  }
  isQuitting = true;
  finalQuitStarted = true;
  event.preventDefault();
  if (scheduledBackupTimer) clearInterval(scheduledBackupTimer);
  (async () => {
    if (!isTrialExpiredReadOnly && db?.hasState?.()) {
      if (!localBackupDoneForQuit) {
        try { db.createBackup('before-exit'); localBackupDoneForQuit = true; }
        catch (error) { console.warn('Final local SQLite backup failed:', error.message); }
      }
      if (!externalBackupDoneForQuit) {
        try { await createExternalBackup('before-exit', true); externalBackupDoneForQuit = true; }
        catch (error) { console.warn('Final external backup failed; existing backups were preserved:', error.message); }
      }
    }
    try { db?.close(); } catch {}
    app.exit(0);
  })().catch(error => {
    console.error('EaPOS shutdown finalization failed:', error);
    try { db?.close(); } catch {}
    app.exit(1);
  });
});
