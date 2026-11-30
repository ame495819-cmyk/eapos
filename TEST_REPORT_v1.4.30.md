# EaPOS v1.4.30 — Test report

Date: 2026-11-30

## Result

`EAPOS_USE_NODE_SQLITE=1 npm run test:all` completed successfully.

Passed groups:
- Database tests, including financial calculations and moving-average purchase edit/delete regression tests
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

## New financial regression coverage

- Purchase invoice edits reverse the original discounted purchase-cost contribution and apply the edited cost/quantity to moving average.
- Purchase edits are refused when later stock movements exist, when the original movement is missing, or when the prior cost basis cannot be reconstructed safely.
- The original stock movement is updated in place; duplicate legacy movement rows for the same invoice/item are consolidated.
- Purchase deletion reverses the moving-average contribution when no later movement exists.
- Purchase deletion is refused after a later sale and when current stock is insufficient.
- A purchase with any paid amount cannot be deleted, preventing the cash outflow from disappearing from the cash ledger.
- A saved purchase cannot be reassigned to another supplier.
- Regression tests confirm rejected operations leave the invoice and stock cost unchanged.

## Limitations

- Protected-build test was skipped because `javascript-obfuscator` is not installed in the current environment.
- Tests used Node's built-in SQLite adapter (`EAPOS_USE_NODE_SQLITE=1`); native `better-sqlite3` under packaged Electron was not runtime-tested.
- A Windows installer was not built in this round.
- The user's live database was not opened or modified.
