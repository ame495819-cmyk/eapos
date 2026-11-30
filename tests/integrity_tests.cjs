'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
const I = require('../src/integrity.cjs');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'eapos-int-'));
fs.mkdirSync(path.join(root, 'src'));
const keys = crypto.generateKeyPairSync('ed25519');
const pub = keys.publicKey.export({ type: 'spki', format: 'pem' }), priv = keys.privateKey.export({ type: 'pkcs8', format: 'pem' });
for (const f of I.PROTECTED_FILES) fs.writeFileSync(path.join(root, f), 'content of ' + f);
const write = () => fs.writeFileSync(path.join(root, I.MANIFEST), JSON.stringify(I.signManifest(I.buildManifest(root), priv)));
write();
assert.equal(I.verifyIntegrity(root, [pub]).ok, true);
// tampering with a file is detected
fs.appendFileSync(path.join(root, 'src/license.cjs'), '\nreturn true;');
let r = I.verifyIntegrity(root, [pub]); assert.equal(r.ok, false); assert.equal(r.restricted, true); assert.deepEqual(r.problems, ['src/license.cjs']);
// Non-executable package metadata is intentionally not part of the signed runtime manifest.
write();
fs.writeFileSync(path.join(root, 'package.json'), '{\"builderNormalized\":true}');
assert.equal(I.verifyIntegrity(root, [pub]).ok, true);
// replacing the public key file is detected too
write(); fs.writeFileSync(path.join(root, 'src/license-public-key.pem'), 'attacker key');
assert.deepEqual(I.verifyIntegrity(root, [pub]).problems, ['src/license-public-key.pem']);
// a re-signed manifest from another key is rejected
write(); const evil = crypto.generateKeyPairSync('ed25519');
fs.writeFileSync(path.join(root, I.MANIFEST), JSON.stringify(I.signManifest(I.buildManifest(root), evil.privateKey.export({ type: 'pkcs8', format: 'pem' }))));
assert.equal(I.verifyIntegrity(root, [pub]).ok, false);
// dropping a critical file from the manifest is rejected
write(); const m = JSON.parse(fs.readFileSync(path.join(root, I.MANIFEST), 'utf8')); delete m.files['src/license.cjs'];
fs.writeFileSync(path.join(root, I.MANIFEST), JSON.stringify(I.signManifest({ version: 1, files: m.files }, priv)));
assert.equal(I.verifyIntegrity(root, [pub]).ok, false);
// missing manifest
fs.unlinkSync(path.join(root, I.MANIFEST)); assert.equal(I.verifyIntegrity(root, [pub]).ok, false);
console.log('PASS integrity manifest: package metadata ignored; runtime tamper, key swap, forged manifest, missing file detected');
