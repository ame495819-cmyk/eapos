'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const PRODUCT = 'EaPOS';
const PUBLIC_KEY_PATH = path.join(__dirname, 'license-public-key.pem');
const PREVIOUS_PUBLIC_KEY_PATH = path.join(__dirname, 'license-previous-public-key.pem');
const CLOCK_TOLERANCE_MS = 5 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function makeError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function readMachineGuid() {
  if (process.platform !== 'win32') {
    throw new Error('تفعيل EaPOS التجاري متاح على Windows فقط');
  }

  const output = execFileSync(
    'reg.exe',
    ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'],
    {
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore']
    }
  );

  const match = output.match(/MachineGuid\s+REG_SZ\s+([^\s]+)/i);
  if (!match) throw new Error('تعذر قراءة معرّف Windows لهذا الجهاز');
  return match[1].trim().toLowerCase();
}

let cachedMachineGuid = null;
function getMachineId() {
  // Spawning reg.exe blocks the main process; the Windows machine GUID cannot change while running.
  const stableId = cachedMachineGuid || (cachedMachineGuid = readMachineGuid());
  return 'EP-' + crypto
    .createHash('sha256')
    .update(`${PRODUCT}|${stableId}`)
    .digest('hex')
    .slice(0, 24)
    .toUpperCase();
}

function dpapi(action, value) {
  if (process.platform !== 'win32') {
    throw new Error('حماية بيانات الترخيص تتطلب Windows');
  }

  const script = [
    "$ErrorActionPreference='Stop'",
    "Add-Type -AssemblyName System.Security",
    "$inputText=[Console]::In.ReadToEnd()",
    "$inputBytes=[Convert]::FromBase64String($inputText)",
    "$entropy=[Text.Encoding]::UTF8.GetBytes('EaPOS-License-v1')",
    action === 'protect'
      ? "$outputBytes=[Security.Cryptography.ProtectedData]::Protect($inputBytes,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)"
      : "$outputBytes=[Security.Cryptography.ProtectedData]::Unprotect($inputBytes,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)",
    "[Console]::Out.Write([Convert]::ToBase64String($outputBytes))"
  ].join(';');

  const result = execFileSync(
    'powershell.exe',
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    {
      input: Buffer.from(value, 'utf8'),
      encoding: 'utf8',
      windowsHide: true,
      maxBuffer: 1024 * 1024,
      stdio: ['pipe', 'pipe', 'pipe']
    }
  ).trim();

  if (!/^[A-Za-z0-9+/=]+$/.test(result)) {
    throw new Error('فشلت حماية بيانات الترخيص بواسطة Windows');
  }

  return result;
}

function defaultProtect(text) {
  return dpapi('protect', Buffer.from(text, 'utf8').toString('base64'));
}

// Each DPAPI call starts powershell.exe synchronously (0.5-3 s cold). The same stored blob always
// decrypts to the same text for this Windows user, so remember the last result in memory.
const unprotectCache = new Map();
function defaultUnprotect(blob) {
  if (unprotectCache.has(blob)) return unprotectCache.get(blob);
  const decoded = dpapi('unprotect', blob);
  const text = Buffer.from(decoded, 'base64').toString('utf8');
  if (unprotectCache.size >= 4) unprotectCache.clear();
  unprotectCache.set(blob, text);
  return text;
}

function decodePart(part) {
  if (
    typeof part !== 'string' ||
    !/^[A-Za-z0-9_-]+$/.test(part) ||
    part.length > 16000
  ) {
    throw new Error('صيغة مفتاح التفعيل غير صحيحة');
  }

  return Buffer.from(part, 'base64url');
}

