'use strict';
// v1.4.40: Windows calls (reg.exe / powershell.exe) must run once, not on every license check.
const assert = require('node:assert/strict');
const cp = require('node:child_process');
let calls = 0;
const original = cp.execFileSync;
cp.execFileSync = (cmd, args, opts) => {
  calls++;
  if (cmd === 'reg.exe') return '    MachineGuid    REG_SZ    ABCDEF-1234\r\n';
  const input = opts && opts.input ? Buffer.from(opts.input).toString('utf8') : '';
  return input; // identity "DPAPI": returns the same base64 text
};
const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
Object.defineProperty(process, 'platform', { value: 'win32' });
try {
  delete require.cache[require.resolve('../src/license.cjs')];
  const lic = require('../src/license.cjs');
  const a = lic.getMachineId(), b = lic.getMachineId(), c = lic.getMachineId();
  assert.equal(a, b); assert.equal(b, c);
  assert.equal(calls, 1, 'machine id must be read from Windows once');
  console.log('PASS machine id read once');
} finally {
  cp.execFileSync = original;
  Object.defineProperty(process, 'platform', realPlatform);
}
