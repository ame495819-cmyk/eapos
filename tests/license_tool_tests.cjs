'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
const { createKeyStore, runTool, issueLicense, safeName, ensureSigningKey } = require('../tools/license-tool.cjs');
const { createLicenseService } = require('../src/license.cjs');

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'eapos-tool-'));
const keys = crypto.generateKeyPairSync('ed25519');
const pubPath = path.join(temp, 'pub.pem');
fs.writeFileSync(pubPath, keys.publicKey.export({ type: 'spki', format: 'pem' }));
const privPath = path.join(temp, 'private.pem');
fs.writeFileSync(privPath, keys.privateKey.export({ type: 'pkcs8', format: 'pem' }));
const other = crypto.generateKeyPairSync('ed25519');
const otherPath = path.join(temp, 'other.pem');
fs.writeFileSync(otherPath, other.privateKey.export({ type: 'pkcs8', format: 'pem' }));

const protect = v => 'P:' + Buffer.from(v).toString('base64');
const unprotect = v => Buffer.from(v.slice(2), 'base64').toString();
const store = createKeyStore({ configDir: path.join(temp, 'cfg'), protect, unprotect });
const machine = 'EP-0123456789ABCDEF01234567';
const outputDir = path.join(temp, 'licenses');

function script(answers) { const q = [...answers]; const asked = []; return { asked, ask: async label => { asked.push(label); if (!q.length) throw new Error('unexpected prompt: ' + label); return q.shift(); } }; }

(async () => {
  // 1) first run: key path asked once (wrong key first, then right), then device + type.
  let clip = '', opened = '';
  let s = script([otherPath, '"' + privPath + '"', machine.toLowerCase() + ' ', '1', '', 'محل:الأمل/1', 'n']);
  const logs = [];
  const r1 = await runTool({ ask: s.ask, say: m => logs.push(m), store, outputDir, publicKeyPaths: [pubPath], clipboard: t => { clip = t; return true; }, open: d => { opened = d; } });
  assert.equal(r1.length, 1);
  assert.ok(store.has());
  assert.ok(!fs.readFileSync(store.file, 'utf8').includes('BEGIN PRIVATE KEY'), 'key must not be stored in clear text');
  assert.ok(logs.some(m => m.includes('غير مقبول')), 'wrong key rejected');
  assert.equal(r1[0].issued.payload.type, 'trial'); assert.equal(r1[0].issued.payload.durationDays, 3);
  assert.equal(path.dirname(r1[0].file), outputDir); assert.equal(opened, outputDir);
  assert.equal(fs.readFileSync(r1[0].file, 'utf8').trim(), r1[0].issued.token); assert.equal(clip, r1[0].issued.token);
  assert.ok(!/[:/]/.test(path.basename(r1[0].file)));

  // 2) the generated key really activates the app's license service on that machine
  let now = Date.now();
  const svc = createLicenseService({ storagePath: path.join(temp, 'l1', 'license.dat'), publicKeyPath: pubPath, machineIdProvider: () => machine, clock: () => now, protect: v => Buffer.from(v).toString('base64'), unprotect: v => Buffer.from(v, 'base64').toString() });
  const act = await svc.activate(fs.readFileSync(r1[0].file, 'utf8').trim());
  assert.equal(act.license.type, 'تجريبي'); assert.equal(act.license.durationDays, 3);

  // 3) second run: NO key-path question; perpetual; asks only device, type, name
  s = script([machine, '2', '', 'n']);
  const r2 = await runTool({ ask: s.ask, say: () => {}, store, outputDir, publicKeyPaths: [pubPath], clipboard: () => true, open: () => {} });
  assert.equal(r2[0].issued.payload.type, 'perpetual');
  assert.ok(!s.asked.some(q => q.includes('.pem')), 'must not ask for the key path again');
  assert.equal(s.asked.length, 4);
  const svc2 = createLicenseService({ storagePath: path.join(temp, 'l2', 'license.dat'), publicKeyPath: pubPath, machineIdProvider: () => machine, clock: () => now, protect: v => Buffer.from(v).toString('base64'), unprotect: v => Buffer.from(v, 'base64').toString() });
  assert.equal((await svc2.activate(fs.readFileSync(r2[0].file, 'utf8').trim())).license.type, 'دائم');

  // 4) validation
  assert.throws(() => issueLicense({ privateKeyPem: store.load(), publicKeyPaths: [pubPath], machineId: 'EP-123', customer: 'x', type: 'trial', days: 3 }), /كود الجهاز/);
  assert.throws(() => issueLicense({ privateKeyPem: store.load(), publicKeyPaths: [pubPath], machineId: machine, customer: 'x', type: 'trial', days: 0 }));
  assert.equal(safeName('a/b:c*d'), 'a_b_c_d');
  // A valid key with a failing protected-store write must report a storage/DPAPI error,
  // not ask the user to re-enter the same valid key three times.
  let savePromptCount = 0;
  await assert.rejects(
    () => ensureSigningKey({
      store: { has: () => false, save: () => { throw new Error('DPAPI test failure'); } },
      askPath: async () => { savePromptCount += 1; return privPath; },
      publicKeyPaths: [pubPath],
      say: () => {}
    }),
    /تم التحقق من المفتاح، لكن تعذر حفظه محميًا.*DPAPI test failure/
  );
  assert.equal(savePromptCount, 1);

  // key bound to the shipped public key: a store holding a foreign key is refused
  const bad = createKeyStore({ configDir: path.join(temp, 'cfg2'), protect, unprotect });
  bad.save(fs.readFileSync(otherPath, 'utf8'));
  await assert.rejects(() => runTool({ ask: async () => '', say: () => {}, store: bad, outputDir, publicKeyPaths: [pubPath] }), /does not match|لا يطابق|trusted/i);
  console.log('PASS easy license tool: key remembered, protected, only device+type asked, license activates');
})().catch(e => { console.error(e); process.exit(1); });
