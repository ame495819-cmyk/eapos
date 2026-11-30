'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline/promises');
const { PRODUCT } = require('../src/license.cjs');

function createSignedLicense({ customer, machineId, type = 'trial', durationDays = 3, privateKeyPem, trustedPublicKeyPem, now = new Date() }) {
  const normalizedCustomer = String(customer || '').trim();
  const normalizedMachineId = String(machineId || '').trim();
  if (!normalizedCustomer || normalizedCustomer.length > 200) throw new Error('Customer must contain 1–200 characters.');
  if (!normalizedMachineId || normalizedMachineId.length > 200) throw new Error('Machine ID must contain 1–200 characters.');
  if (!['trial', 'perpetual'].includes(type)) throw new Error('Type must be trial or perpetual.');
  if (type === 'trial' && (!Number.isInteger(durationDays) || durationDays < 1 || durationDays > 3650)) {
    throw new Error('Trial duration must be an integer from 1 to 3650 days.');
  }
  if (!privateKeyPem || !trustedPublicKeyPem) throw new Error('Both signing private key and trusted public key are required.');

  const privateKey = crypto.createPrivateKey(privateKeyPem);
  const signingPublic = crypto.createPublicKey(privateKey).export({ format: 'der', type: 'spki' });
  const trustedPublic = crypto.createPublicKey(trustedPublicKeyPem).export({ format: 'der', type: 'spki' });
  if (privateKey.asymmetricKeyType !== 'ed25519' || !signingPublic.equals(trustedPublic)) {
    throw new Error('The private key does not match the EaPOS public key shipped with the app.');
  }

  const issuedAt = new Date(now).toISOString();
  const payload = {
    version: 1,
    product: PRODUCT,
    licenseId: crypto.randomUUID(),
    customer: normalizedCustomer,
    machineId: normalizedMachineId,
    issuedAt,
    type,
    ...(type === 'trial' ? { durationDays } : {})
  };
  const payloadBytes = Buffer.from(JSON.stringify(payload), 'utf8');
  const signature = crypto.sign(null, payloadBytes, privateKey);
  return {
    payload,
    token: `${payloadBytes.toString('base64url')}.${signature.toString('base64url')}`
  };
}

function parseArgs(args) {
  const options = {};
  for (let index = 0; index < args.length; index += 1) {
    const key = args[index];
    if (!key.startsWith('--')) throw new Error(`Unexpected argument: ${key}`);
    const name = key.slice(2);
    if (name === 'help' || name === 'interactive') {
      options[name] = true;
      continue;
    }
    const value = args[index + 1];
    if (!value || value.startsWith('--')) throw new Error(`Missing value for ${key}`);
    options[name] = value;
    index += 1;
  }
  return options;
}

function printUsage() {
  console.log('EaPOS offline license generator. Keep the private signing key outside the app and client installer.');
  console.log('Interactive: npm run license:generate');
  console.log('Command line: node tools/license-generator.cjs --key <private-key.pem> --machine-id <id> --customer <name> [--type trial|perpetual] [--days 3]');
}

function findMatchingTrustedPublicKey(privateKeyPem, publicKeyPaths = [
  path.join(__dirname, '../src/license-public-key.pem'),
  path.join(__dirname, '../src/license-previous-public-key.pem')
]) {
  const privateKey = crypto.createPrivateKey(privateKeyPem);
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('The signing key must be Ed25519.');
  const derived = crypto.createPublicKey(privateKey).export({ format: 'der', type: 'spki' });
  for (const file of publicKeyPaths) {
    try {
      const candidate = fs.readFileSync(file, 'utf8');
      const candidateDer = crypto.createPublicKey(candidate).export({ format: 'der', type: 'spki' });
      if (derived.equals(candidateDer)) return candidate;
    } catch {}
  }
  throw new Error('The private key does not match any EaPOS public key trusted by this app release.');
}

function issueFromOptions(options) {
  const privateKeyPem = fs.readFileSync(path.resolve(options.key), 'utf8');
  const publicKeyPem = findMatchingTrustedPublicKey(privateKeyPem);
  const type = options.type || 'trial';
  const durationDays = options.days === undefined ? 3 : Number(options.days);
  return createSignedLicense({
    customer: options.customer,
    machineId: options['machine-id'],
    type,
    durationDays,
    privateKeyPem,
    trustedPublicKeyPem: publicKeyPem
  });
}

function printLicense({ payload, token }) {
  console.log(`License ${payload.licenseId} (${payload.type}, ${payload.customer})`);
  if (payload.type === 'trial') console.log(`Trial duration: ${payload.durationDays} days from first activation`);
  console.log('\nCopy this license key into EaPOS:\n');
  console.log(token);
}

async function runInteractive() {
  const prompt = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = async label => (await prompt.question(label)).trim();
  try {
    const key = await ask('Path to the private signing key (.pem): ');
    const machineId = await ask('Device ID from the EaPOS activation screen: ');
    const customer = await ask('Customer or business name: ');
    const selection = (await ask('License type: [1] Trial  [2] Perpetual (default 1): ')) || '1';
    if (!['1', '2'].includes(selection)) throw new Error('Choose 1 for trial or 2 for perpetual.');
    const type = selection === '2' ? 'perpetual' : 'trial';
    const days = type === 'trial'
      ? Number((await ask('Trial length in days (1–3650, default 3): ')) || 3)
      : undefined;
    const issued = issueFromOptions({ key, 'machine-id': machineId, customer, type, days });
    printLicense(issued);
    return issued;
  } finally {
    prompt.close();
  }
}

async function run(args = process.argv.slice(2)) {
  const options = parseArgs(args);
  if (options.help) {
    printUsage();
    return;
  }
  if (options.interactive || args.length === 0) return runInteractive();
  if (!options.key || !options['machine-id'] || !options.customer) {
    printUsage();
    process.exitCode = 2;
    return;
  }
  const issued = issueFromOptions(options);
  printLicense(issued);
  return issued;
}

if (require.main === module) {
  run().catch(error => {
    console.error(`Could not generate license: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { createSignedLicense, findMatchingTrustedPublicKey, issueFromOptions, parseArgs, run, runInteractive };
