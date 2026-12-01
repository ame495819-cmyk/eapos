'use strict';
if (process.env.CI !== 'true' || process.platform !== 'win32') {
  throw new Error('This helper is restricted to the ephemeral Windows CI runner.');
}
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { createKeyStore } = require('../tools/license-tool.cjs');

const pair = crypto.generateKeyPairSync('ed25519');
const publicPem = pair.publicKey.export({ type: 'spki', format: 'pem' });
const privatePem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' });
fs.writeFileSync(path.join(__dirname, '..', 'src', 'license-public-key.pem'), publicPem, 'utf8');

const store = createKeyStore();
store.reset();
store.save(privatePem);
if (store.load() !== privatePem) throw new Error('DPAPI round-trip failed for the ephemeral CI signing key');
console.log('PASS ephemeral Ed25519 key stored with Windows DPAPI for protected-installer acceptance');