function verifyToken(
  token,
  expectedMachineId = getMachineId(),
  now = Date.now(),
  publicKeyOverride = null
) {
  if (typeof token !== 'string' || token.length > 12000) {
    throw new Error('أدخل مفتاح تفعيل صحيحًا');
  }

  const parts = token.trim().split('.');
  if (parts.length !== 2) throw new Error('صيغة مفتاح التفعيل غير صحيحة');

  const payloadBytes = decodePart(parts[0]);
  const signature = decodePart(parts[1]);

  if (signature.length !== 64) throw new Error('توقيع الترخيص غير صحيح');

  const publicKeys = Array.isArray(publicKeyOverride)
    ? publicKeyOverride
    : publicKeyOverride
      ? [publicKeyOverride]
      : [PUBLIC_KEY_PATH, PREVIOUS_PUBLIC_KEY_PATH].filter(file => fs.existsSync(file)).map(file => fs.readFileSync(file, 'utf8'));
  const signatureValid = publicKeys.some(publicKey => {
    try { return crypto.verify(null, payloadBytes, publicKey, signature); }
    catch { return false; }
  });
  if (!signatureValid) throw new Error('مفتاح التفعيل غير معتمد أو تم التلاعب به');

  let payload;
  try {
    payload = JSON.parse(payloadBytes.toString('utf8'));
  } catch {
    throw new Error('بيانات مفتاح التفعيل غير قابلة للقراءة');
  }

  if (
    !payload ||
    payload.product !== PRODUCT ||
    payload.version !== 1
  ) {
    throw new Error('مفتاح التفعيل ليس خاصًا ببرنامج EaPOS');
  }

  if (payload.machineId !== expectedMachineId) {
    throw new Error('مفتاح التفعيل صادر لجهاز آخر');
  }

  if (
    typeof payload.licenseId !== 'string' ||
    !payload.licenseId.trim() ||
    payload.licenseId.length > 100 ||
    typeof payload.customer !== 'string' ||
    !payload.customer.trim() ||
    payload.customer.length > 200
  ) {
    throw new Error('بيانات الترخيص غير مكتملة');
  }

  const issuedAt = Date.parse(payload.issuedAt);
  if (!Number.isFinite(issuedAt) || issuedAt > now + CLOCK_TOLERANCE_MS) {
    throw new Error('تاريخ إصدار الترخيص غير صحيح');
  }

  if (payload.type === 'trial') {
    if (
      !Number.isInteger(payload.durationDays) ||
      payload.durationDays < 1 ||
      payload.durationDays > 3650
    ) {
      throw new Error('مدة النسخة التجريبية غير صحيحة');
    }
  } else if (payload.type === 'perpetual') {
    if (payload.durationDays !== undefined) {
      throw new Error('بيانات الترخيص الدائم غير صحيحة');
    }
  } else {
    throw new Error('نوع الترخيص غير معروف');
  }

  return payload;
}

function publicLicenseInfo(payload, activatedAt) {
  const trial = payload.type === 'trial';
  const expiresAt = trial
    ? new Date(Date.parse(activatedAt) + payload.durationDays * DAY_MS).toISOString()
    : null;

  return {
    customer: payload.customer,
    licenseId: payload.licenseId,
    issuedAt: payload.issuedAt,
    activatedAt,
    expiresAt,
    durationDays: trial ? payload.durationDays : null,
    type: trial ? 'تجريبي' : 'دائم'
  };
}

