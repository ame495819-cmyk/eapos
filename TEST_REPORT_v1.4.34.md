# EaPOS v1.4.34 — Test Report

Date: 2026-11-30

## Result
`EAPOS_USE_NODE_SQLITE=1 npm run test:all` completed successfully.

- Database and financial regression tests: PASS
- Reset safety: PASS (destructive reset correctly blocked when external backup fails)
- License, license generator, activation tool, integrity: PASS
- Business setup: PASS
- UI smoke, departments, units, business setup UI: PASS
- UI page errors: none
- Protected-build test: SKIP — `javascript-obfuscator` is not installed in this environment

## New regression coverage
- Customer overpayment creates an advance and a later credit sale consumes it.
- Applying an advance creates no cash/card movement.
- Return of advance-funded goods restores credit instead of creating a false cash outflow.
- Mixed-funding return restores the advance-funded portion and refunds only the cash-funded portion.
- Sales funded by advances cannot be edited, deleted, or voided while the application is recorded.
- Customer statement reconciles invoice, payment allocation, advance use, and return.
- Opening cash cannot be silently changed after cash movements exist, through either full-state or settings-only save.
- Cash → card → credit → cash invoice payment-method switches reverse and create the correct tender movements.
- Supplier balance regression continues to reconcile invoice, returns, supplier payments, and supplier credits.

## Runtime limitations
Tests used Node's built-in SQLite adapter (`EAPOS_USE_NODE_SQLITE=1`). The packaged Electron runtime with native `better-sqlite3` was not exercised. No Windows installer was built. No live user database was opened or modified.
