'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createLicenseService } = require('../src/license.cjs');
const { createSignedLicense, findMatchingTrustedPublicKey } = require('../tools/license-generator.cjs');

async function run() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'eapos-license-generator-'));
  try {
    const keys = crypto.generateKeyPairSync('ed25519');
    const privateKeyPem = keys.privateKey.export({ type: 'pkcs8', format: 'pem' });
    const publicKeyPem = keys.publicKey.export({ type: 'spki', format: 'pem' });
    const publicKeyPath = path.join(temp, 'public.pem');
    fs.writeFileSync(publicKeyPath, publicKeyPem, 'utf8');

    const legacyKeys = crypto.generateKeyPairSync('ed25519');
    const legacyPrivatePem = legacyKeys.privateKey.export({ type: 'pkcs8', format: 'pem' });
    const legacyPublicPem = legacyKeys.publicKey.export({ type: 'spki', format: 'pem' });
    const legacyPublicPath = path.join(temp, 'previous-public.pem');
    fs.writeFileSync(legacyPublicPath, legacyPublicPem, 'utf8');
    assert.equal(findMatchingTrustedPublicKey(legacyPrivatePem, [publicKeyPath, legacyPublicPath]), legacyPublicPem);

    const machineId = 'EP-TEST-DEVICE-0001';
    const now = Date.parse('2026-11-30T12:00:00.000Z');
    const makeService = name => createLicenseService({
      storagePath: path.join(temp, name, 'license.dat'),
      publicKeyPath,
      machineIdProvider: () => machineId,
      clock: () => now,
      protect: value => Buffer.from(value, 'utf8').toString('base64'),
      unprotect: value => Buffer.from(value, 'base64').toString('utf8')
    });

    const trial = createSignedLicense({
      customer: 'Test business',
      machineId,
      type: 'trial',
      durationDays: 14,
      privateKeyPem,
      trustedPublicKeyPem: publicKeyPem,
      now
    });
    const trialResult = await makeService('trial').activate(trial.token);
    assert.equal(trialResult.activated, true);
    assert.equal(trialResult.license.type, 'تجريبي');
    assert.equal(Date.parse(trialResult.license.expiresAt), now + 14 * 86400000);

    const perpetual = createSignedLicense({
      customer: 'Test business',
      machineId,
      type: 'perpetual',
      privateKeyPem,
      trustedPublicKeyPem: publicKeyPem,
      now
    });
    const perpetualResult = await makeService('perpetual').activate(perpetual.token);
    assert.equal(perpetualResult.license.type, 'دائم');
    assert.equal(perpetualResult.license.expiresAt, null);

    assert.throws(() => createSignedLicense({
      customer: 'Test business',
      machineId,
      durationDays: 0,
      privateKeyPem,
      trustedPublicKeyPem: publicKeyPem,
      now
    }), /duration must be an integer/);

    const otherKey = crypto.generateKeyPairSync('ed25519');
    assert.throws(() => createSignedLicense({
      customer: 'Test business',
      machineId,
      privateKeyPem: otherKey.privateKey.export({ type: 'pkcs8', format: 'pem' }),
      trustedPublicKeyPem: publicKeyPem,
      now
    }), /does not match/);

    console.log('PASS trial and perpetual licenses verify with the app public key');
    console.log('PASS license generator accepts both current and previous trusted signing keys');
    console.log('PASS invalid durations and mismatched signing keys are rejected');
    console.log('\nALL LICENSE GENERATOR TESTS PASSED');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

run().catch(error => {
  console.error('\nLICENSE GENERATOR TEST FAILURE');
  console.error(error);
  process.exitCode = 1;
});
