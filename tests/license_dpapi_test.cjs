const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createLicenseService } = require('../src/license.cjs');

async function run() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eapos-dpapi-test-'));

  try {
    const keys = crypto.generateKeyPairSync('ed25519');
    const publicKeyPath = path.join(tempDir, 'test-public.pem');
    const storagePath = path.join(tempDir, 'license.dat');

    fs.writeFileSync(
      publicKeyPath,
      keys.publicKey.export({ type: 'spki', format: 'pem' }),
      'utf8'
    );

    const machineId = 'EP-DPAPI-TEST-DEVICE';
    const payload = {
      product: 'EaPOS',
      version: 1,
      licenseId: 'DPAPI-TEST-' + crypto.randomUUID(),
      customer: 'DPAPI Test Customer',
      machineId,
      type: 'perpetual',
      issuedAt: new Date().toISOString()
    };

    const bytes = Buffer.from(JSON.stringify(payload), 'utf8');
    const signature = crypto.sign(null, bytes, keys.privateKey);
    const token = bytes.toString('base64url') + '.' + signature.toString('base64url');

    const options = {
      storagePath,
      publicKeyPath,
      machineIdProvider: () => machineId
    };

    console.log('STEP 1: Activating with Windows DPAPI...');
    const firstService = createLicenseService(options);
    const activation = await firstService.activate(token);

    assert.equal(activation.activated, true);
    assert.ok(fs.existsSync(storagePath));
    console.log('PASS activation stored');

    console.log('STEP 2: Checking encrypted storage...');
    const storedBytes = fs.readFileSync(storagePath);
    const storedText = storedBytes.toString('utf8');

    assert.equal(storedText.includes(token), false);
    assert.equal(storedText.includes(payload.customer), false);
    console.log('PASS license data is not stored as plaintext');

    console.log('STEP 3: Reading with the same service...');
    const firstStatus = await firstService.getStatus();
    assert.equal(firstStatus.activated, true);
    console.log('PASS DPAPI decrypt works');

    console.log('STEP 4: Recreating service and reading again...');
    const secondService = createLicenseService(options);
    const secondStatus = await secondService.getStatus();

    assert.equal(secondStatus.activated, true);
    assert.equal(secondStatus.license.type, 'دائم');
    console.log('PASS activation survives service recreation');

    console.log('\nALL WINDOWS DPAPI TESTS PASSED');
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

run().catch(error => {
  console.error('\nWINDOWS DPAPI TEST FAILURE');
  console.error(error);
  process.exitCode = 1;
});
