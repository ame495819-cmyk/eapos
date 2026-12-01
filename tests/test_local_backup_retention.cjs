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
  const Driver = process.env.EAPOS_USE_NODE_SQLITE === '1'
    ? require('node:sqlite').DatabaseSync
    : require('better-sqlite3');
  const legacyDb = new Driver(databaseFile);
  legacyDb.prepare('INSERT INTO auto_backups(created_at,payload,checksum) VALUES(?,?,?)')
    .run(new Date().toISOString(), '{}', 'legacy-checksum');
  legacyDb.close();
  for (let i = 0; i < 6; i++) {
    db.createBackup(i % 2 ? 'before-reset' : 'scheduled');
    if (i === 0) {
      const verifyLegacyCleanup = new Driver(databaseFile);
      try {
        assert.equal(verifyLegacyCleanup.prepare('SELECT COUNT(*) AS n FROM auto_backups').get().n, 0,
          'legacy JSON backup rows are removed only after a verified SQLite file backup is created');
      } finally { verifyLegacyCleanup.close(); }
    }
  }
  const backupDir = path.join(dir, 'auto-backups');
  const files = fs.readdirSync(backupDir).filter(name => /^eapos-\d{13}.*\.sqlite$/.test(name));
  assert.equal(files.length, 2, 'scheduled and reset backups share the same two-file retention limit');
  const corruptName = files.reduce((a, b) => Number(a.match(/^eapos-(\d{13})/)[1]) < Number(b.match(/^eapos-(\d{13})/)[1]) ? a : b);
  fs.writeFileSync(path.join(backupDir, corruptName), 'corrupt local backup');
  db.createBackup('after-corruption');
  const afterCorruption = fs.readdirSync(backupDir).filter(name => /^eapos-\d{13}.*\.sqlite$/.test(name));
  assert.equal(afterCorruption.length, 2, 'corrupt local copies are pruned after a verified replacement exists');
  assert(!afterCorruption.includes(corruptName), 'a damaged local recovery point cannot displace a healthy backup');
  const olderId = Math.min(...afterCorruption.map(name => Number(name.match(/^eapos-(\d{13})/)[1])));
  db.createBackup('before-restore', olderId);
  const afterProtectedRestore = fs.readdirSync(backupDir).filter(name => /^eapos-\d{13}.*\.sqlite$/.test(name));
  assert.equal(afterProtectedRestore.length, 2, 'protecting an older restore source must not create a third backup');
  assert(afterProtectedRestore.some(name => Number(name.match(/^eapos-(\d{13})/)[1]) === olderId),
    'the selected restore source remains available until restore completes');
  for (const name of afterProtectedRestore) {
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
