# EaPOS v1.4.34 — Cashbox Opening Balance and Tender Reconciliation

## Cashbox opening balance
- The opening cash balance can be established or changed before any cash movements exist.
- Once financial cash movements are recorded, changing the historical opening balance is rejected in both full-state and settings-only persistence paths.
- The user must record a dated cashbox adjustment movement instead of silently rewriting the opening balance.
- Removed the legacy shift-opening-balance fallback from cashbox rendering; the cashbox is continuous and independent of shifts.

## Tender reconciliation
- Added regression coverage for cash → card → credit → cash edits of the same sale.
- Verified each tender switch reverses the previous tender and adds the new one exactly once.
- Verified credit sales do not add cash or card receipts.
- Verified the card balance remains separate from the cashbox.

## Account reconciliation
- Retained supplier balance reconciliation against invoice totals, returns, paid amounts, and unapplied supplier credits.
- Retained customer balance reconciliation against net sales, payment allocations, and unused customer advances.
- Customer advance application and return restoration are covered by the preceding v1.4.33 tests.

## Validation
- Full suite: `EAPOS_USE_NODE_SQLITE=1 npm run test:all`.
- Protected-build test is skipped when `javascript-obfuscator` is not installed.
- Tests use Node's built-in SQLite adapter; packaged Electron/better-sqlite3 runtime and Windows installer are not verified.
- No live user database was opened or modified.
- Added a mixed-funding return test: advance-funded value is restored to customer credit while only the later cash collection is refunded from the cashbox.
