'use strict';
// فحص سلامة ملفات البرنامج عند التشغيل (للنسخة المحمية فقط).
// وقت البناء: يُحسب SHA-256 لكل ملف مهم ويُوقَّع بالمفتاح الخاص (Ed25519) داخل integrity.json.
// وقت التشغيل: يُتحقق من التوقيع بالمفتاح العام ومن بصمة كل ملف.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const MANIFEST = 'integrity.json';
const PROTECTED_FILES = [
  // package.json is intentionally excluded: electron-builder normalizes package metadata
  // while packaging. Executable/runtime files remain covered by the signed manifest.
  'main.cjs', 'preload.cjs', 'index.html', 'recovery.html', 'eapos-pro-update.js',
  'src/database.cjs', 'src/license.cjs', 'src/integrity.cjs', 'src/external-backups.cjs', 'src/print-service.cjs',
  'src/receipt-render.js', 'src/business-setup.js', 'src/departments.js',
  'src/license-public-key.pem', 'src/license-previous-public-key.pem'
];

const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex');
const canonical = files => JSON.stringify(Object.keys(files).sort().map(k => [k, files[k]]));

function buildManifest(root, list = PROTECTED_FILES) {
  const files = {};
  for (const rel of list) {
    const full = path.join(root, rel);
    if (fs.existsSync(full)) files[rel] = sha256(fs.readFileSync(full));
  }
  return { version: 1, files };
}

function signManifest(manifest, privateKeyPem) {
  const signature = crypto.sign(null, Buffer.from(canonical(manifest.files)), privateKeyPem).toString('base64url');
  return { ...manifest, signature };
}

function verifyIntegrity(root, publicKeyPems) {
  const problems = [];
  let manifest;
  try { manifest = JSON.parse(fs.readFileSync(path.join(root, MANIFEST), 'utf8')); }
  catch { return { ok: false, critical: true, restricted: true, problems: ['ملف فحص السلامة مفقود أو تالف'] }; }
  if (!manifest || manifest.version !== 1 || !manifest.files || typeof manifest.signature !== 'string') return { ok: false, critical: true, restricted: true, problems: ['ملف فحص السلامة غير صالح'] };
  const data = Buffer.from(canonical(manifest.files));
  const sig = Buffer.from(manifest.signature, 'base64url');
  const signed = publicKeyPems.some(pem => { try { return crypto.verify(null, data, pem, sig); } catch { return false; } });
  if (!signed) return { ok: false, critical: true, restricted: true, problems: ['توقيع ملف فحص السلامة غير صحيح'] };
  for (const [rel, expected] of Object.entries(manifest.files)) {
    let actual = null;
    try { actual = sha256(fs.readFileSync(path.join(root, rel))); } catch {}
    if (actual !== expected) problems.push(rel);
  }
  // ملفات يجب أن تكون مغطاة دائمًا حتى لا يُحذف ملف من القائمة لتجاوز الفحص
  for (const rel of ['main.cjs', 'src/license.cjs', 'src/integrity.cjs', 'src/license-public-key.pem', 'index.html']) {
    if (!(rel in manifest.files)) problems.push(rel + ' (غير مغطى)');
  }
  return { ok: problems.length === 0, critical: problems.length > 0, restricted: problems.length > 0, problems };
}

module.exports = { MANIFEST, PROTECTED_FILES, buildManifest, signManifest, verifyIntegrity, canonical };
