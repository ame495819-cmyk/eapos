'use strict';
// بناء نسخة العميل المحمية:  npm run dist:protected
//  1) نسخة مؤقتة من المصدر  2) تشويش ملفات العملية الرئيسية (الرخصة والفحص)  3) توقيع integrity.json بالمفتاح الخاص المحفوظ
//  4) تثبيت الاعتماديات وبناء المثبّت مع Electron Fuses (منع تشغيل Node/inspector وفحص سلامة asar).
// المفتاح الخاص لا يدخل المثبّت أبدًا؛ يُقرأ من مخزن الأداة (DPAPI) وقت البناء فقط.
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const integrity = require('../src/integrity.cjs');
const { createSignedLicense, findMatchingTrustedPublicKey } = require('../tools/license-generator.cjs');
const { verifyToken } = require('../src/license.cjs');

const ROOT = path.resolve(__dirname, '..');
const COPY = ['index.html', 'recovery.html', 'main.cjs', 'preload.cjs', 'eapos-pro-update.js', 'print-designer.js', 'package.json', 'package-lock.json', 'EaPOS_Recovery.bat', 'RECOVERY_INSTRUCTIONS.txt'];
// main.cjs / preload.cjs تُترك مقروءة (لا يمكن اختبارها بدون Electron) لكنها مغطاة بفحص السلامة وبـ asar integrity.
const OBFUSCATE = ['src/license.cjs', 'src/integrity.cjs'];

// Refuse to produce an installer whose integrity manifest would be signed by a key
// that the shipped application does not trust.
function validateSigningKey(privateKeyPem, publicKeyPaths = [
  path.join(ROOT, 'src/license-public-key.pem'),
  path.join(ROOT, 'src/license-previous-public-key.pem')
]) {
  const trustedPublicKeyPem = findMatchingTrustedPublicKey(privateKeyPem, publicKeyPaths);
  const machineId = 'EP-' + crypto.randomBytes(12).toString('hex').toUpperCase();
  const issued = createSignedLicense({
    customer: 'EaPOS release key verification',
    machineId,
    type: 'trial',
    durationDays: 1,
    privateKeyPem,
    trustedPublicKeyPem
  });
  const verified = verifyToken(issued.token, machineId, Date.now(), trustedPublicKeyPem);
  if (verified.customer !== issued.payload.customer || verified.type !== 'trial') {
    throw new Error('The production signing key failed the license issue/verification round-trip.');
  }
  return trustedPublicKeyPem;
}
const OBF_OPTIONS = {
  target: 'node', compact: true, simplify: true, sourceMap: false,
  controlFlowFlattening: false, deadCodeInjection: false, selfDefending: false, debugProtection: false,
  renameGlobals: true, transformObjectKeys: false, splitStrings: false, unicodeEscapeSequence: false,
  identifierNamesGenerator: 'hexadecimal',
  stringArray: true, stringArrayThreshold: 0.75, stringArrayEncoding: ['base64'], stringArrayRotate: true, stringArrayShuffle: true
};

function copyStage(root, stage) {
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(path.join(stage, 'src'), { recursive: true });
  for (const f of COPY) if (fs.existsSync(path.join(root, f))) fs.copyFileSync(path.join(root, f), path.join(stage, f));
  for (const f of fs.readdirSync(path.join(root, 'src'))) {
    if (/\.(bak|log)$/.test(f) || /\.before-/.test(f)) continue;
    fs.copyFileSync(path.join(root, 'src', f), path.join(stage, 'src', f));
  }
}

function obfuscateStage(stage, obfuscator) {
  for (const rel of OBFUSCATE) {
    const file = path.join(stage, rel);
    if (!fs.existsSync(file)) continue;
    const code = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    fs.writeFileSync(file, obfuscator.obfuscate(code, OBF_OPTIONS).getObfuscatedCode(), 'utf8');
  }
}

// يتأكد أن الكود بعد التشويش ما زال يعمل: توقيع/تحقق ترخيص حقيقي + فحص السلامة.
async function smokeTestStage(stage) {
  const crypto = require('node:crypto');
  const os = require('node:os');
  for (const rel of OBFUSCATE) {
    const r = spawnSync(process.execPath, ['--check', path.join(stage, rel)], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`خطأ تركيب بعد التشويش في ${rel}: ${r.stderr}`);
  }
  const { createLicenseService } = require(path.join(stage, 'src/license.cjs'));
  const I = require(path.join(stage, 'src/integrity.cjs'));
  const keys = crypto.generateKeyPairSync('ed25519');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eapos-smoke-'));
  const pubPath = path.join(tmp, 'pub.pem');
  fs.writeFileSync(pubPath, keys.publicKey.export({ type: 'spki', format: 'pem' }));
  const machine = 'EP-0123456789ABCDEF01234567';
  const payload = { version: 1, product: 'EaPOS', licenseId: 'smoke', customer: 'اختبار', machineId: machine, issuedAt: new Date(Date.now() - 1000).toISOString(), type: 'trial', durationDays: 2 };
  const bytes = Buffer.from(JSON.stringify(payload));
  const token = bytes.toString('base64url') + '.' + crypto.sign(null, bytes, keys.privateKey).toString('base64url');
  const svc = createLicenseService({ storagePath: path.join(tmp, 'l.dat'), publicKeyPath: pubPath, machineIdProvider: () => machine,
    protect: v => Buffer.from(v).toString('base64'), unprotect: v => Buffer.from(v, 'base64').toString() });
  const act = await svc.activate(token);
  if (act.license.type !== 'تجريبي' || act.license.customer !== 'اختبار') throw new Error('الترخيص لا يعمل بعد التشويش');
  let rejected = false;
  try { await createLicenseService({ storagePath: path.join(tmp, 'x.dat'), publicKeyPath: pubPath, machineIdProvider: () => 'EP-AAAAAAAAAAAAAAAAAAAAAAAA',
    protect: v => v, unprotect: v => v }).activate(token); } catch { rejected = true; }
  if (!rejected) throw new Error('ربط الجهاز لا يعمل بعد التشويش');
  const m = I.signManifest(I.buildManifest(stage), keys.privateKey.export({ type: 'pkcs8', format: 'pem' }));
  fs.writeFileSync(path.join(stage, I.MANIFEST), JSON.stringify(m));
  if (!I.verifyIntegrity(stage, [keys.publicKey.export({ type: 'spki', format: 'pem' })]).ok) throw new Error('فحص السلامة لا يعمل بعد التشويش');
  fs.unlinkSync(path.join(stage, I.MANIFEST));
}

