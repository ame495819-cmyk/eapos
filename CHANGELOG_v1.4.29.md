# EaPOS v1.4.29 — Financial ledger safeguards

## Invoice/payment consistency
- Editing a purchase invoice is blocked when supplier payments have already been allocated to it. This prevents changing invoice totals while leaving historical payment allocations unchanged.
- Deleting a purchase invoice is blocked when it has a purchase return, allocated supplier payments, or a supplier credit. Those linked records must be reconciled first.
- Purchase deletion now refuses to reduce stock below zero instead of silently clamping the quantity to zero. The transaction rolls back and preserves the invoice when stock is insufficient.
- Editing a sales invoice is blocked when customer payments have already been allocated to it, preventing the invoice's paid balance from diverging from the customer-payment ledger.

## Tests
- Added regression checks for allocated supplier/customer payments, purchase deletion with insufficient stock, and transaction rollback after a rejected deletion.
- Full configured test suite passed with `EAPOS_USE_NODE_SQLITE=1 npm run test:all`.
- Protected-build test remains skipped when `javascript-obfuscator` is unavailable. This source-only validation does not constitute a Windows installer/native `better-sqlite3` runtime test.
