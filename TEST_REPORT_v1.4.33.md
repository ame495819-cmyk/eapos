# EaPOS v1.4.33 — Test Report

Date: 2026-11-30

## Result
`EAPOS_USE_NODE_SQLITE=1 npm run test:all` completed successfully.

- Database and financial regression tests: PASS
- Reset safety: PASS (destructive reset correctly blocked when external backup fails)
- License, license generator, activation tool, integrity: PASS
- Business setup: PASS
- UI smoke, departments, units, business setup UI: PASS
- UI page errors: none
- Protected build test: SKIP — `javascript-obfuscator` is not installed in this environment

## Financial cases added in v1.4.33
- Customer overpayment creates an advance balance.
- New credit sale automatically consumes the customer's available advance.
- Advance application creates no cash/card movement.
- Return restores the advance-funded amount to the original advance record.
- Advance-funded refund does not create a false cash outflow.
- Sale with advance application cannot be edited, deleted, or voided.
- Customer statement reconciles invoice, collection allocation, advance use, and return.

## Runtime limitations
Tests used Node's built-in SQLite adapter (`EAPOS_USE_NODE_SQLITE=1`). The packaged Electron runtime with native `better-sqlite3` was not exercised. No Windows installer was built. No live user database was opened or modified.
