'use strict';
const assert = require('node:assert/strict');
const { app } = require('electron');

app.whenReady().then(() => {
  const Database = require('better-sqlite3');
  const db = new Database(':memory:');
  try {
    db.exec('CREATE TABLE smoke (value INTEGER NOT NULL)');
    db.prepare('INSERT INTO smoke (value) VALUES (?)').run(45);
    const row = db.prepare('SELECT value FROM smoke').get();
    assert.equal(row.value, 45);
    console.log('PASS better-sqlite3 N-API binary loads inside Electron main process');
  } finally {
    db.close();
  }
  app.exit(0);
}).catch(error => {
  console.error('FAIL Electron SQLite N-API smoke test:', error);
  app.exit(1);
});
