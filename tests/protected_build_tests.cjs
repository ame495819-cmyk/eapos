'use strict';
// يختبر خط البناء المحمي (التشويش + اختبار الكود بعد التشويش + توقيع السلامة) بدون بناء المثبّت.
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
let obfuscator;
try { obfuscator = require('javascript-obfuscator'); } catch { console.log('SKIP protected build test (javascript-obfuscator غير مثبت — شغّل npm install)'); process.exit(0); }
const B = require('../scripts/build-protected.cjs');
const keyPair = crypto.generateKeyPairSync('ed25519');
const trustedPublic = keyPair.publicKey.export({ type: 'spki', format: 'pem' });
const trustedPrivate = keyPair.privateKey.export({ type: 'pkcs8', format: 'pem' });
const otherPair = crypto.generateKeyPairSync('ed25519');
assert.equal(B.validateSigningKey(trustedPrivate, [trustedPublic]), trustedPublic);
assert.throws(() => B.validateSigningKey(otherPair.privateKey.export({ type: 'pkcs8', format: 'pem' }), [trustedPublic]), /does not match/);
console.log('PASS protected build refuses an untrusted integrity-signing key');
const root = path.resolve(__dirname, '..');
const sourcePackage = require('../package.json');
assert.equal(sourcePackage.scripts['dist:win'], 'npm run dist:protected', 'the standard Windows build must include the signed integrity manifest');
const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'eapos-stage-'));
(async () => {
  B.copyStage(root, stage);
  const before = fs.readFileSync(path.join(stage, 'src/license.cjs'), 'utf8');
  B.obfuscateStage(stage, obfuscator);
  const after = fs.readFileSync(path.join(stage, 'src/license.cjs'), 'utf8');
  assert.notEqual(after, before);
  assert.ok(!after.includes('publicLicenseInfo'), 'function names must be scrambled');
  assert.ok(!after.includes('مفتاح التفعيل غير معتمد'), 'messages must not appear in clear text');
  await B.smokeTestStage(stage);
  B.writeProtectedPackageJson(stage, root);
  const pkg = JSON.parse(fs.readFileSync(path.join(stage, 'package.json'), 'utf8'));
  assert.equal(pkg.eaposProtected, true);
  const stagedLock = JSON.parse(fs.readFileSync(path.join(stage, 'package-lock.json'), 'utf8'));
  assert.equal(pkg.devDependencies['javascript-obfuscator'], stagedLock.packages[''].devDependencies['javascript-obfuscator'],
    'protected build manifest must remain synchronized with package-lock for npm ci');
  assert.equal(pkg.build.electronFuses.runAsNode, false);
  assert(pkg.build.asarUnpack.includes('**/*.node'), 'native N-API binaries must be unpacked from ASAR');
  assert.equal(pkg.build.electronFuses.enableEmbeddedAsarIntegrityValidation, true);
  assert.ok(pkg.build.files.includes('integrity.json') && pkg.build.files.includes('print-designer.js'));
assert.notEqual(pkg.build.forceCodeSigning, true, 'QA builds may run without a production certificate');
B.writeProtectedPackageJson(stage, root, { forceCodeSigning: true });
const releasePkg = JSON.parse(fs.readFileSync(path.join(stage, 'package.json'), 'utf8'));
assert.equal(releasePkg.build.forceCodeSigning, true, 'customer release builds must require Authenticode signing');
  assert.ok(!B.OBFUSCATE.includes('package.json'));
  const manifest = require('../src/integrity.cjs').buildManifest(stage);
  assert.ok(!Object.hasOwn(manifest.files, 'package.json'), 'package metadata must not be hash-protected');
  assert.ok(!fs.existsSync(path.join(stage, 'tools')), 'generator/private-key tools must never be staged');
  assert.ok(!fs.readdirSync(stage).some(f => /\.pem$/.test(f)));
  console.log('PASS protected build pipeline: obfuscation works, license still functions, no key tooling shipped');
})().catch(e => { console.error(e); process.exit(1); });
