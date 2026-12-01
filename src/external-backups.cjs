'use strict';

const fs = require('node:fs/promises');
const fsNative = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

const FORMAT = 'EaPOS-External-Backup';
const EXTENSION = '.eaposbackup';
let backupSequence = 0;
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
const isInside = (parent, child) => {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
};

function validateLocation(directory, userDataDirectory, installDirectory) {
  if (typeof directory !== 'string' || !directory.trim()) throw new Error('حدد مجلدًا صالحًا للنسخ الاحتياطي');
  const resolved = path.resolve(directory.trim());
  if (process.platform === 'win32' && path.parse(resolved).root.toUpperCase() === 'C:\\') {
    throw new Error('النسخ الاحتياطي الخارجي يجب أن يكون على قرص غير C لحماية بياناتك عند تعطل النظام');
  }
  if (userDataDirectory && isInside(userDataDirectory, resolved)) {
    throw new Error('يجب حفظ النسخ خارج مجلد بيانات البرنامج حتى لا تُحذف عند إلغاء التثبيت');
  }
  if (installDirectory && isInside(installDirectory, resolved)) {
    throw new Error('يجب حفظ النسخ خارج مجلد تثبيت البرنامج حتى لا تُحذف مع ملفات البرنامج عند إلغاء التثبيت');
  }
  return resolved;
}

async function writableDirectory(directory) {
  await fs.mkdir(directory, { recursive: true });
  const probe = path.join(directory, `.eapos-write-test-${process.pid}-${Date.now()}`);
  await fs.writeFile(probe, 'ok', { flag: 'wx' });
  await fs.unlink(probe);
}

async function writeConfig(configPath, directory) {
  await fs.mkdir(path.dirname(configPath), { recursive: true });
  const tmp = `${configPath}.tmp-${process.pid}`;
  await fs.writeFile(tmp, JSON.stringify({ directory }, null, 2), 'utf8');
  await fs.rename(tmp, configPath);
}

async function readConfig(configPath) {
  try {
    const raw = JSON.parse(await fs.readFile(configPath, 'utf8'));
    return typeof raw.directory === 'string' ? raw.directory : '';
  } catch {
    return '';
  }
}

async function findDefaultDirectory(userDataDirectory, installDirectory) {
  if (process.platform === 'win32') {
    for (const letter of 'DEFGHIJKLMNOPQRSTUVWXYZ') {
      const root = `${letter}:\\`;
      try {
        await fs.access(root);
        const candidate = path.join(root, 'EaPOS_Backups');
        const safe = validateLocation(candidate, userDataDirectory, installDirectory);
        await writableDirectory(safe);
        return safe;
      } catch {
        // Try the next available non-system drive. Never fall back to C:.
      }
    }
    // External backups must remain outside the system drive. If no secondary
    // drive exists, require the owner to connect one or choose another location.
    return '';
  }
  const candidate = path.join(os.homedir(), 'EaPOS_Backups');
  try {
    const safe = validateLocation(candidate, userDataDirectory, installDirectory);
    await writableDirectory(safe);
    return safe;
  } catch {
    return '';
  }
}

async function ensureDirectory({ configPath, userDataDirectory, installDirectory }) {
  let directory = await readConfig(configPath);
  if (directory) {
    try {
      directory = validateLocation(directory, userDataDirectory, installDirectory);
      await writableDirectory(directory);
      return directory;
    } catch {
      directory = '';
    }
  }
  directory = await findDefaultDirectory(userDataDirectory, installDirectory);
  if (directory) await writeConfig(configPath, directory);
  return directory;
}

async function setDirectory({ directory, configPath, userDataDirectory, installDirectory }) {
  const safe = validateLocation(directory, userDataDirectory, installDirectory);
  await writableDirectory(safe);
  await writeConfig(configPath, safe);
  return safe;
}

async function listBackups(directory) {
  if (!directory) return [];
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const rows = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(EXTENSION)) continue;
    const fullPath = path.join(directory, entry.name);
    try {
      const stat = await fs.stat(fullPath);
      rows.push({ name: entry.name, size: stat.size, modifiedAt: stat.mtime.toISOString() });
    } catch {
      // Ignore a file that was moved while the list was being refreshed.
    }
  }
  // Newest first. File times can tie (same millisecond, or coarse timestamps on Windows),
  // so ties fall back to the name, which embeds an ISO timestamp and a per-process sequence.
  return rows.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt) || b.name.localeCompare(a.name));
}

