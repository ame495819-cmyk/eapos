'use strict';
// أداة تفعيل EaPOS السهلة — للمطوّر فقط (لا تُشحن مع نسخة العميل).
// أول مرة: تطلب مسار المفتاح الخاص (.pem) مرة واحدة وتحفظه مشفّرًا بـ Windows DPAPI.
// بعد كده: كود الجهاز + نوع الترخيص فقط، والملف يتحفظ تلقائيًا وينسخ للحافظة.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const { createSignedLicense, findMatchingTrustedPublicKey } = require('./license-generator.cjs');

const ENTROPY = 'EaPOS-License-Tool-v1';
const MACHINE_ID = /^EP-[A-F0-9]{24}$/;

function defaultConfigDir() {
  return path.join(process.env.APPDATA || path.join(os.homedir(), '.config'), 'EaPOS-License-Tool');
}
function defaultOutputDir() {
  return path.join(os.homedir(), 'Documents', 'EaPOS-Licenses');
}

function dpapi(action, valueBase64) {
  if (process.platform !== 'win32') throw new Error('حفظ المفتاح المحمي يعمل على Windows فقط');
  const script = [
    "$ErrorActionPreference='Stop'", 'Add-Type -AssemblyName System.Security',
    '$in=[Convert]::FromBase64String([Console]::In.ReadToEnd())',
    `$e=[Text.Encoding]::UTF8.GetBytes('${ENTROPY}')`,
    action === 'protect'
      ? '$out=[Security.Cryptography.ProtectedData]::Protect($in,$e,[Security.Cryptography.DataProtectionScope]::CurrentUser)'
      : '$out=[Security.Cryptography.ProtectedData]::Unprotect($in,$e,[Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[Console]::Out.Write([Convert]::ToBase64String($out))'
  ].join(';');
  const out = execFileSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
    input: Buffer.from(valueBase64, 'utf8'), encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 20, stdio: ['pipe', 'pipe', 'pipe']
  }).trim();
  if (!/^[A-Za-z0-9+/=]+$/.test(out)) throw new Error('فشلت حماية المفتاح بواسطة Windows');
  return out;
}
const defaultProtect = text => dpapi('protect', Buffer.from(text, 'utf8').toString('base64'));
const defaultUnprotect = blob => Buffer.from(dpapi('unprotect', blob), 'base64').toString('utf8');

function createKeyStore({ configDir = defaultConfigDir(), protect = defaultProtect, unprotect = defaultUnprotect } = {}) {
  const file = path.join(configDir, 'signing-key.dat');
  return {
    file,
    has: () => fs.existsSync(file),
    save(pem) {
      fs.mkdirSync(configDir, { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ schema: 1, protected: protect(pem) }), { mode: 0o600 });
      fs.renameSync(tmp, file);
    },
    load() {
      let outer;
      try { outer = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { throw new Error('ملف المفتاح المحفوظ تالف. شغّل الأداة بالأمر --reset-key وأدخل المفتاح من جديد'); }
      if (!outer || outer.schema !== 1 || typeof outer.protected !== 'string') throw new Error('ملف المفتاح المحفوظ غير صالح');
      try { return unprotect(outer.protected); }
      catch { throw new Error('تعذر فك حماية المفتاح (يعمل فقط لنفس مستخدم Windows على نفس الجهاز). أدخل ملف الـ pem من جديد بالأمر --reset-key'); }
    },
    reset() { try { fs.unlinkSync(file); } catch {} }
  };
}

