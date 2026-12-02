'use strict';
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
if (process.env.EAPOS_USE_NODE_SQLITE !== '0') process.env.EAPOS_USE_NODE_SQLITE = '1';
else delete process.env.EAPOS_USE_NODE_SQLITE;
const tests = ['test_financial_calculations.cjs','test_ledger_immutability.cjs','test_cashbox_reconciliation.cjs','test_void.js','test_units.js','test_auth_users.js','dbg2.js','test_measurement_units.js','test_reset.js','test_reset_large.cjs','test_departments.js','test_department_transfers.cjs','test_external_backup_retention.cjs','test_local_backup_retention.cjs','test_cash_movement_reversal.cjs','test_party_archive_guards.cjs','static_ui_test.cjs'];
if (process.env.EAPOS_ORIGINAL_DIR || fs.existsSync(path.resolve(__dirname,'../../original','src','database.cjs'))) tests.push('test_all.js');
let failed = 0;
for (const file of tests) {
  console.log(`\n===== ${file} =====`);
  const r = spawnSync(process.execPath, [path.join(__dirname,file)], { stdio:'inherit', env:process.env });
  if (r.status !== 0) failed++;
}
if (failed) { console.error(`\n${failed} database test(s) failed.`); process.exit(1); }
console.log('\nAll configured EaPOS database tests passed.');
