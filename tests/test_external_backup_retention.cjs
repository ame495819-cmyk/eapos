'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const backups = require('../src/external-backups.cjs');
(async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'eapos-external-backups-'));
  try {
    if (process.platform === 'win32') {
      const nonSystemDrive = ['D:', 'E:', 'F:'].find(root => fsSync.existsSync(root + path.sep));
      const nonSystemRoot = nonSystemDrive ? nonSystemDrive + path.sep : null;
      const systemRoot = path.parse(process.env.SystemRoot || 'C:\\Windows').root;
      if (nonSystemRoot) {
        const userDataDirectory = path.join(nonSystemRoot, 'EaPOS-CI-Test', 'user-data');
        const installDirectory = path.join(nonSystemRoot, 'EaPOS-CI-Test', 'install');
        await assert.rejects(() => backups.setDirectory({
          directory: path.join(userDataDirectory, 'EaPOS_Backups'),
          configPath: path.join(nonSystemRoot, 'EaPOS-CI-Test', 'backup-settings.json'),
          userDataDirectory, installDirectory
        }), /خارج مجلد بيانات البرنامج/, 'external backups cannot be placed inside application user data');
        await assert.rejects(() => backups.setDirectory({
          directory: path.join(installDirectory, 'Backups'),
          configPath: path.join(nonSystemRoot, 'EaPOS-CI-Test', 'backup-settings.json'),
          userDataDirectory, installDirectory
        }), /خارج مجلد تثبيت البرنامج/, 'external backups cannot be placed inside the install directory');
      }
      await assert.rejects(() => backups.setDirectory({
        directory: path.join(systemRoot, 'EaPOS_Backups'),
        configPath: path.join(directory, 'backup-settings.json'),
        userDataDirectory: path.join(nonSystemRoot || systemRoot, 'user-data'),
        installDirectory: path.join(nonSystemRoot || systemRoot, 'install')
      }), /قرص غير C/, 'external backups must not be stored on the system drive');
    }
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
    // A corrupted newer file must not displace an older healthy recovery point.
    await fs.writeFile(path.join(directory, list[0].name), '{"corrupt":true}', 'utf8');
    state.settings.sequence = 5;
    await backups.createBackup({ directory, state, appVersion: '1.4.36', reason: 'after-corruption', force: true });
    const afterCorruption = await backups.listBackups(directory);
    assert.equal(afterCorruption.length, 2, 'rotation keeps two checksum-valid recovery points');
    for (const item of afterCorruption) {
      const verified = await backups.readBackup({ directory, name: item.name });
      assert.equal(verified.format, 'EaPOS-External-Backup');
    }
    // Reset/restore backups marked keep are still subject to the same two-file cap.
    for (let i = 0; i < 3; i++) {
      state.settings.sequence = 10 + i;
      await backups.createBackup({ directory, state, appVersion: '1.4.36', reason: 'before-reset', force: true, keepAll: true });
    }
    const afterProtected = await backups.listBackups(directory);
    assert.equal(afterProtected.length, 2, 'even protected reset copies obey the last-two retention policy');
    for (const item of afterProtected) {
      const verified = await backups.readBackup({ directory, name: item.name });
      assert.equal(verified.format, 'EaPOS-External-Backup');
    }
    console.log('PASS external backup retention keeps last 2 checksum-verified copies for all reasons, including reset backups');
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
