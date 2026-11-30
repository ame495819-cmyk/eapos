# EaPOS v1.4.33 — Customer Advance Allocation and Return Reconciliation

## Customer advances
- Automatically applies an existing unused customer advance to a new credit sale for the same customer, oldest advance first.
- Persists each application against its source customer-credit record and the destination sale.
- Does not create a cash or card movement when an advance is applied to a sale.
- Customer balance calculations now subtract only the unused portion of each advance.
- Customer statements show the original advance receipt and a debit for the portion actually applied, preserving the running account balance.

## Returns of advance-funded sales
- A return restores the advance-funded portion to the original customer-credit record.
- Only the portion not funded by an advance is refunded through cash/card movements.
- The return records `creditRestored` and `cashRefundAmount` separately for auditability.
- Prevents editing, deleting, or voiding a sale while a customer advance application references it.

## Regression coverage
- Overpayment creates an advance; the next credit sale consumes it automatically.
- Applying an advance does not change the cashbox.
- A return on an advance-funded invoice restores the relevant amount to customer credit and does not create a false cash outflow.
- Editing, deleting, and voiding a sale with an advance application are blocked.
- Customer statement fixture reconciles invoice, payment, advance use, and return without double counting.

## Validation
- `EAPOS_USE_NODE_SQLITE=1 node tests/test_financial_calculations.cjs` passed.
- Full test suite status recorded separately after final run.
- No live customer database was opened or modified.
- No Windows installer was built; packaged Electron/better-sqlite3 runtime remains unverified.
