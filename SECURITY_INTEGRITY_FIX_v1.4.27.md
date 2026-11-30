# EaPOS v1.4.27 — Security integrity handling fix

## Changes

- Removed `package.json` from the signed runtime hash manifest because Electron Builder normalizes package metadata while packaging. The application no longer trusts a `package.json` flag to decide whether integrity verification is enabled; every packaged build requires a signed integrity manifest.
- Kept SHA-256 coverage and Ed25519 signature verification for the runtime, database/business logic, licensing, backup, printing, UI, and public-key files listed in `src/integrity.cjs`.
- A validly signed manifest with any protected-file mismatch now starts the application in restricted read-only mode instead of immediately quitting. Mutating IPC operations are denied; only a small set of read-only/auth-status functions remain available. License activation and admin recovery are also blocked in this mode.
- Missing, invalid, or incorrectly signed manifests also enter restricted mode.
- Integrity incidents are appended to `%APPDATA%/<EaPOS userData>/logs/security-integrity.log` with timestamp, issue type, and affected path. No passwords, license tokens, or private keys are logged.
- Automatic maintenance/removal commands are not run while integrity is restricted. The integrity handler does not delete or alter the SQLite database or backup files.

## Validation performed in this environment

- `node --check main.cjs` — PASS
- `node --check src/integrity.cjs` — PASS
- `node --check scripts/build-protected.cjs` — PASS
- `node --check tests/integrity_tests.cjs` — PASS
- `node --check tests/protected_build_tests.cjs` — PASS
- `node tests/integrity_tests.cjs` — PASS (metadata normalization ignored; protected-file tampering, public-key replacement, forged signature, missing coverage, and missing manifest detected)
- `node tests/protected_build_tests.cjs` — SKIPPED because `javascript-obfuscator` is not installed in this extracted workspace. Run `npm ci` / install project development dependencies on the build PC, then rerun `npm run test:protected`.

A full Windows installer build and Electron runtime test have not been run here. Build the protected installer on the Windows machine and verify the new `app.asar` manifest before installing.
