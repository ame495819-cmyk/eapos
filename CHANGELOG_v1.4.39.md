# EaPOS v1.4.39 — Cashbox / Department Reconciliation

## Problem found
- The main cashbox started from the general opening cash only, while the department view added each department's own opening balance on top. With department openings the two totals differed by exactly the sum of department openings.
- A department opening balance could still be edited after cash movements existed.

## Fix
- New `EaposDepartments.totalOpening(db)` = general opening + all main-department openings. The cashbox screens (`renderCashbox` in index.html and eapos-pro-update.js) now start from it, so drawer total == sum of department balances.
- `updateDepartmentOpening` is frozen after any cash movement exists (a brand-new empty department may still be set). Blocked attempts are audited as `department_opening_change_blocked`; saving the same value is a no-op.

## Not changed (needs owner decision)
- Cash purchase return: no cash-in is recorded, a supplier credit is created instead.
- Customer with advance balance returning an item: refunded in cash instead of credited to the balance.

## Validation
- New `tests/test_cashbox_reconciliation.cjs` (drawer == sum of departments after sale, transfer, expense; opening frozen + audited).
- `test_department_transfers.cjs` updated to expect the freeze.
- `EAPOS_USE_NODE_SQLITE=1 node tests/run_db_tests.cjs` and business/license tests: PASS.
- UI (Playwright), protected build, packaged Electron and Windows installer NOT run. No live database opened.
