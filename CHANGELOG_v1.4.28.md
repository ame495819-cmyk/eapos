# EaPOS v1.4.28 — Continuous cashbox and accounting fixes

## Removed shift workflow
- Removed shift open/close/reopen UI functions, Z-report printing, startup auto-open behavior, preload APIs, and Electron IPC handlers.
- Removed the save-state gate that depended on an open shift.
- Kept the legacy `shifts` SQLite collection and old records for backward compatibility; legacy opening cash can still be migrated into the normal `settings.openingCash` value. No old records are deleted by this change.

## Financial calculation fixes
- Repeated sales returns now calculate the refundable amount from the sale's current paid balance. Prior refunds are no longer subtracted a second time.
- Sales-return values now store the prorated discounted amount, not the undiscounted line subtotal.
- Detailed profit reports now prorate discounted sales and returns, and use the historical average cost fallback when a sale line lacks a saved cost.
- Purchase discounts are included in the moving-average inventory cost, so future cost-of-goods calculations use the net acquisition cost.
- Edited sales now preserve average cost and unit conversion, reject missing/archived items and invalid quantities/prices, and reject unsupported payment methods.
- Sale/purchase discounts are validated so they cannot be negative, exceed 100% (percentage), or exceed the invoice subtotal.
- Supplier ledger due now nets invoice returns and payments once. `supplierCredits` remains a tracking balance and is not subtracted a second time from the same invoice credit.

## Validation
- Added `tests/test_financial_calculations.cjs` for repeated refunds, discount proration, profit reporting, supplier credit netting, and continuous cash balance.
- Full configured test suite passed using Node's built-in SQLite adapter (`EAPOS_USE_NODE_SQLITE=1 npm run test:all`).
- Protected-build packaging test was skipped because `javascript-obfuscator` is not installed in this source environment. No Windows installer was built in this run.
