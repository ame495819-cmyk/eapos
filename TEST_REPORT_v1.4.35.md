# EaPOS v1.4.35 — Old Returns & Collections Protection

## Problem found
The routine full-state save rewrote every table from the screen's in-memory copy. A stale screen copy or legacy fallback code could therefore silently edit or delete recorded sales returns, purchase returns, customer collections, supplier payments, customer/supplier credits and cash/card movements, changing balances, the cashbox and profit with no record.

## Fix
- These ledgers are now append-only on routine saves: new records may be added, but existing records are never rewritten or deleted.
- Any blocked edit/delete attempt is logged in the audit log as `ledger_overwrite_blocked`.
- Corrections must go through dedicated operations (new return, new collection, dated cashbox adjustment).
- Confirmed backup restore and data import use a separate explicit full-replace path (`replaceState`, IPC `eapos:import-state`, admin only).

## Validation
- New test `tests/test_ledger_immutability.cjs`: editing/deleting old returns, collections and cash movements leaves returns, collections, cashbox, customer balance and profit unchanged; the attempt is audited; unchanged saves add no audit noise; explicit restore still replaces data.
- Full suite `EAPOS_USE_NODE_SQLITE=1 npm run test:all`: PASS, including UI smoke tests and the protected-build pipeline. `javascript-obfuscator` is now included in the lockfile so clean installs work.
- Packaged Electron/better-sqlite3 runtime and Windows installer not verified. No live database opened.