async function createBackup({ directory, state, appVersion = 'unknown', reason = 'manual', force = false, keepAll = false }) {
  if (!directory) throw new Error('لا يوجد مجلد خارجي للنسخ الاحتياطي. اختر قرصًا غير C أولًا');
  if (!state || typeof state !== 'object' || !Array.isArray(state.items) || !Array.isArray(state.sales)) {
    throw new Error('بيانات البرنامج غير مكتملة؛ لم يتم إنشاء نسخة احتياطية');
  }
  await writableDirectory(directory);
  const dataJson = JSON.stringify(state);
  if (Buffer.byteLength(dataJson, 'utf8') > 500 * 1024 * 1024) {
    throw new Error('حجم البيانات أكبر من الحد الآمن المسموح للنسخة الواحدة (500 MB)');
  }
  const checksum = sha256(dataJson);
  if (!force) {
    const previous = (await listBackups(directory))[0];
    if (previous) {
      try {
        const old = JSON.parse(await fs.readFile(path.join(directory, previous.name), 'utf8'));
        if (old.format === FORMAT && old.checksum === checksum) {
          return { created: false, name: previous.name, size: previous.size, checksum, directory };
        }
      } catch {
        // A damaged last file must not prevent a new, healthy backup.
      }
    }
  }
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  backupSequence = (backupSequence + 1) % 1_000_000;
  const name = `EaPOS-${timestamp}-${String(backupSequence).padStart(6, '0')}-${crypto.randomBytes(3).toString('hex')}${keepAll ? '-keep' : ''}${EXTENSION}`;
  const fullPath = path.join(directory, name);
  const tempPath = `${fullPath}.tmp`;
  // Same bytes as JSON.stringify({..., data: state}) but reuses dataJson instead of serialising the state again.
  const head = JSON.stringify({ format: FORMAT, version: 1, appVersion, createdAt: new Date().toISOString(), reason, checksum });
  await fs.writeFile(tempPath, `${head.slice(0, -1)},"data":${dataJson}}`, { encoding: 'utf8', flag: 'wx' });
  await fs.rename(tempPath, fullPath);
  const stat = await fs.stat(fullPath);
  // Read the just-written file back and verify its checksum before pruning old copies.
  const verified = await readBackup({ directory, name });
  if (verified.checksum !== checksum) throw new Error('فشل التحقق من النسخة الجديدة؛ لم يتم حذف أي نسخة قديمة');
  if (!keepAll) {
    const all = await listBackups(directory);
    // Count only backups whose payload and checksum still verify. A damaged
    // older file must not displace a healthy recovery point during rotation.
    const rotating = all.filter(x => !x.name.endsWith(`-keep${EXTENSION}`))
      .sort((a, b) => String(b.modifiedAt).localeCompare(String(a.modifiedAt)) || b.name.localeCompare(a.name));
    const verified = [];
    for (const candidate of rotating) {
      try {
        await readBackup({ directory, name: candidate.name });
        verified.push(candidate);
      } catch {
        // It is safe to prune a corrupt rotating copy only after the new copy
        // has been written and verified successfully above.
      }
    }
    const keep = new Set(verified.slice(0, 2).map(x => x.name));
    for (const stale of rotating) if (!keep.has(stale.name)) await fs.unlink(path.join(directory, stale.name)).catch(() => {});
  }
  return { created: true, name, size: stat.size, checksum, directory };
}

async function preserveInternalBackupFiles({ sourceDirectory, destinationDirectory }) {
  const source = path.resolve(sourceDirectory);
  const destination = path.resolve(destinationDirectory);
  if (isInside(source, destination) || isInside(destination, source)) {
    throw new Error('مجلد حفظ النسخ يجب أن يكون مستقلًا عن مجلد بيانات البرنامج');
  }
  const copied = [];
  if (!(await fs.stat(source).catch(() => null))) return copied;
  async function walk(current) {
    const entries = await fs.readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) { await walk(fullPath); continue; }
      if (!entry.isFile() || !entry.name.endsWith(EXTENSION)) continue;
      const original = await readBackup({ directory: path.dirname(fullPath), name: entry.name });
      const safeName = `Recovered-${Date.now()}-${crypto.randomBytes(4).toString('hex')}${EXTENSION}`;
      const target = path.join(destination, safeName);
      const temp = `${target}.tmp`;
      await fs.copyFile(fullPath, temp, fsNative.constants.COPYFILE_EXCL);
      await fs.rename(temp, target);
      const verified = await readBackup({ directory: destination, name: safeName });
      if (verified.checksum !== original.checksum) {
        await fs.unlink(target).catch(() => {});
        throw new Error(`تعذر التحقق من النسخة المنقولة: ${entry.name}`);
      }
      copied.push({ original: fullPath, name: safeName, checksum: verified.checksum });
    }
  }
  await walk(source);
  return copied;
}

async function readBackup({ directory, name }) {
  if (typeof name !== 'string' || /[\\/]/.test(name) || path.basename(name) !== name || !name.endsWith(EXTENSION)) {
    throw new Error('اسم ملف النسخة غير صالح');
  }
  const fullPath = path.join(directory, name);
  const stat = await fs.stat(fullPath);
  if (stat.size > 500 * 1024 * 1024) throw new Error('حجم ملف النسخة أكبر من الحد الآمن المسموح');
  const record = JSON.parse(await fs.readFile(fullPath, 'utf8'));
  if (record.format !== FORMAT || record.version !== 1 || !record.data || typeof record.data !== 'object') {
    throw new Error('ملف النسخة ليس بصيغة EaPOS المعتمدة');
  }
  if (sha256(JSON.stringify(record.data)) !== record.checksum) throw new Error('فشل التحقق من سلامة النسخة الاحتياطية');
  if (!Array.isArray(record.data.items) || !Array.isArray(record.data.sales)) throw new Error('محتوى النسخة غير مكتمل');
  return record;
}

module.exports = { EXTENSION, ensureDirectory, setDirectory, listBackups, createBackup, readBackup, preserveInternalBackupFiles };