function createLicenseService(options = {}) {
  const machineIdProvider = options.machineIdProvider || getMachineId;
  const storagePath = options.storagePath || path.join(
    process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
    'EaPOS-License',
    'license.dat'
  );
  const publicKeyPath = options.publicKeyPath || PUBLIC_KEY_PATH;
  const previousPublicKeyPath = options.previousPublicKeyPath || PREVIOUS_PUBLIC_KEY_PATH;
  const trustedPublicKeys = () => [publicKeyPath, previousPublicKeyPath].filter(file => fs.existsSync(file)).map(file => fs.readFileSync(file, 'utf8'));
  const clock = options.clock || Date.now;
  const protect = options.protect || defaultProtect;
  const unprotect = options.unprotect || defaultUnprotect;

  async function readStored() {
    let outer;
    try {
      outer = JSON.parse(await fsp.readFile(storagePath, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw new Error('تعذر قراءة ملف الترخيص المحفوظ');
    }

    if (
      !outer ||
      outer.schema !== 1 ||
      typeof outer.protected !== 'string'
    ) {
      throw new Error('ملف الترخيص المحفوظ تالف أو غير صالح');
    }

    try {
      const record = JSON.parse(unprotect(outer.protected));
      if (
        !record ||
        record.schema !== 1 ||
        typeof record.token !== 'string' ||
        typeof record.activatedAt !== 'string' ||
        typeof record.lastSeenAt !== 'string'
      ) {
        throw new Error('Invalid record');
      }
      return record;
    } catch {
      throw new Error('تعذر فك حماية ملف الترخيص؛ لم يتم قبول التفعيل');
    }
  }

  async function writeStored(record) {
    const dir = path.dirname(storagePath);
    await fsp.mkdir(dir, { recursive: true });

    const protectedData = protect(JSON.stringify(record));
    const outer = JSON.stringify({
      schema: 1,
      protected: protectedData
    });

    const temp = `${storagePath}.${process.pid}.${crypto.randomBytes(5).toString('hex')}.tmp`;

    try {
      await fsp.writeFile(temp, outer, { encoding: 'utf8', mode: 0o600 });
      await fsp.rename(temp, storagePath);
    } catch (error) {
      try { await fsp.unlink(temp); } catch {}
      throw error;
    }
  }

  function evaluateRecord(record, machineId, now) {
    const payload = verifyToken(
      record.token,
      machineId,
      now,
      trustedPublicKeys()
    );

    const activatedTime = Date.parse(record.activatedAt);
    const lastSeenTime = Date.parse(record.lastSeenAt);

    if (
      !Number.isFinite(activatedTime) ||
      !Number.isFinite(lastSeenTime) ||
      activatedTime > now + CLOCK_TOLERANCE_MS
    ) {
      throw makeError('تاريخ بيانات التفعيل غير صحيح', 'LICENSE_DATE_INVALID');
    }

    if (now < lastSeenTime - CLOCK_TOLERANCE_MS) {
      throw makeError(
        'تم اكتشاف إرجاع ساعة الجهاز إلى تاريخ سابق. صحح التاريخ والوقت ثم أعد تشغيل البرنامج',
        'LICENSE_CLOCK_ROLLBACK'
      );
    }

    const info = publicLicenseInfo(payload, record.activatedAt);

    if (info.expiresAt && now >= Date.parse(info.expiresAt)) {
      throw makeError('انتهت مدة الترخيص التجريبي', 'LICENSE_EXPIRED');
    }

    return { payload, info, lastSeenTime };
  }

  async function activate(token) {
    const machineId = machineIdProvider();
    const now = Number(clock());

    const existing = await readStored();
    let activeTrialCanUpgrade = false;
    if (existing) {
      try {
        const current = evaluateRecord(existing, machineId, now);
        activeTrialCanUpgrade = current.payload.type === 'trial';
      } catch (error) {
        if (error.code !== 'LICENSE_EXPIRED') throw error;
      }
    }

    const payload = verifyToken(
      token,
      machineId,
      now,
      trustedPublicKeys()
    );
    if (existing && activeTrialCanUpgrade && payload.type !== 'perpetual') {
      throw makeError('الترخيص التجريبي ساري. يمكن ترقيته إلى ترخيص دائم فقط', 'LICENSE_ALREADY_ACTIVE');
    }
    if (existing && !activeTrialCanUpgrade) {
      try {
        evaluateRecord(existing, machineId, now);
        throw makeError(
          'هذا الجهاز مفعّل بالفعل. لا يمكن استبدال ترخيص ساري',
          'LICENSE_ALREADY_ACTIVE'
        );
      } catch (error) {
        if (error.code !== 'LICENSE_EXPIRED') throw error;
      }
    }

    const activatedAt = new Date(now).toISOString();
    const record = {
      schema: 1,
      token: token.trim(),
      activatedAt,
      lastSeenAt: activatedAt
    };

    await writeStored(record);

    return {
      activated: true,
      machineId,
      license: publicLicenseInfo(payload, activatedAt)
    };
  }

  async function getStatus() {
    const machineId = machineIdProvider();
    const record = await readStored();

    if (!record) {
      return { activated: false, machineId, license: null };
    }

    const now = Number(clock());
    const result = evaluateRecord(record, machineId, now);

    if (now > result.lastSeenTime) {
      record.lastSeenAt = new Date(now).toISOString();
      await writeStored(record);
    }

    return {
      activated: true,
      machineId,
      license: result.info
    };
  }

  return {
    getMachineId: machineIdProvider,
    getStatus,
    activate,
    verifyToken: (token, expectedMachineId, now) =>
      verifyToken(
        token,
        expectedMachineId || machineIdProvider(),
        now === undefined ? Number(clock()) : now,
        trustedPublicKeys()
      ),
    licensePath: () => storagePath
  };
}

const service = createLicenseService();

module.exports = {
  PRODUCT,
  getMachineId,
  getStatus: (...args) => service.getStatus(...args),
  activate: (...args) => service.activate(...args),
  verifyToken,
  licensePath: () => service.licensePath(),
  createLicenseService
};


