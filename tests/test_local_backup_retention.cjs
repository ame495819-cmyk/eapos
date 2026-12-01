'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase } = require('../src/database.cjs');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eapos-local-backup-retention-'));
const databaseFile = path.join(dir, 'eapos.sqlite');
const db = openDatabase(databaseFile, 2);
try {
  db.saveState({
    settings: {}, items: [], sales: [], purchases: [], salesReturns: [], purchaseReturns: [],
    expenses: [], customers: [], suppliers: [], supplierPayments: [], customerPayments: [],
    cashMovements: [], cardTransactions: [], stockMovements: [], stocktakes: [], auditLog: [],
    shifts: [], customerCredits: [], supplierCredits: [], quotations: [], maintenance: [],
    technicians: [], users: [], measurementUnits: [], voidedSales: []
  });
  for (let i = 0; i < 6; i++) {
    db.createBackup(i % 2 ? 'before-reset' : 'scheduled');
  }
  const backupDir = path.join(dir, 'auto-backups');
  const files = fs.readdirSync(backupDir).filter(name => /^eapos-\d{13}.*\.sqlite$/.test(name));
  assert.equal(files.length, 2, 'scheduled and reset backups share the same two-file retention limit');

  const Driver = process.env.EAPOS_USE_NODE_SQLITE === '1'
    ? require('node:sqlite').DatabaseSync
    : require('better-sqlite3');
  for (const name of files) {
    const backup = new Driver(path.join(backupDir, name));
    try {
      const check = backup.prepare('PRAGMA quick_check').get();
      assert.equal(Object.values(check)[0], 'ok', 'every retained local backup passes SQLite quick_check');
      assert(backup.prepare('SELECT 1 AS ok FROM app_state WHERE id=1').get());
    } finally { backup.close(); }
  }
  console.log('PASS local backup retention keeps only the newest two verified files across scheduled and reset backups');
} finally {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