function writeProtectedPackageJson(stage, root, { forceCodeSigning = process.env.EAPOS_REQUIRE_AUTHENTICODE === '1' } = {}) {
  const pkg = JSON.parse(fs.readFileSync(path.join(stage, 'package.json'), 'utf8'));
  const extra = JSON.parse(fs.readFileSync(path.join(root, 'electron-builder.protected.json'), 'utf8'));
  pkg.eaposProtected = true;
  pkg.build = { ...pkg.build, ...extra };
  if (forceCodeSigning) pkg.build.forceCodeSigning = true;
  pkg.build.files = [...new Set([...(pkg.build.files || []), 'print-designer.js', 'integrity.json'])];
  // Keep the staged manifest aligned with package-lock.json for npm ci.
  // electron-builder excludes devDependencies from the packaged application,
  // so the obfuscator is not shipped with the customer runtime.
  fs.writeFileSync(path.join(stage, 'package.json'), JSON.stringify(pkg, null, 2));
}

function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) throw new Error(`فشل الأمر: ${cmd} ${args.join(' ')}`);
}

async function main() {
  const keepStage = process.argv.includes('--keep');
  const stage = path.join(ROOT, '.protected-build');
  let obfuscator;
  try { obfuscator = require('javascript-obfuscator'); } catch { throw new Error('شغّل أولًا: npm install  (لتثبيت javascript-obfuscator)'); }
  const { createKeyStore } = require('../tools/license-tool.cjs');
  const store = createKeyStore();
  if (!store.has()) throw new Error('مفتاح التوقيع غير محفوظ. شغّل tools\\Generate-License.bat مرة واحدة وأدخل ملف الـ pem');
  const privateKeyPem = store.load();
  validateSigningKey(privateKeyPem);

  console.log('1/5 نسخ المصدر…'); copyStage(ROOT, stage);
  console.log('2/5 تشويش ملفات الرخصة والعملية الرئيسية…'); obfuscateStage(stage, obfuscator);
  console.log('3/5 اختبار الكود بعد التشويش…'); await smokeTestStage(stage);
  console.log('4/5 توقيع فحص السلامة…'); writeProtectedPackageJson(stage, ROOT);
  fs.writeFileSync(path.join(stage, integrity.MANIFEST), JSON.stringify(integrity.signManifest(integrity.buildManifest(stage), privateKeyPem)));
  console.log('5/5 بناء المثبّت (تثبيت الاعتماديات قد ياخد عدة دقايق)…');
  run('npm', ['ci'], stage);
  const sqliteNative = path.join(stage, 'node_modules', 'better-sqlite3', 'prebuilds', 'win32-x64.node');
  if (!fs.existsSync(sqliteNative)) throw new Error('better-sqlite3 Windows N-API prebuild is missing after staged npm ci: ' + sqliteNative);
  console.log('SQLite Windows N-API prebuild ready for packaging: ' + sqliteNative);
  run('npx', ['electron-builder', '--win', 'nsis', `-c.directories.output=${path.join(ROOT, 'dist')}`], stage);
  const packagedSqliteNative = path.join(ROOT, 'dist', 'win-unpacked', 'resources', 'app.asar.unpacked', 'node_modules', 'better-sqlite3', 'prebuilds', 'win32-x64.node');
  if (!fs.existsSync(packagedSqliteNative)) throw new Error('better-sqlite3 Windows N-API prebuild was not copied into app.asar.unpacked: ' + packagedSqliteNative);
  console.log('Packaged SQLite N-API prebuild verified: ' + packagedSqliteNative);
  if (!keepStage) fs.rmSync(stage, { recursive: true, force: true });
  console.log('\nتم. المثبّت المحمي داخل مجلد dist. جرّبه على جهاز نظيف قبل تسليمه.');
}

module.exports = { copyStage, obfuscateStage, smokeTestStage, writeProtectedPackageJson, validateSigningKey, OBFUSCATE, OBF_OPTIONS };
if (require.main === module) main().catch(e => { console.error('خطأ: ' + e.message); process.exitCode = 1; });
