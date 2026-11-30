'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { DEFAULT_DEPARTMENTS, validateDepartments, validateOpeningStock } = require('../src/business-setup.js');
const { createSignedLicense } = require('../tools/license-generator.cjs');
const { verifyToken } = require('../src/license.cjs');

assert.deepEqual(DEFAULT_DEPARTMENTS.map(item => item.name), ['حديد', 'بويات', 'كهرباء']);
assert.equal(validateDepartments([{ name: 'حديد', openingCash: 500 }]), '');
assert.match(validateDepartments([{ name: 'حديد', openingCash: -1 }]), /رصيدًا افتتاحيًا/);
assert.match(validateDepartments([{ name: 'حديد', openingCash: 0 }, { name: 'حديد', openingCash: 0 }]), /مختلفة/);
assert.match(validateDepartments([]), /قسمًا واحدًا/);
assert.equal(validateOpeningStock(0, 0), '');
assert.equal(validateOpeningStock(5, 12.5), '');
assert.match(validateOpeningStock(5, 0), /تكلفة الوحدة/);
assert.match(validateOpeningStock(-1, 12), /كمية صحيحة/);

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' });
const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
const now = new Date('2026-11-30T12:00:00.000Z');
const result = createSignedLicense({
  customer: 'محل الاختبار', machineId: 'DEVICE-123', type: 'trial', durationDays: 7,
  privateKeyPem, trustedPublicKeyPem: publicKeyPem, now
});
const verified = verifyToken(result.token, 'DEVICE-123', now.getTime(), publicKeyPem);
assert.equal(verified.product, 'EaPOS');
assert.equal(verified.durationDays, 7);
assert.equal(verified.customer, 'محل الاختبار');
assert.throws(() => verifyToken(result.token, 'DEVICE-OTHER', now.getTime(), publicKeyPem), /جهاز آخر/);
assert.throws(() => createSignedLicense({ customer: 'x', machineId: 'x', type: 'trial', durationDays: 0, privateKeyPem, trustedPublicKeyPem: publicKeyPem }), /1 to 3650/);
assert.throws(() => createSignedLicense({ customer: 'x', machineId: 'x', privateKeyPem, trustedPublicKeyPem: crypto.generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }) }), /does not match/);
console.log('Business setup and offline license tests passed.');
