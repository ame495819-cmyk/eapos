'use strict';

const assert = require('node:assert/strict');
const { resetWithExternalBackup } = require('../src/reset-coordinator.cjs');

const options = { scope: 'all', confirm: 'تصفير' };
function fixture() {
  const calls = { reset: 0, backup: 0 };
  const db = {
    loadState: () => ({ items: [{ id: '1' }] }),
    resetData: () => { calls.reset += 1; return { reset: true }; }
  };
  return { calls, db };
}

(async () => {
  {
    const { calls, db } = fixture();
    const result = await resetWithExternalBackup({
      options, db, createExternalBackup: async snapshot => {
        calls.backup += 1;
        assert.equal(snapshot.items.length, 1);
      }
    });
    assert.equal(result.reset, true);
    assert.equal(result.externalBackup, 'done');
    assert.deepEqual(calls, { reset: 1, backup: 1 });
  }
  {
    const { calls, db } = fixture();
    await assert.rejects(
      () => resetWithExternalBackup({ options, db, createExternalBackup: async () => { calls.backup += 1; throw new Error('disk unavailable'); } }),
      /لم يتم تصفير أي بيانات/
    );
    assert.equal(calls.reset, 0);
  }
  {
    const { calls, db } = fixture();
    await assert.rejects(
      () => resetWithExternalBackup({ options, db, timeoutMs: 5, createExternalBackup: () => { calls.backup += 1; return new Promise(() => {}); } }),
      /لم يتم تصفير أي بيانات/
    );
    assert.equal(calls.reset, 0);
  }
  {
    const { calls, db } = fixture();
    await assert.rejects(
      () => resetWithExternalBackup({ options: { ...options, scope: 'unknown' }, db, createExternalBackup: async () => { calls.backup += 1; } }),
      /نطاق التصفير/
    );
    assert.deepEqual(calls, { reset: 0, backup: 0 });
  }
  console.log('PASS destructive reset only runs after external backup succeeds');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
