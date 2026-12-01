'use strict';
const { contextBridge, ipcRenderer } = require('electron');

// Serialize every database mutation at the renderer boundary. This prevents a
// legacy full-state save from racing a transactional sale/purchase operation.
let writeQueue = Promise.resolve();
const invoke = channel => (...args) => ipcRenderer.invoke(channel, ...args);
const queuedInvoke = channel => (...args) => {
  const task = writeQueue.then(() => ipcRenderer.invoke(channel, ...args));
  writeQueue = task.catch(() => undefined);
  return task;
};
const afterWrites = channel => async (...args) => {
  await writeQueue;
  return ipcRenderer.invoke(channel, ...args);
};

contextBridge.exposeInMainWorld('eaposNative', Object.freeze({
  getLicenseStatus: invoke('eapos:license-status'),
  activateLicense: invoke('eapos:license-activate'),
  loadState: afterWrites('eapos:load-state'),
  saveState: queuedInvoke('eapos:save-state'),
  importState: queuedInvoke('eapos:import-state'),
  saveSettings: queuedInvoke('eapos:save-settings'),
  getBackupState: invoke('eapos:backup-state'),
  openBackupDirectory: invoke('eapos:open-backup-directory'),
  openWhatsApp: invoke('eapos:open-whatsapp'),
  chooseBackupDirectory: invoke('eapos:choose-backup-directory'),
  createExternalBackup: afterWrites('eapos:create-external-backup'),
  restoreExternalBackup: afterWrites('eapos:restore-external-backup'),
  listBackups: afterWrites('eapos:list-backups'),
  restoreBackup: afterWrites('eapos:restore-backup'),
  getInfo: afterWrites('eapos:db-info'),
  createSale: queuedInvoke('eapos:sale-create'),
  listHeldSales: afterWrites('eapos:sale-hold-list'),
  saveHeldSale: queuedInvoke('eapos:sale-hold-save'),
  deleteHeldSale: queuedInvoke('eapos:sale-hold-delete'),
  createSaleReturn: queuedInvoke('eapos:sale-return-create'),
  updateSale: queuedInvoke('eapos:sale-update'),
  voidSale: queuedInvoke('eapos:sale-void'),
  removeOrArchiveItem: queuedInvoke('eapos:item-remove'),
  createPurchase: queuedInvoke('eapos:purchase-create'),
  createPurchaseReturn: queuedInvoke('eapos:purchase-return-create'),
  updatePurchase: queuedInvoke('eapos:purchase-update'),
  deletePurchase: queuedInvoke('eapos:purchase-delete'),
  getDetailedProfitReport: afterWrites('eapos:profit-report-get'),
  createSupplierPayment: queuedInvoke('eapos:supplier-payment-create'),
  createCustomerPayment: queuedInvoke('eapos:customer-payment-create'),
  createExpense: queuedInvoke('eapos:expense-create'),
  updateExpense: queuedInvoke('eapos:expense-update'),
  voidExpense: queuedInvoke('eapos:expense-void'),
  createCashMovement: queuedInvoke('eapos:cash-movement-create'),
  reverseCashMovement: queuedInvoke('eapos:cash-movement-reverse'),
  createCashCount: queuedInvoke('eapos:cash-count-create'),
  createDepartmentTransfer: queuedInvoke('eapos:department-transfer-create'),
  updateDepartmentOpening: queuedInvoke('eapos:department-opening-update'),
  createCardTransaction: queuedInvoke('eapos:card-transaction-create'),
  upsertRecord: queuedInvoke('eapos:record-upsert'),
  createStocktake: queuedInvoke('eapos:stocktake-create'),
  adjustStock: queuedInvoke('eapos:stock-adjust'),
  deleteCategory: queuedInvoke('eapos:category-delete'),
  deleteMeasurementUnit: queuedInvoke('eapos:measurement-unit-delete'),
  resetData: queuedInvoke('eapos:data-reset'),
  getAuthStatus: invoke('eapos:auth-status'),
  getAdminCredentials: invoke('eapos:auth-credentials'),
  recoverAdminPassword: invoke('eapos:recovery-reset'),
  setupAdmin: invoke('eapos:auth-setup'),
  authenticateUser: invoke('eapos:auth-user'),
  updateAdminCredentials: invoke('eapos:auth-update-credentials'),
  logout: invoke('eapos:logout'),
  listPrinters: invoke('eapos:printers-list'),
  generateBarcodeSvg: invoke('eapos:barcode-svg'),
  printHtml: invoke('eapos:print-html'),
  refocus: invoke('eapos:refocus')
}));
