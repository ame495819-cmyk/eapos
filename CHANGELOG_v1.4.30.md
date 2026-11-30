# EaPOS v1.4.30 — Moving-average cost and purchase deletion safety

## Purchase invoice edits
- Editing a purchase invoice now reverses the original invoice's discounted base-cost contribution and reapplies the edited quantities and costs to the moving average.
- The original purchase stock-movement row is updated instead of appending a misleading extra movement. Duplicate legacy movement rows for the same invoice/item are consolidated.
- An edit is rejected when an affected item has later stock movements, when the original purchase movement is missing, or when the prior cost basis cannot be safely reconstructed.
- Supplier identity cannot be changed on a saved purchase invoice.

## Purchase invoice deletion
- Deleting a purchase reverses its moving-average cost contribution when the purchase is the latest stock movement for the affected item.
- Deletion is rejected when a later stock movement exists, the original purchase movement is missing, the current quantity cannot cover the reversal, or the invoice has payments, returns, allocations, or supplier credits.
- Legacy-envelope deletion now validates stock sufficiency and later movement history; a missing invoice no longer triggers cleanup of unrelated/orphaned payment and stock records.

## Tests and limitations
- Regression tests cover safe average-cost recalculation on edit and delete, and refusal after a later sale.
- Full configured test suite results are recorded in TEST_REPORT_v1.4.30.md.
- This is source validation with Node's built-in SQLite adapter. It is not a packaged Electron/better-sqlite3 runtime test or a Windows installer build.
