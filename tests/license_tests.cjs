'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { createLicenseService } = require('../src/license.cjs');

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'eapos-license-test-'));
const keys = crypto.generateKeyPairSync('ed25519');
const legacyKeys = crypto.generateKeyPairSync('ed25519');
const previousPublicKeyPath = path.join(temp, 'previous-public.pem');
fs.writeFileSync(previousPublicKeyPath, legacyKeys.publicKey.export({ type: 'spki', format: 'pem' }));
const publicKeyPath = path.join(temp, 'public.pem');
fs.writeFileSync(publicKeyPath, keys.publicKey.export({
  type: 'spki',
  format: 'pem'
}));

const machineA = 'EP-AAAAAAAAAAAAAAAAAAAAAAAA';
const machineB = 'EP-BBBBBBBBBBBBBBBBBBBBBBBB';
let now = Date.parse('2026-11-29T12:00:00.000Z');

function makeService(name, machineId = machineA) {
  const storagePath = path.join(temp, name, 'license.dat');
  return createLicenseService({
    storagePath,
    publicKeyPath,
    previousPublicKeyPath,
    machineIdProvider: () => machineId,
    clock: () => now,
    protect: value => Buffer.from(value, 'utf8').toString('base64'),
    unprotect: value => Buffer.from(value, 'base64').toString('utf8')
  });
}

function token(payload, privateKey = keys.privateKey) {
  const bytes = Buffer.from(JSON.stringify(payload), 'utf8');
  const signature = crypto.sign(null, bytes, privateKey);
  return bytes.toString('base64url') + '.' + signature.toString('base64url');
}

function payload(overrides = {}) {
  return {
    product: 'EaPOS',
    version: 1,
    licenseId: 'TEST-' + crypto.randomUUID(),
    customer: 'عميل اختبار',
    machineId: machineA,
    type: 'trial',
    issuedAt: new Date(now - 1000).toISOString(),
    durationDays: 10,
    ...overrides
  };
}

async function rejectsCode(fn, code) {
  await assert.rejects(fn, error => error.code === code);
}

async function run() {
  // Missing license must never be treated as activated.
  const empty = makeService('empty');
  const emptyStatus = await empty.getStatus();
  assert.equal(emptyStatus.activated, false);
  console.log('PASS missing license is not activated');

  // Valid trial starts at first activation, not at issue date.
  const trial = makeService('trial');
  const trialToken = token(payload({
    issuedAt: new Date(now - 30 * 86400000).toISOString(),
    durationDays: 10
  }));
  const activated = await trial.activate(trialToken);
  assert.equal(activated.activated, true);
  assert.equal(activated.license.type, 'تجريبي');
  assert.equal(
    Date.parse(activated.license.expiresAt),
    now + 10 * 86400000
  );
  console.log('PASS trial starts at first successful activation');

  // Stored license survives service recreation.
  const trialAgain = makeService('trial');
  const status = await trialAgain.getStatus();
  assert.equal(status.activated, true);
  assert.equal(status.license.licenseId, activated.license.licenseId);
  console.log('PASS stored activation survives service recreation');

  // Previous release signing key remains trusted for already-issued customer licenses.
  const legacy = makeService('legacy-key');
  const legacyResult = await legacy.activate(token(payload(), legacyKeys.privateKey));
  assert.equal(legacyResult.activated, true);
  console.log('PASS previous public key remains trusted after signing-key rotation');

  // A current trial can be upgraded to a valid perpetual license, but not replaced by another trial.
  await rejectsCode(
    () => trialAgain.activate(token(payload({ durationDays: 30 }))),
    'LICENSE_ALREADY_ACTIVE'
  );
  const upgraded = await trialAgain.activate(token(payload({ type: 'perpetual', durationDays: undefined })));
  assert.equal(upgraded.activated, true);
  assert.equal(upgraded.license.type, 'دائم');
  assert.equal((await trialAgain.getStatus()).license.type, 'دائم');
  console.log('PASS active trial upgrades to perpetual and rejects trial replacement');

  // Device binding.
  const otherDevice = makeService('other-device', machineB);
  await assert.rejects(
    () => otherDevice.activate(trialToken),
    error => error instanceof Error && error.message.includes('جهاز آخر')
  );
  console.log('PASS wrong device rejected');

  // Tampering and malformed tokens.
  const tampered = trialToken.slice(0, -2) + 'aa';
  await assert.rejects(() => makeService('tampered').activate(tampered));
  await assert.rejects(() => makeService('malformed').activate('not-a-token'));
  console.log('PASS tampered and malformed tokens rejected');

  // Invalid duration.
  await assert.rejects(() => makeService('bad-duration').activate(
    token(payload({ durationDays: 0 }))
  ));
  await assert.rejects(() => makeService('bad-duration-large').activate(
    token(payload({ durationDays: 99999 }))
  ));
  console.log('PASS invalid trial durations rejected');

  // Unknown license type.
  await assert.rejects(() => makeService('bad-type').activate(
    token(payload({ type: 'unknown', durationDays: undefined }))
  ));
  console.log('PASS unknown license type rejected');

  // Perpetual license.
  const perpetual = makeService('perpetual');
  const perpetualResult = await perpetual.activate(token(payload({
    type: 'perpetual',
    durationDays: undefined
  })));
  assert.equal(perpetualResult.license.type, 'دائم');
  assert.equal(perpetualResult.license.expiresAt, null);
  console.log('PASS perpetual license has no expiry');

  // Expiration.
  const expiring = makeService('expiring');
  await expiring.activate(token(payload({ durationDays: 1 })));
  now += 24 * 60 * 60 * 1000;
  await rejectsCode(() => expiring.getStatus(), 'LICENSE_EXPIRED');
  console.log('PASS expired trial rejected');

  // Clock rollback after a successful status check.
  now = Date.parse('2026-11-29T12:00:00.000Z');
  const rollback = makeService('rollback');
  await rollback.activate(token(payload({ type: 'perpetual', durationDays: undefined })));
  now += 60 * 60 * 1000;
  await rollback.getStatus();
  now -= 60 * 60 * 1000;
  await rejectsCode(() => rollback.getStatus(), 'LICENSE_CLOCK_ROLLBACK');
  console.log('PASS clock rollback detected');

  // Corrupt storage must not be accepted.
  const corrupt = makeService('corrupt');
  fs.mkdirSync(path.dirname(corrupt.licensePath()), { recursive: true });
  fs.writeFileSync(corrupt.licensePath(), '{broken');
  await assert.rejects(() => corrupt.getStatus());
  console.log('PASS corrupt stored license rejected');

  // Invalid signature from a different private key.
  const otherKeys = crypto.generateKeyPairSync('ed25519');
  const invalidSignature = token(payload(), otherKeys.privateKey);
  await assert.rejects(() => makeService('bad-signature').activate(invalidSignature));
  console.log('PASS invalid signature rejected');

  console.log('\nALL LICENSE TESTS PASSED');
}

run().catch(error => {
  console.error('\nLICENSE TEST FAILURE');
  console.error(error);
  process.exitCode = 1;
});

