'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const backups = require('../src/external-backups.cjs');
(async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'eapos-external-backups-'));
  try {
    const state = { items: [], sales: [], settings: {}, categories: [] };
    for (let i = 0; i < 4; i++) {
      state.settings.sequence = i;
      await backups.createBackup({ directory, state, appVersion: '1.4.26', reason: 'test', force: true });
      await new Promise(resolve => setTimeout(resolve, 15));
    }
    const list = await backups.listBackups(directory);
    assert.equal(list.length, 2, `expected last 2 external backups, got ${list.length}`);
    for (const item of list) {
      const verified = await backups.readBackup({ directory, name: item.name });
      assert.equal(verified.format, 'EaPOS-External-Backup');
    }
    console.log('PASS external backup retention keeps last 2 verified copies');
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
