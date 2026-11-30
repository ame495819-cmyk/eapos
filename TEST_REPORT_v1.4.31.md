# EaPOS v1.4.31 — Test report

Date: 2026-11-30

## Result

`EAPOS_USE_NODE_SQLITE=1 npm run test:all` completed successfully.

Passed groups:
- Database tests, including financial calculations, purchase moving-average edit/delete, and payment-allocation regression tests
- Multi-unit inventory tests
- Authentication and user tests
- Reset and destructive-operation safety tests
- Department and transfer tests
- External backup retention tests
- Static UI/security checks
- License validation, generator, license tool, and integrity tests
- Business setup tests
- UI smoke, departments, units, and business setup UI tests

The UI smoke test reported `page errors: []`.

## Financial regression coverage

- Purchase invoice edits and deletions recalculate moving average only when stock history permits a safe reversal; later movements block the operation.
- Purchase deletion is blocked for paid invoices, supplier allocations, returns, supplier credits, and insufficient stock.
- Purchase invoice edits cannot change the supplier and cannot leave cash movements unaccounted for.
- Supplier/customer payment allocations are persisted in indexed allocation tables.
- A sale with an allocated customer payment cannot be edited, deleted, or voided.
- Existing JSON payment allocations are also checked directly, preserving protection for legacy records whose child allocation table was not backfilled.
- Repeated discounted sales returns, discounted profit calculations, supplier credit netting, and continuous cashbox calculations remain covered.

## Limitations

- Protected-build test was skipped because `javascript-obfuscator` is not installed in the current environment.
- Tests used Node's built-in SQLite adapter (`EAPOS_USE_NODE_SQLITE=1`); native `better-sqlite3` under packaged Electron was not runtime-tested.
- A Windows installer was not built in this round.
- The user's live database was not opened or modified.