function cleanPath(input) { return String(input || '').trim().replace(/^["']|["']$/g, ''); }
function normalizeMachineId(value) { return String(value || '').replace(/\s+/g, '').toUpperCase(); }
function safeName(value) { return String(value || '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim().slice(0, 60) || 'client'; }
function stamp(now) { const p = n => String(n).padStart(2, '0'); const d = new Date(now); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`; }

async function ensureSigningKey({ store, askPath, publicKeyPaths, say = () => {} }) {
  if (store.has()) {
    const pem = store.load();
    findMatchingTrustedPublicKey(pem, publicKeyPaths); // يتأكد أنه ما زال مطابقًا للمفتاح العام داخل البرنامج
    return pem;
  }
  say('أول استخدام: اختر ملف المفتاح الخاص (.pem) مرة واحدة فقط. سيُحفظ مشفّرًا ولن يُطلب مرة أخرى.');
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const file = cleanPath(await askPath());
    let pem;
    try {
      pem = fs.readFileSync(path.resolve(file), 'utf8');
      findMatchingTrustedPublicKey(pem, publicKeyPaths);
    } catch (error) {
      say('ملف المفتاح غير مقبول: ' + error.message);
      continue;
    }

    // A valid key and a failed DPAPI/storage operation are different problems.
    // Never misreport a Windows protection failure as an invalid signing key.
    try {
      store.save(pem);
    } catch (error) {
      throw new Error('تم التحقق من المفتاح، لكن تعذر حفظه محميًا على Windows. افحص صلاحيات حسابك وتشغيل PowerShell ثم أعد المحاولة. التفاصيل: ' + error.message);
    }
    say('تم حفظ المفتاح بشكل محمي. احتفظ بنسخة ملف الـ pem في مكان آمن (USB) ولا تضعها داخل البرنامج أو عند العميل.');
    return pem;
  }
  throw new Error('لم يتم إدخال مفتاح صحيح');
}

function issueLicense({ privateKeyPem, publicKeyPaths, machineId, customer, type, days, now = new Date() }) {
  const id = normalizeMachineId(machineId);
  if (!MACHINE_ID.test(id)) throw new Error('كود الجهاز غير صحيح. شكله: EP- ثم 24 حرفًا/رقمًا (انسخه من شاشة التفعيل)');
  const trustedPublicKeyPem = findMatchingTrustedPublicKey(privateKeyPem, publicKeyPaths);
  return createSignedLicense({
    customer: String(customer || '').trim() || 'عميل EaPOS', machineId: id, type,
    durationDays: type === 'trial' ? days : undefined, privateKeyPem, trustedPublicKeyPem, now
  });
}

function saveLicenseFile({ outputDir, issued, now = new Date() }) {
  fs.mkdirSync(outputDir, { recursive: true });
  const { payload, token } = issued;
  const name = `${safeName(payload.customer)}_${payload.type === 'trial' ? 'trial' + payload.durationDays + 'd' : 'perpetual'}_${stamp(now)}.txt`;
  const file = path.join(outputDir, name);
  fs.writeFileSync(file, token + '\r\n', 'utf8');
  return file;
}

function copyToClipboard(text) {
  if (process.platform !== 'win32') return false;
  try { return spawnSync('clip.exe', { input: text, windowsHide: true }).status === 0; } catch { return false; }
}
function openFolder(dir) {
  if (process.platform !== 'win32') return;
  try { spawn('explorer.exe', [dir], { detached: true, stdio: 'ignore' }).unref(); } catch {}
}

async function runTool({ ask, say = console.log, store = createKeyStore(), outputDir = defaultOutputDir(),
  publicKeyPaths, clipboard = copyToClipboard, open = openFolder, now = () => new Date() } = {}) {
  say('\n===== أداة تفعيل EaPOS =====\n');
  const privateKeyPem = await ensureSigningKey({ store, askPath: () => ask('مسار ملف المفتاح الخاص (.pem) — اسحبه هنا أو الصق مساره: '), publicKeyPaths, say });
  const results = [];
  for (;;) {
    let machineId = '';
    for (let i = 0; i < 3 && !MACHINE_ID.test(machineId); i += 1) {
      machineId = normalizeMachineId(await ask('كود الجهاز (EP-...): '));
      if (!MACHINE_ID.test(machineId)) say('الكود غير صحيح؛ انسخه كما يظهر في شاشة التفعيل.');
    }
    if (!MACHINE_ID.test(machineId)) throw new Error('كود الجهاز غير صحيح');
    const sel = (await ask('نوع الترخيص: [1] تجريبي   [2] دائم   (Enter = 1): ')).trim() || '1';
    if (!['1', '2'].includes(sel)) throw new Error('اختر 1 للتجريبي أو 2 للدائم');
    const type = sel === '2' ? 'perpetual' : 'trial';
    let days;
    if (type === 'trial') {
      days = Number((await ask('عدد أيام التجربة (Enter = 3): ')).trim() || 3);
    }
    const customer = (await ask('اسم العميل (اختياري — Enter للتخطي): ')).trim();
    const issued = issueLicense({ privateKeyPem, publicKeyPaths, machineId, customer, type, days, now: now() });
    const file = saveLicenseFile({ outputDir, issued, now: now() });
    const copied = clipboard(issued.token);
    say(`\nتم إنشاء الترخيص (${type === 'trial' ? 'تجريبي ' + days + ' يوم' : 'دائم'}) للعميل: ${issued.payload.customer}`);
    say('الملف: ' + file);
    say(copied ? 'تم نسخ المفتاح تلقائيًا — الصقه للعميل في شاشة التفعيل (أو ابعت له الملف).' : 'انسخ المفتاح من الملف وابعته للعميل.');
    open(outputDir);
    results.push({ file, issued });
    const again = (await ask('\nإنشاء ترخيص آخر؟ (y/N): ')).trim().toLowerCase();
    if (again !== 'y' && again !== 'ي') break;
  }
  return results;
}

async function main(argv = process.argv.slice(2)) {
  const readline = require('node:readline/promises');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const store = createKeyStore();
  try {
    if (argv.includes('--reset-key')) { store.reset(); console.log('تم نسيان المفتاح المحفوظ.'); return; }
    await runTool({ ask: q => rl.question(q), store });
  } finally { rl.close(); }
}

if (require.main === module) main().catch(error => { console.error('خطأ: ' + error.message); process.exitCode = 1; });

module.exports = { createKeyStore, ensureSigningKey, issueLicense, saveLicenseFile, runTool, normalizeMachineId, MACHINE_ID, safeName };
