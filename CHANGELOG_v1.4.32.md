# EaPOS v1.4.32 — Customer ledger and cash reconciliation

## Customer statement
- Rebuilt the customer statement to show dated payment allocations against their invoices instead of suppressing the collection rows.
- Shows unallocated customer advances as credit entries, so the statement reflects the same advance balance used by the customer balance helper.
- Reconciles the invoice's original paid amount against later allocations and refund amounts to avoid counting a collection twice.
- Includes invoice/return/payment references for auditability.

## Expense and cash/card regression coverage
- Added tests for expense creation, editing across dates, voiding after edit, and the net cash reversal.
- Verified voided expenses are excluded from detailed profit expenses.
- Verified card transactions do not affect the continuous cashbox movement total and remain in the separate card ledger.

## Validation
- `EAPOS_USE_NODE_SQLITE=1 npm run test:all` passed.
- The protected-build test was skipped because `javascript-obfuscator` is not installed in this environment.
- No Windows installer was built; native packaged Electron/better-sqlite3 runtime was not tested.
